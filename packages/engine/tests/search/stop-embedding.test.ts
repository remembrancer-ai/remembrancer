import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createTestDb } from '../helpers/db.js';
import type { ExtractionCache } from '../../src/extraction/cache.js';
import { createSubprocessEmbedder, type Embedder } from '../../src/search/embedder.js';
import { createEmbeddingIndexer } from '../../src/search/indexer.js';
import { stopEmbedding } from '../../src/search/stop-embedding.js';

/** Stopping the Engine while notes wait to be embedded (#982). */

let db: Database.Database;
beforeEach(() => { db = createTestDb(); });
afterEach(() => { db.close(); vi.restoreAllMocks(); });

const vector = (): Float32Array[] => [new Float32Array(256).fill(0.5)];
const note = (id: string, body = `text of ${id}`): void => {
  db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash) VALUES (?, ?, ?, ?, ?)').run(id, `${id}.md`, id, body, id);
};
const embedded = (): string[] => db.prepare('SELECT DISTINCT node_id FROM embedding_meta ORDER BY node_id').pluck().all() as string[];
/** Embeds only when told to, and is ended by `shutdown` as the subprocess is. */
function slowEmbedder() {
  const waiting: Array<{ finish(): void; fail(error: Error): void }> = [];
  const embedder = {
    embedDocument: vi.fn(() => new Promise<Float32Array[]>((done, fail) => { waiting.push({ finish: () => done(vector()), fail }); })),
    embedQuery: async () => vector()[0]!,
    isReady: () => true,
    shutdown: vi.fn(async () => { for (const one of waiting) one.fail(new Error('ended')); }),
  };
  return { embedder, waiting };
}
const quick: Embedder = { embedDocument: async () => vector(), embedQuery: async () => vector()[0]!, isReady: () => true };
const NOTES = ['a', 'b', 'c', 'd'];

describe('stopEmbedding', () => {
  it('finishes the note in hand, leaves the rest, and the next start embeds them and one edited meanwhile', async () => {
    NOTES.forEach((id) => note(id));
    const { embedder, waiting } = slowEmbedder();
    const indexer = createEmbeddingIndexer(db, embedder);
    NOTES.forEach((id) => indexer.enqueue({ node_id: id, source_type: 'node' }));
    const first = indexer.processAll();
    await vi.waitFor(() => expect(waiting).toHaveLength(1));

    const stopped = stopEmbedding(indexer, embedder);
    waiting[0]!.finish();
    await stopped;
    expect(embedded()).toEqual(['a']);
    expect(embedder.embedDocument).toHaveBeenCalledTimes(1);
    // The upgrade of the search index must not count as complete.
    expect(await first).toMatchObject({ completed: 1, stopped: true });

    // Nothing is taken on any more.
    indexer.enqueue({ node_id: 'b', source_type: 'node' });
    expect(indexer.queueSize()).toBe(0);

    db.prepare("UPDATE nodes SET body = 'edited since' WHERE id = 'a'").run();
    const next = createEmbeddingIndexer(db, quick);
    NOTES.forEach((id) => next.enqueue({ node_id: id, source_type: 'node' }));
    expect(await next.processAll()).toEqual({ completed: 4, skipped: 0, failed: 0 });
    expect(embedded()).toEqual(NOTES);
  });

  it('ends a search model that takes too long, without a retry or a word of failure', async () => {
    NOTES.forEach((id) => note(id));
    const { embedder, waiting } = slowEmbedder();
    const warned = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    const indexer = createEmbeddingIndexer(db, embedder);
    NOTES.forEach((id) => indexer.enqueue({ node_id: id, source_type: 'node' }));
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    await stopEmbedding(indexer, embedder, { embedMs: 20, readMs: 10_000 });
    expect(embedder.shutdown).toHaveBeenCalled();
    expect(embedded()).toEqual([]);
    expect(indexer.getStatus()).toMatchObject({ terminal_failures: 0, pending: 0 });
    for (const spy of warned) expect(spy).not.toHaveBeenCalled();
  });

  it('waits for a text being read from a file, which may be paid for, but embeds it at the next start', async () => {
    const vaultPath = mkdtempSync(join(tmpdir(), 'stop-embedding-'));
    try {
      writeFileSync(join(vaultPath, 'talk.mp3'), 'x');
      note('a', '![[talk.mp3]]');
      let read!: () => void;
      const getExtraction = vi.fn(() => new Promise((done) => { read = () => done({ text: 'what was said', mediaType: 'audio', contentHash: 'h', extractorId: 'e' }); }));
      const capture = vi.fn();
      const { embedder } = slowEmbedder();
      const indexer = createEmbeddingIndexer(db, embedder, { extractionCache: { getExtraction } as unknown as ExtractionCache, vaultPath, transcriptStore: { capture } as never });
      indexer.enqueue({ node_id: 'a', source_type: 'extraction', extraction_ref: 'talk.mp3' });
      await vi.waitFor(() => expect(getExtraction).toHaveBeenCalled());
      const stopped = stopEmbedding(indexer, embedder, { embedMs: 10, readMs: 10_000 });
      await vi.waitFor(() => expect(embedder.shutdown).toHaveBeenCalled());
      read();
      await stopped;
      expect(capture).toHaveBeenCalledWith(expect.objectContaining({ extractedText: 'what was said' }));
      expect(embedder.embedDocument).not.toHaveBeenCalled();
    } finally {
      rmSync(vaultPath, { recursive: true, force: true });
    }
  });

  it('has nothing to wait for with search off or the queue empty', async () => {
    await stopEmbedding(undefined, undefined);
    await stopEmbedding(createEmbeddingIndexer(db, quick), undefined);
  });
});

it('a search model that was shut down is not started again by a late search', async () => {
  const embedder = createSubprocessEmbedder({ modelsDir: '', workerPath: resolve(import.meta.dirname, '..', 'fixtures', 'slow-embedder-worker.cjs') });
  await embedder.embedQuery('fast');
  await embedder.shutdown();
  await expect(embedder.embedQuery('fast')).rejects.toThrow('shut down');
});
