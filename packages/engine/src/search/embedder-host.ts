// src/search/embedder-host.ts
//
// Parent-side Embedder that manages a child process. Spawns on first use,
// kills after idle timeout. Implements the same Embedder interface so all
// consumers (indexer, search, watcher) work unchanged.

import { fork, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Embedder } from './embedder.js';
import { boundDocumentContext, type EmbeddingDocumentContext } from './semantic-context.js';
import type { WorkerRequest, WorkerMessage } from './embedder-protocol.js';
import type { PairScorer } from './embedder.js';

const DEFAULT_IDLE_MS = 5 * 60 * 1000; // 5 minutes

export interface SubprocessEmbedderOptions {
  modelsDir: string;
  idleTimeoutMs?: number;
  /** The vault, when `modelsDir` is inside it, and why it is away, or null while it is there.
   *  A download into a vault that is away would make its folder again (#1112). */
  vault?: { path: string; away: () => string | null };
  /** Override the worker script path. Defaults to embedder-worker.js next to this module. */
  workerPath?: string;
}

/** The embedder's model cache: `configured` (EMBEDDER_MODELS_DIR, resolved against the
 *  working directory) when set, else `<vault>/.vault-engine/models`. Moving it out keeps
 *  hundreds of megabytes of model files out of a vault that sits in a sync folder. */
export function resolveModelsDir(vaultPath: string, configured: string | undefined): string {
  const dir = configured?.trim();
  return dir ? resolve(dir) : resolve(vaultPath, '.vault-engine', 'models');
}

/** The search model didn't start, so nothing is wrong with the text it was asked about (#1098). */
export class EmbedderUnavailableError extends Error {
  constructor(reason: string, hint = ' Its first start needs a connection, to download it.') {
    super(`The search model can't be loaded (${reason}).${hint}`);
    this.name = 'EmbedderUnavailableError';
  }
}

interface PendingRequest {
  resolve: (result: Float32Array[] | number[]) => void;
  reject: (err: Error) => void;
}

