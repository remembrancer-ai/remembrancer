import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { setMeta } from '../../src/db/meta.js';
import { nightlyCheckRuns, noteNight } from '../../src/memories/attention.js';
import { MemoryService } from '../../src/memories/service.js';
import { setStoredSettings } from '../../src/settings/store.js';
import type { ConsolidationVerdict } from '../../src/mcp/tools/memory-consolidation.js';
import type { OwnerSays } from '../../src/memories/owner-word.js';
import type { CreateMemoryArgs } from '../../src/memories/types.js';
import type { Embedder } from '../../src/search/embedder.js';

// Where the Curator checks memories at night, a save compares nothing: it turns away only the same
// statement, and the check reads the rest. Anywhere else a save compares as before.

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

/** One direction for the first word, with a little of the text's length: 0.02 apart or less within a word's family. */
const vectorOf = (text: string): Float32Array => {
  const v = new Float32Array(256);
  const [word = ''] = text.toLowerCase().split(' ');
  v[[...word].reduce((sum, c) => (sum + c.charCodeAt(0)) % 100, 0)] = 1;
  v[100 + (text.length % 100)] = 0.1;
  return v;
};
const embedder: Embedder = { isReady: () => true, embedQuery: async (t) => vectorOf(t), embedDocument: async (t) => [vectorOf(t)] };

function setup(opts: { runs?: boolean; verdict?: ConsolidationVerdict } = { runs: true }) {
  const database = db = createTestDb();
  setStoredSettings(database, 'curator', { memoryCheckEnabled: true });
  const asked: string[] = [];
  const service = new MemoryService(database, {
    embedder,
    consolidator: { consolidate: async (req: { content: string; candidates: Array<{ id: number }> }) => {
      asked.push(req.content);
      return opts.verdict ?? { operation: 'add', reason: 'new' };
    } } as never,
  });
  for (const id of ['Kickoff', 'Standup']) {
    database.prepare(`INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES (?, ?, ?, '', ?, 0, 0, 0)`).run(id, `Notes/${id}.md`, id, `h-${id}`);
  }
  if (opts.runs) noteNight(database, 'ran');
  const from = (id: string) => ({ kind: 'note' as const, node_id: id, hash: `h-${id}` });
  const save = async (content: string, extra: Partial<CreateMemoryArgs> = {}) =>
    (await service.create({ source: 'curator', scope: 'vault', content, evidence: from('Kickoff'), ...extra })).result;
  const due = (id: number) => (database.prepare('SELECT due_json FROM memory_attention WHERE memory_id = ?').pluck().get(id) as string | undefined) ?? null;
  return { db: database, service, asked, from, save, due };
}

describe('whether the nightly check runs', () => {
  it('needs the setting on and a run in the last days', () => {
    const { db: database } = setup({});
    expect(nightlyCheckRuns(database)).toBe(false);
    noteNight(database, 'ran');
    expect(nightlyCheckRuns(database)).toBe(true);
    expect(nightlyCheckRuns(database, Date.now() + 4 * 86_400_000)).toBe(false);
    setStoredSettings(database, 'curator', {});
    expect(nightlyCheckRuns(database)).toBe(false);
  });

  it('holds for the night that has begun, before anything is checked', () => {
    const { db: database } = setup({});
    noteNight(database, 'began');
    expect(nightlyCheckRuns(database)).toBe(true);
    expect(nightlyCheckRuns(database, Date.now() + 5 * 3_600_000)).toBe(false);
  });
});

describe('a save where the nightly check runs', () => {
  it('keeps a near repeat, asks no model, names what is close and puts it in line', async () => {
    const s = setup();
    const first = await s.save('Dana runs the pilot.');
    const second = await s.save('Dana leads the pilot now.', { evidence: s.from('Standup') });
    if (!first.ok || !second.ok) throw new Error('refused');
    expect(s.asked).toEqual([]);
    expect(first.data.similar).toBeUndefined();
    expect(second.data).toMatchObject({ operation: 'add', similar: [{ id: first.data.id, content: 'Dana runs the pilot.' }] });
    expect(second.data).not.toHaveProperty('consolidation_cost_usd');
    expect(s.due(second.data.id)).toContain(`it reads much like memory ${first.data.id}`);
  });

  it('turns away the same statement, wherever it stands among those close to it, and keeps its new source', async () => {
    const s = setup();
    const first = await s.save('Dana runs the pilot.');
    await s.save('Dana runs the trial.');
    if (!first.ok) throw new Error('refused');
    const again = await s.save('dana runs the pilot', { evidence: s.from('Standup') });
    expect(again).toMatchObject({ ok: false, error: { code: 'DUPLICATE_MEMORY', details: { existing_id: first.data.id } } });
    const got = s.service.get({ id: first.data.id });
    expect(got.ok && got.data.sources.map((one) => one.node_id)).toEqual(['Kickoff', 'Standup']);
  });

  it('names no memory about another company as close, nor one filed on another note', async () => {
    const s = setup();
    for (const name of ['Acme', 'Globex']) {
      s.db.prepare(`INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES (?, ?, ?, '', ?, 0, 0, 0)`).run(name, `Companies/${name}.md`, name, name);
      s.db.prepare("INSERT INTO node_types (node_id, schema_type) VALUES (?, 'company')").run(name);
    }
    const acme = await s.save('Deal value is 50k at Acme.', { subjects: ['Acme'] });
    const filed = await s.save('Deal value is 60k here.', { scope: 'node', node_id: 'Standup' });
    const plain = await s.save('Deal value is not final.');
    const globex = await s.save('Deal value is 50k at Globex.', { subjects: ['Globex'] });
    if (!acme.ok || !filed.ok || !plain.ok || !globex.ok) throw new Error('refused');
    expect(globex.data).toMatchObject({ kept_apart: [acme.data.id], similar: [{ id: plain.data.id, content: 'Deal value is not final.' }] });
  });

  it('puts what a wiki build wrote in line: nothing else compares it', async () => {
    const s = setup();
    const saved = await s.save('Dana runs the pilot.', { evidence: { kind: 'curation-run', node_id: 'Kickoff', ref: 'run-1' } });
    expect(saved.ok && s.due(saved.data.id)).toContain('a wiki build wrote it');
  });

  it('still keeps to a threshold a caller sets', async () => {
    const s = setup();
    await s.save('Dana runs the pilot.');
    expect(await s.save('Dana leads the pilot now.', { dedup_threshold: 0.1 })).toMatchObject({ ok: false, error: { code: 'DUPLICATE_MEMORY' } });
  });

  it('compares what the owner says at once', async () => {
    const s = setup();
    await s.save('Dana runs the pilot.');
    const owner: OwnerSays = { words: 'Dana leads the pilot now', via: 'chat' };
    await s.save('Dana leads the pilot now.', { owner });
    expect(s.asked).toEqual(['Dana leads the pilot now.']);
  });
});

describe('a save anywhere else', () => {
  it('compares as before', async () => {
    const s = setup({});
    await s.save('Dana runs the pilot.');
    expect(await s.save('Dana leads the pilot now.')).toMatchObject({ ok: false, error: { code: 'DUPLICATE_MEMORY' } });
    setMeta(s.db, 'memory_check.last_run', '2026-01-01T00:00:00.000Z');
    expect(await s.save('Dana leads the pilot now.')).toMatchObject({ ok: false, error: { code: 'DUPLICATE_MEMORY' } });
  });
});
