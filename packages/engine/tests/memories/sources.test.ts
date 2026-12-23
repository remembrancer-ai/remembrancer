import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { upgradeToMemorySources } from '../../src/db/migrate.js';
import { memoryHistory, MemoryService } from '../../src/memories/service.js';
import { memoriesBearingOn } from '../../src/memories/bearing.js';
import { carrySources, moveSources } from '../../src/memories/sources.js';
import { executeDeletion } from '../../src/pipeline/delete.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import type { ConsolidationVerdict } from '../../src/mcp/tools/memory-consolidation.js';
import type { CreateMemoryArgs, MemoryRow } from '../../src/memories/types.js';
import type { Embedder } from '../../src/search/embedder.js';

// Where a memory comes from: a source's own words, and each further source that says the same.

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

/** Texts with one first word are near repeats when the rest is the same length, and look alike otherwise. */
const vectorOf = (text: string): Float32Array => {
  const v = new Float32Array(256);
  const [word = ''] = text.toLowerCase().split(' ');
  v[[...word].reduce((sum, c) => (sum + c.charCodeAt(0)) % 100, 0)] = 1;
  v[100 + (text.length % 100)] = 0.5;
  return v;
};
const embedder: Embedder = { isReady: () => true, embedQuery: async (t) => vectorOf(t), embedDocument: async (t) => [vectorOf(t)] };

function setup(opts: { verdict?: (candidates: number[]) => ConsolidationVerdict; embedder?: Embedder | null } = {}) {
  const database = db = createTestDb();
  const service = new MemoryService(database, {
    ...(opts.embedder === null ? {} : { embedder: opts.embedder ?? embedder }),
    ...(opts.verdict ? { consolidator: { consolidate: async (req: { candidates: Array<{ id: number }> }) => opts.verdict!(req.candidates.map((c) => c.id)) } as never } : {}),
  });
  const note = (id: string, type?: string) => {
    database.prepare(`INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES (?, ?, ?, '', ?, 0, 0, 0)`)
      .run(id, `Notes/${id}.md`, id, `h-${id}`);
    if (type) database.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run(id, type);
  };
  const from = (id: string, more: Partial<NonNullable<CreateMemoryArgs['evidence']>> = {}) => ({ kind: 'note' as const, node_id: id, hash: `h-${id}`, ...more });
  const save = async (content: string, evidence: CreateMemoryArgs['evidence'], extra: Partial<CreateMemoryArgs> = {}) =>
    (await service.create({ source: 'curator', scope: 'vault', content, evidence, ...extra })).result;
  const id = async (...args: Parameters<typeof save>): Promise<number> => {
    const made = await save(...args);
    if (!made.ok) throw new Error(JSON.stringify(made.error));
    return made.data.id;
  };
  const read = (memory: number) => { const got = service.get({ id: memory }); if (!got.ok) throw new Error(got.error.message); return got.data; };
  const nodes = (memory: number) => read(memory).sources.map((s) => s.node_id ?? s.ref);
  const listed = (args: Parameters<MemoryService['list']>[0] extends infer A ? Partial<A> : never) => {
    const got = service.list({ limit: 50, offset: 0, ...args } as Parameters<MemoryService['list']>[0]);
    if (!got.ok) throw new Error(got.error.message);
    return got.data.memories.map((m) => m.id).sort((a, b) => a - b);
  };
  const rows = () => database.prepare('SELECT count(*) FROM memory_sources').pluck().get() as number;
  return { db: database, service, note, from, save, id, read, nodes, listed, rows };
}

const said = { quote: 'Dana runs the pilot', said_by: 'Lee Park', standing: 'settled' as const, reach: 'the pilot' };

