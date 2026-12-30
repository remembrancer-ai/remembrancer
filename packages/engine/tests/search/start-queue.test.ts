import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { EmbedderUnavailableError, type Embedder } from '../../src/search/embedder.js';
import { createEmbeddingIndexer } from '../../src/search/indexer.js';
import { MemoryService } from '../../src/memories/service.js';

/** What a start does with every node of the vault: queue it for search and go through the queue. */

let db: Database.Database;
let statements: string[];
beforeEach(() => {
  statements = [];
  db = createTestDb({ verbose: (sql) => { statements.push(String(sql)); } });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); db.close(); });

const vector = (): Float32Array => new Float32Array(256).fill(0.5);
const deps = { extractionCache: {} as never, vaultPath: '/vault' };
const note = (id: string): void => {
  db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash) VALUES (?, ?, ?, ?, ?)').run(id, `${id}.md`, id, `text of ${id}`, id);
};
const embedded = (): string[] => db.prepare('SELECT DISTINCT node_id FROM embedding_meta ORDER BY node_id').pluck().all() as string[];
const working: Embedder = { embedDocument: async () => [vector()], embedQuery: async () => vector(), isReady: () => true };

describe('a start with every node embedded already (#1097)', () => {
  const ids = Array.from({ length: 1500 }, (_, i) => `n${i}`);
  const queueAll = (indexer: ReturnType<typeof createEmbeddingIndexer>): void => {
    for (const id of ids) indexer.enqueue({ node_id: id, source_type: 'node' });
  };
  beforeEach(async () => {
    db.transaction(() => ids.forEach(note))();
    const first = createEmbeddingIndexer(db, working, deps);
    queueAll(first);
    await first.processAll();
  });

  it('deletes nothing from the vector table where there is nothing to delete', async () => {
    const indexer = createEmbeddingIndexer(db, working, deps);
    statements = [];
    queueAll(indexer);
    expect(indexer.queueSize()).toBe(ids.length);
    expect(statements.filter(sql => sql.includes('DELETE'))).toEqual([]);
    // A node queued twice is in the queue once.
    queueAll(indexer);
    expect(indexer.queueSize()).toBe(ids.length);
    await indexer.stop();
  });

  it('lets other work in while it goes through the queue', async () => {
    const indexer = createEmbeddingIndexer(db, working, deps);
    let done = false;
    let turns = 0;
    const others = (): void => { if (!done) { turns++; setImmediate(others); } };
    // Each node takes a while, as on a large vault.
    const clock = vi.spyOn(performance, 'now');
    let now = 0;
    clock.mockImplementation(() => { now += 5; return now; });
    queueAll(indexer);
    setImmediate(others);
    expect(await indexer.processAll()).toEqual({ completed: 0, skipped: ids.length, failed: 0 });
    done = true;
    expect(turns).toBeGreaterThan(100);
  });
});

describe('a search model that can\'t be loaded (#1098)', () => {
  /** Fails to start until `up` is set, and counts the tries. */
  function model() {
    const state = { up: false, starts: 0 };
    const start = (): void => {
      state.starts++;
      if (!state.up) throw new EmbedderUnavailableError('no connection');
    };
    const embedder: Embedder = {
      embedDocument: async () => { start(); return [vector()]; },
      embedQuery: async () => { start(); return vector(); },
      isReady: () => true,
    };
    return { state, embedder };
  }

  it('keeps every node, tries ever more slowly, and goes on by itself once the model loads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const warned = [vi.spyOn(console, 'warn').mockReturnValue(), vi.spyOn(console, 'error').mockReturnValue()];
    vi.spyOn(console, 'log').mockReturnValue();
    const ids = ['a', 'b', 'c', 'd'];
    ids.forEach(note);
    const { state, embedder } = model();
    const indexer = createEmbeddingIndexer(db, embedder);
    ids.forEach(id => indexer.enqueue({ node_id: id, source_type: 'node' }));
    const drained = indexer.processAll();

    // One hour without a connection: 5, 10, 20 … seconds, then every five minutes.
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(state.starts).toBeGreaterThan(10);
    expect(state.starts).toBeLessThan(25);
    expect(indexer.getStatus()).toMatchObject({ status: 'indexing', pending: 4, waiting_for_model: true, terminal_failures: 0 });
    expect(warned.flatMap(spy => spy.mock.calls.map(c => String(c[0])))).toEqual([expect.stringContaining('The search model can\'t be loaded')]);

    state.up = true;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await drained).toEqual({ completed: 4, skipped: 0, failed: 0 });
    expect(embedded()).toEqual(ids);
    expect(indexer.getStatus()).toMatchObject({ status: 'ready', pending: 0, waiting_for_model: false, terminal_failures: 0 });
  });

  it('is no reason to keep a stop waiting', async () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    note('a');
    const indexer = createEmbeddingIndexer(db, model().embedder);
    indexer.enqueue({ node_id: 'a', source_type: 'node' });
    const drained = indexer.processAll();
    await vi.waitFor(() => expect(indexer.getStatus().waiting_for_model).toBe(true));
    await indexer.stop();
    expect(await drained).toMatchObject({ failed: 0, stopped: true });
  });

  it('is asked once, not three times, for the memories without a vector', async () => {
    vi.spyOn(console, 'warn').mockReturnValue();
    const plain = new MemoryService(db);
    for (const content of ['The first one', 'Another thing', 'A third']) {
      const { result } = await plain.create({ source: 'chat', scope: 'vault', content, evidence: { kind: 'conversation', ref: 'c1' } } as Parameters<MemoryService['create']>[0]);
      expect(result.ok).toBe(true);
    }
    const { state, embedder } = model();
    const service = new MemoryService(db, { embedder });
    expect(await service.backfillVectors()).toEqual({ embedded: 0, failed: 1, remaining: 3 });
    expect(state.starts).toBe(1);
    state.up = true;
    expect(await service.backfillVectors()).toEqual({ embedded: 3, failed: 0, remaining: 0 });
  });
});