export function createSubprocessEmbedder(options: SubprocessEmbedderOptions): Embedder & PairScorer & { shutdown(): Promise<void> } {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_MS;
  const workerPath = options.workerPath ?? resolve(import.meta.dirname ?? '.', 'embedder-worker.js');

  let child: ChildProcess | null = null;
  let closed = false;
  let readyPromise: Promise<void> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<string, PendingRequest>();

  function resetIdleTimer(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (pending.size > 0) return;
    idleTimer = setTimeout(() => {
      killChild();
    }, idleTimeoutMs);
  }

  function killChild(): void {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (child) {
      const c = child;
      child = null;
      readyPromise = null;
      c.kill('SIGTERM');
      // Reject any pending requests
      for (const [id, req] of pending) {
        req.reject(new Error('Embedder child process terminated'));
        pending.delete(id);
      }
    }
  }

  function assertVaultThere(): void {
    const away = options.vault?.away() ?? null;
    if (away !== null) throw new EmbedderUnavailableError(away, '');
  }

  async function spawnChild(): Promise<void> {
    if (readyPromise) return readyPromise;
    assertVaultThere();

    readyPromise = new Promise<void>((resolveReady) => {
      let started = false;
      // The worker's stdout is this process's stderr: on the stdio transport this process's
      // stdout carries MCP messages only, and the worker logs a line per embed.
      child = fork(workerPath, [options.modelsDir, ...(options.vault ? [options.vault.path] : [])], {
        stdio: ['ignore', 2, 'inherit', 'ipc'],
      });

      child.on('message', (msg: WorkerMessage) => {
        if (msg.type === 'ready') {
          started = true;
          resolveReady();
          return;
        }
        if (msg.type === 'embed-result') {
          const req = pending.get(msg.requestId);
          if (req) {
            pending.delete(msg.requestId);
            const vectors = msg.vectors.map(v => new Float32Array(v));
            req.resolve(vectors);
            resetIdleTimer();
          }
          return;
        }
        if (msg.type === 'score-pairs-result') {
          const req = pending.get(msg.requestId);
          if (req) {
            pending.delete(msg.requestId);
            req.resolve(msg.scores);
            resetIdleTimer();
          }
          return;
        }
        if (msg.type === 'embed-error') {
          const req = pending.get(msg.requestId);
          if (req) {
            pending.delete(msg.requestId);
            req.reject(new Error(msg.error));
            resetIdleTimer();
          }
          return;
        }
      });

      const thisChild = child;
      const ended = (error: Error): void => {
        // Only act if this is still the active child (not a previously-killed one)
        if (child !== thisChild) return;
        child = null;
        readyPromise = null;
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        for (const [id, req] of pending) {
          req.reject(error);
          pending.delete(id);
        }
      };
      child.on('exit', (code) => {
        ended(started ? new Error(`Embedder child exited with code ${code}`) : new EmbedderUnavailableError(`its process ended with code ${code}`));
      });

      child.on('error', (err) => {
        // One that never started has no exit to wait for. The next request starts another.
        if (!started) ended(new EmbedderUnavailableError(err.message));
      });
    });

    return readyPromise;
  }

  function sendRequest(
    prefix: 'search_document' | 'search_query',
    text: string,
    context?: EmbeddingDocumentContext,
  ): Promise<Float32Array[]> {
    return request<Float32Array[]>(requestId => {
      const boundedContext = context === undefined ? undefined : boundDocumentContext(context);
      return {
        type: 'embed',
        requestId,
        text,
        prefix,
        ...(boundedContext === undefined ? {} : { context: boundedContext }),
      };
    });
  }

  function request<T extends Float32Array[] | number[]>(build: (requestId: string) => WorkerRequest): Promise<T> {
    // A search that comes in while the Engine stops must not start the model again.
    if (closed) return Promise.reject(new Error('Embedder is shut down'));
    return new Promise<T>((resolveEmbed, rejectEmbed) => {
      const requestId = randomUUID();
      pending.set(requestId, { resolve: resolveEmbed as (result: Float32Array[] | number[]) => void, reject: rejectEmbed });
      resetIdleTimer();

      spawnChild().then(() => {
        const msg = build(requestId);
        const activeChild = child;
        if (activeChild === null) {
          pending.delete(requestId);
          rejectEmbed(new TypeError('Embedder child unavailable after startup'));
          return;
        }
        activeChild.send(msg);
      }).catch(err => {
        pending.delete(requestId);
        rejectEmbed(err);
      });
    });
  }

  return {
    async embedDocument(text: string, context?: EmbeddingDocumentContext): Promise<Float32Array[]> {
      return sendRequest('search_document', text, context);
    },
    async embedQuery(text: string): Promise<Float32Array> {
      const vectors = await sendRequest('search_query', text);
      if (vectors.length === 0) {
        throw new Error('Embedder worker returned zero vectors for query');
      }
      return vectors[0];
    },
    async embedLines(lines: readonly string[]): Promise<Float32Array[]> {
      if (lines.length === 0) return [];
      const vectors = await request<Float32Array[]>(requestId => ({ type: 'embed-lines', requestId, lines: [...lines] }));
      if (vectors.length !== lines.length) throw new Error(`Embedder returned ${vectors.length} vectors for ${lines.length} lines`);
      return vectors;
    },
    async scorePairs(pairs: ReadonlyArray<readonly [string, string]>): Promise<number[]> {
      if (pairs.length === 0) return [];
      // The scorer is a model of its own, which a worker that runs already may still have to download.
      assertVaultThere();
      const scores = await request<number[]>(requestId => ({ type: 'score-pairs', requestId, pairs: pairs.map(([a, b]) => [a, b]) }));
      if (scores.length !== pairs.length) throw new Error(`Merge scorer returned ${scores.length} scores for ${pairs.length} pairs`);
      return scores;
    },
    isReady(): boolean {
      return true;
    },
    async shutdown(): Promise<void> {
      closed = true;
      killChild();
    },
  };
}