describe('a memory\'s sources', () => {
  it('keep the words, speaker, standing and reach a note gives', async () => {
    const s = setup();
    s.note('Kickoff');
    const memory = s.read(await s.id('Dana runs the pilot.', s.from('Kickoff', said)));
    expect(memory).toMatchObject({ evidence_kind: 'note', evidence_node_id: 'Kickoff', evidence_hash: 'h-Kickoff' });
    expect(memory.sources).toEqual([{ kind: 'note', node_id: 'Kickoff', title: 'Kickoff', ref: null, hash: 'h-Kickoff', ...said, added_at: memory.created_at }]);
  });

  it('are the memory\'s own evidence when nothing more is known, and take no row', async () => {
    const s = setup();
    const memory = s.read(await s.id('Dana runs the pilot.', { kind: 'conversation', ref: 'chat-1#4' }));
    expect(memory.sources).toEqual([{ kind: 'conversation', node_id: null, title: null, ref: 'chat-1#4', hash: null, quote: null, said_by: null, standing: null, reach: null, added_at: memory.created_at }]);
    expect(s.rows()).toBe(0);
  });

  it('grow when another note repeats it, which changes nothing else about the memory', async () => {
    const s = setup();
    s.note('Kickoff'); s.note('Standup');
    const id = await s.id('Dana runs the pilot.', s.from('Kickoff'));
    const before = s.read(id);
    const again = await s.save('Dana runs the pilot.', s.from('Standup', said));
    expect(again).toMatchObject({ ok: false, error: { code: 'DUPLICATE_MEMORY', details: { existing_id: id } } });
    const after = s.read(id);
    expect(after.sources.map((x) => [x.node_id, x.quote])).toEqual([['Kickoff', null], ['Standup', 'Dana runs the pilot']]);
    expect({ ...after, sources: [] }).toEqual({ ...before, sources: [] });
    // Read again, the same note is the same source.
    await s.save('Dana runs the pilot.', { ...s.from('Standup'), hash: 'h2' });
    expect(s.read(id).sources[1]).toMatchObject({ node_id: 'Standup', hash: 'h2', quote: 'Dana runs the pilot' });
  });

  it.each([['with', embedder], ['without', null]] as const)('grow by the chat the owner repeats it in, %s an embedder (#923)', async (_, embedderOrNone) => {
    const s = setup({ embedder: embedderOrNone });
    s.note('Kickoff');
    const id = await s.id('Dana runs the pilot.', s.from('Kickoff'));
    expect(await s.save('Dana runs the pilot.', { kind: 'conversation', ref: 'chat-1#4' }, { owner: { words: 'Dana runs the pilot', via: 'chat' } }))
      .toMatchObject({ ok: true, data: { id, operation: 'noop' } });
    expect(s.nodes(id)).toEqual(['Kickoff', 'chat-1#4']);
  });

  it('grow without an embedder too, and one chat is one source whichever message it came from', async () => {
    const s = setup({ embedder: null });
    s.note('Kickoff');
    const id = await s.id('Dana runs the pilot.', { kind: 'conversation', ref: 'chat-1#4' });
    await s.save('Dana runs the pilot.', { kind: 'conversation', ref: 'chat-1', hash: 'x' });
    await s.save('Dana runs the pilot.', s.from('Kickoff'));
    expect(s.nodes(id)).toEqual(['chat-1#4', 'Kickoff']);
  });

  it('grow when the merge check finds it already known, and go along to the version an update makes', async () => {
    let next: ConsolidationVerdict['operation'] = 'noop';
    const s = setup({ verdict: ([target]) => ({ operation: next, target_id: target!, reason: 'test' }) });
    s.note('Kickoff'); s.note('Standup'); s.note('Review');
    const first = await s.id('Dana runs the pilot.', s.from('Kickoff', said));
    expect(await s.id('Dana is the one who runs the pilot now.', s.from('Standup'))).toBe(first);
    expect(s.nodes(first)).toEqual(['Kickoff', 'Standup']);
    next = 'update';
    const second = await s.id('Dana runs the pilot, with Lee helping out on the weekly reports.', s.from('Review'));
    expect(second).not.toBe(first);
    expect(s.nodes(second)).toEqual(['Review', 'Kickoff', 'Standup']);
    expect(s.read(second).sources[1]).toMatchObject(said);
  });

  it('what a note or a chat says once corrected is compared, not turned away for reading almost alike', async () => {
    const s = setup({ verdict: ([target]) => ({ operation: 'contradict', target_id: target!, reason: 'it moved' }) });
    s.note('2026-03-02 Kickoff');
    const chat = { kind: 'conversation' as const, ref: 'chat-1', hash: 'c1' };
    for (const [n, before] of [s.from('2026-03-02 Kickoff'), chat].entries()) {
      const who = ['Dana', 'Lee'][n]!;
      const first = await s.id(`${who} starts on 3 March.`, before);
      // From one reading they are two ways to say it.
      expect(await s.save(`${who} starts on 5 March.`, before)).toMatchObject({ ok: false, error: { code: 'DUPLICATE_MEMORY' } });
      s.db.prepare("UPDATE nodes SET content_hash = 'later'").run();
      const second = await s.id(`${who} starts on 5 March.`, { ...before, hash: 'later' });
      expect(s.read(first)).toMatchObject({ superseded_by: second, expired_at: null, invalid_at: expect.any(String) });
      // Said again in the same words, it is the memory there is.
      expect(await s.save(`${who} STARTS on 5 March.`, { ...before, hash: 'later still' })).toMatchObject({ ok: false, error: { details: { existing_id: second } } });
    }
  });

  it('keep the newer words when one note gave both the old text and the new', async () => {
    const s = setup({ verdict: ([target]) => ({ operation: 'update', target_id: target!, reason: 'says more' }) });
    s.note('Kickoff');
    await s.id('Dana runs the pilot.', s.from('Kickoff', said));
    const id = await s.id('Dana runs the pilot, with Lee helping out on the weekly reports.', { ...s.from('Kickoff'), hash: 'h2', quote: 'Lee helps with weekly reports' });
    expect(s.read(id).sources).toMatchObject([{ node_id: 'Kickoff', hash: 'h2', quote: 'Lee helps with weekly reports', said_by: null }]);
  });

  it('do not grow by a near repeat with another value, or by what the owner has already answered', async () => {
    const s = setup({ verdict: ([target]) => ({ operation: 'contradict', target_id: target!, reason: 'differs' }) });
    s.note('Standup 2020-01-01'); s.note('Kickoff');
    const budget = await s.id('Budget is 40k.', s.from('Kickoff'));
    expect(await s.save('Budget is 45k.', s.from('Standup 2020-01-01'))).toMatchObject({ ok: false, error: { code: 'DUPLICATE_MEMORY' } });
    expect(s.nodes(budget)).toEqual(['Kickoff']);
    const settled = await s.id('Dana runs the pilot.', s.from('Kickoff'));
    await s.service.update({ id: settled, content: 'Dana runs the pilot.', owner: { words: 'yes, Dana runs it', via: 'web app' } });
    expect(await s.id('Dana has never been the one who runs the pilot.', s.from('Standup 2020-01-01', said), { subjects: ['Northwind'] })).toBe(settled);
    expect(s.nodes(settled)).toEqual(['Kickoff']);
    expect(s.read(settled).subjects ?? []).toEqual([]);
  });

  it('do not go to a memory that contradicts it, or to a corrected text', async () => {
    const s = setup({ verdict: ([target]) => ({ operation: 'contradict', target_id: target!, reason: 'changed' }) });
    s.note('Kickoff'); s.note('Standup');
    const first = await s.id('Dana runs the pilot.', s.from('Kickoff'));
    const second = await s.id('Dana no longer runs the pilot, Lee does.', s.from('Standup'));
    expect(s.nodes(second)).toEqual(['Standup']);
    const corrected = await s.service.update({ id: second, content: 'Dana and Lee run the pilot.', evidence: { kind: 'conversation', ref: 'chat-1#2' } });
    if (!corrected.result.ok) throw new Error('not updated');
    expect(s.nodes(corrected.result.data.id)).toEqual(['chat-1#2']);
    expect(s.nodes(first)).toEqual(['Kickoff']);
  });

  it('go to the memory kept of two repeats, not to one that replaced it for being wrong', async () => {
    const s = setup();
    s.note('Kickoff'); s.note('Standup'); s.note('Review');
    const kept = await s.id('Dana runs the pilot.', s.from('Kickoff'));
    const repeat = await s.id('Pilot lead: Dana.', s.from('Standup'));
    const wrong = await s.id('Lee runs the pilot.', s.from('Review'));
    await s.service.expire({ id: repeat, reason: `duplicate-of:${kept}`, superseded_by: kept });
    await s.service.expire({ id: wrong, reason: 'contradicted', superseded_by: kept });
    expect(s.nodes(kept)).toEqual(['Kickoff', 'Standup']);
  });

  it('are found by every way of asking for a note\'s memories', async () => {
    const s = setup();
    s.note('Pilot', 'project'); s.note('Kickoff'); s.note('Standup');
    s.db.prepare(`INSERT INTO relationships (source_id, target, rel_type, resolved_target_id) VALUES ('Standup', 'Pilot', 'wiki-link', 'Pilot')`).run();
    const id = await s.id('Dana runs the pilot.', s.from('Kickoff'));
    expect(s.listed({ project_of: 'Pilot' })).toEqual([]);
    await s.save('Dana runs the pilot.', s.from('Standup'));
    expect(s.listed({ evidence_node_ids: ['Standup'] })).toEqual([id]);
    expect(s.listed({ project_of: 'Pilot' })).toEqual([id]);
    expect(memoriesBearingOn(s.service, 'Standup').memories.map((m) => m.id)).toEqual([id]);
    // A chat's memory a summary of several projects repeats comes after one from the project's own notes.
    s.note('Rollout', 'project'); s.note('Weekly summary'); s.note('Review');
    const link = s.db.prepare(`INSERT INTO relationships (source_id, target, rel_type, resolved_target_id) VALUES (?, ?, 'wiki-link', ?)`);
    for (const [note, project] of [['Weekly summary', 'Pilot'], ['Weekly summary', 'Rollout'], ['Review', 'Pilot']] as const) link.run(note, project, project);
    const vague = await s.id('Budget is approved for one year only.', { kind: 'conversation', ref: 'chat-1#4' });
    await s.save('Budget is approved for one year only.', s.from('Weekly summary'));
    const own = await s.id('Contract ends when the review is done.', s.from('Review'));
    const order = s.service.list({ limit: 50, offset: 0, project_of: 'Pilot' });
    expect(order.ok && order.data.memories.map((m) => m.id).indexOf(own)).toBeLessThan(order.ok ? order.data.memories.map((m) => m.id).indexOf(vague) : -1);
    // One said in a chat that the project's own note says too is the project's own (Codex, #923).
    const said = await s.id('Launch is planned for the second quarter of the year.', { kind: 'conversation', ref: 'chat-2#1' });
    await s.save('Launch is planned for the second quarter of the year.', s.from('Pilot'));
    const first = s.service.list({ limit: 1, offset: 0, project_of: 'Pilot' });
    expect(first.ok && first.data.memories.map((m) => m.id)).toEqual([said]);
    // And a chat's memory from a note of this project alone comes before a note's that is filed under two.
    const summed = await s.id('Every vendor has been told about the changes.', s.from('Weekly summary'));
    const heard = await s.id('Sam asked for a quieter office space.', { kind: 'conversation', ref: 'chat-3#1' });
    await s.save('Sam asked for a quieter office space.', s.from('Review'));
    const all = s.service.list({ limit: 50, offset: 0, project_of: 'Pilot' });
    const at = (memory: number): number => (all.ok ? all.data.memories.findIndex((m) => m.id === memory) : -1);
    expect(at(heard)).toBeLessThan(at(summed));
    // Its main source alone, which is what a changed note is checked against.
    expect(s.listed({ evidence_node_id: 'Standup' })).toEqual([]);
    expect(s.listed({ evidence_node_id: 'Kickoff' })).toEqual([id]);
  });
});

describe('a memory\'s sources, when the notes change', () => {
  it('it goes with its main source as before, whatever else says it', async () => {
    const s = setup();
    s.note('Kickoff'); s.note('Standup');
    const deleted = await s.id('Dana runs the pilot.', s.from('Kickoff', said));
    await s.save('Dana runs the pilot.', s.from('Standup'));
    const gone = executeDeletion(s.db, new WriteLockManager(), '/nonexistent-vault',
      { source: 'watcher', node_id: 'Kickoff', file_path: 'Notes/Kickoff.md', unlink_file: false, reason: 'test' } as never);
    expect(gone.memories_expired).toBe(1);
    expect(s.read(deleted)).toMatchObject({ expire_reason: 'source-deleted' });
    expect(s.read(deleted).sources.map((x) => [x.node_id, x.title])).toEqual([['Kickoff', null], ['Standup', 'Standup']]);
    s.note('Review');
    const changed = await s.id('Budget is approved for one year only.', s.from('Standup'));
    await s.save('Budget is approved for one year only.', s.from('Review'));
    expect((await s.service.expire({ id: changed, reason: 'evidence-changed' })).result).toMatchObject({ ok: true, data: { expire_reason: 'evidence-changed' } });
  });

  it('merged notes keep the kept one\'s words, and the other fills in what it lacks', async () => {
    const s = setup();
    s.note('Kickoff'); s.note('Standup');
    const id = await s.id('Dana runs the pilot.', s.from('Kickoff', { quote: 'Dana runs the pilot' }));
    await s.save('Dana runs the pilot.', s.from('Standup', { quote: 'Pilot: Dana runs it', said_by: 'Lee Park' }));
    moveSources(s.db, 'Kickoff', 'Standup');
    expect(s.read(id).sources).toMatchObject([{ node_id: 'Kickoff', hash: 'h-Kickoff', quote: 'Dana runs the pilot', said_by: 'Lee Park' }]);
    expect(s.rows()).toBe(1);
  });

  it('merged notes become one source, and a purge leaves no row', async () => {
    const s = setup();
    s.note('Kickoff'); s.note('Standup');
    const id = await s.id('Dana runs the pilot.', s.from('Kickoff', said));
    await s.save('Dana runs the pilot.', s.from('Standup'));
    s.db.prepare(`UPDATE memories SET evidence_node_id = 'Kickoff' WHERE evidence_node_id = 'Standup'`).run();
    moveSources(s.db, 'Kickoff', 'Standup');
    expect(s.nodes(id)).toEqual(['Kickoff']);
    await s.service.delete({ id, purge: true, confirm: true });
    expect(s.rows()).toBe(0);
  });

  it('a memory with no known source gives none along', async () => {
    const s = setup();
    s.note('Kickoff');
    const to = await s.id('Dana runs the pilot.', s.from('Kickoff'));
    const old = await s.id('Budget is approved for one year only.', s.from('Kickoff'));
    s.db.prepare(`UPDATE memories SET evidence_kind = 'unknown', evidence_node_id = NULL, evidence_hash = NULL WHERE id = ?`).run(old);
    carrySources(s.db, s.db.prepare('SELECT * FROM memories WHERE id = ?').get(old) as MemoryRow, to, '2026-12-23T00:00:00.000Z');
    expect(s.nodes(to)).toEqual(['Kickoff']);
  });
});

describe('upgradeToMemorySources', () => {
  it('adds the table to a database without it, and a second run keeps what it holds', async () => {
    const s = setup();
    s.db.exec('DROP TABLE memory_sources');
    upgradeToMemorySources(s.db);
    s.note('Kickoff');
    const id = await s.id('Dana runs the pilot.', s.from('Kickoff', said));
    upgradeToMemorySources(s.db);
    expect(s.read(id).sources).toMatchObject([said]);
  });
});

describe('the last day a memory holds', () => {
  const metadata = (s: ReturnType<typeof setup>, id: number) => s.read(id).metadata;

  it('is kept when its source gives one, and left out when it is no day or was past when noted', async () => {
    const s = setup();
    s.note('Standup 2026-05-04');
    const from = s.from('Standup 2026-05-04');
    expect(metadata(s, await s.id('Dana is on leave through May 20.', from, { until: '2026-05-20' }))).toEqual({ until: '2026-05-20' });
    expect(metadata(s, await s.id('Lee was away all April.', from, { until: '2026-04-30' }))).toBeNull();
    expect(metadata(s, await s.id('Sam covers for them until spring comes around.', from, { until: '2026-02-31' }))).toBeNull();
    expect(metadata(s, await s.id('Budget freeze holds since March, to the end of May.', from, { until: '2026-05-31', true_since: 'March 2026', metadata: { topic: 'budget' } })))
      .toEqual({ topic: 'budget', until: '2026-05-31', true_since: 'March 2026', noted_on: '2026-05-04' });
  });

  it('goes with its wording: a new text has its own, or none', async () => {
    const s = setup({ verdict: ([target]) => ({ operation: 'update', target_id: target!, reason: 'says more' }) });
    s.note('Standup 2026-05-04');
    const from = s.from('Standup 2026-05-04');
    await s.id('Dana is on leave through May 20.', from, { until: '2026-05-20', metadata: { topic: 'leave' } });
    const back = await s.id('Dana is on leave, and Lee covers for the whole of that time.', from);
    expect(metadata(s, back)).toEqual({ topic: 'leave' });
    const again = await s.id('Dana is on leave through June 5, and Lee covers for the whole of that time.', from, { until: '2026-06-05' });
    expect(metadata(s, again)).toEqual({ topic: 'leave', until: '2026-06-05' });
    const edited = await s.service.update({ id: again, content: 'Dana is back at work.', evidence: { kind: 'conversation', ref: 'chat-1#1' } });
    if (!edited.result.ok) throw new Error('not updated');
    expect(edited.result.data.metadata).toEqual({ topic: 'leave' });
  });
});
