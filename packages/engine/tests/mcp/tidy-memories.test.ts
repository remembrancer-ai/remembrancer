import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMemoriesServer, callTool } from './memories.test.js';
import { matchNewMemorySubjects } from '../../src/memories/subject-match.js';

let clock = 0;
/** A run is named by its time, so each step gets its own. */
const later = (): void => { clock += 1000; vi.setSystemTime(new Date(Date.parse('2026-12-23T10:00:00.000Z') + clock)); };
const cleanup: Array<() => void> = [];

function setup() {
  const made = makeMemoriesServer();
  cleanup.push(() => made.db.close());
  const { db, server } = made;
  const note = (id: string, path: string, type?: string): void => {
    db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash) VALUES (?, ?, ?, ?, ?)').run(id, `${path}.md`, path.split('/').pop(), '', `h-${id}`);
    if (type) db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run(id, type);
  };
  note('dana', 'People/Dana Whitfield', 'person');
  note('acme', 'Companies/Acme Corp', 'company');
  note('kickoff', 'Meetings/Kickoff 2021-03-04');
  const memory = (content: string, more: Record<string, unknown> = {}): number => {
    const row = { source: 'curator', scope: 'vault', content, created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z', valid_at: '2026-11-01T00:00:00.000Z', evidence_kind: 'conversation', evidence_ref: 'c#1', evidence_node_id: null, evidence_hash: null, ...more };
    return Number(db.prepare(`INSERT INTO memories (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((key) => `@${key}`).join(', ')})`).run(row).lastInsertRowid);
  };
  const FROM_KICKOFF = { evidence_kind: 'note', evidence_node_id: 'kickoff', evidence_hash: 'h', evidence_ref: null };
  const ids = {
    nobody: memory('Reviews are on Tuesdays'),
    named: memory('Dana Whitfield runs the reviews'),
    dated: memory('The budget is set each spring', FROM_KICKOFF),
    // In two groups, and dated by its text over its note.
    both: memory('Dana Whitfield has worked with Acme Corp since 2019', { ...FROM_KICKOFF, metadata_json: '{"mood":"good"}' }),
    // Its own words win over what it says about time: the owner said it.
    settled: memory('As of 2020 the office is closed', { owner_word_json: '{"at":"2026-11-02T00:00:00.000Z","act":"stated","via":"web app"}' }),
    retired: memory('The office is in Lisbon', { expired_at: '2026-11-05T09:00:00.000Z', expire_reason: 'contradicted', valid_at: '2026-01-01T00:00:00.000Z' }),
    wrong: memory('Dana Whitfield left', { expired_at: '2026-11-05T09:00:00.000Z', expire_reason: 'not-in-its-source' }),
  };
  const row = (id: number) => db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Record<string, unknown>;
  const about = (id: number) => db.prepare('SELECT node_id FROM memory_subjects WHERE memory_id = ? ORDER BY node_id').pluck().all(id);
  const tidy = async (args: Record<string, unknown> = {}) => { later(); return callTool(server, 'tidy-memories', args); };
  return { db, server, ids, row, about, tidy };
}
const all = (db: Database.Database) => ({
  memories: db.prepare('SELECT id, content, valid_at, invalid_at, expired_at, expire_reason, superseded_by, metadata_json FROM memories ORDER BY id').all(),
  subjects: db.prepare('SELECT memory_id, node_id, set_by FROM memory_subjects ORDER BY 1, 2').all(),
});

describe('tidy-memories', () => {
  // Inside this block: the helpers' own tests run in this file too, on the real clock.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); clock = 0; later(); });
  afterEach(() => { cleanup.splice(0).forEach((fn) => fn()); vi.useRealTimers(); });

  it('previews by default: every group, each memory counted once, nothing written', async () => {
    const { db, ids, tidy } = setup();
    const before = all(db);
    const { data } = await tidy();
    expect(data).toMatchObject({ dry_run: true, memories_read: 5, memories: 4, runs: [] });
    expect(data.run).toBeUndefined();
    expect(data.groups.subjects).toEqual({ memories: 2, samples: [
      { memory_id: ids.named, content: 'Dana Whitfield runs the reviews', subjects: ['Dana Whitfield'] },
      { memory_id: ids.both, content: 'Dana Whitfield has worked with Acme Corp since 2019', subjects: ['Dana Whitfield', 'Acme Corp'] },
    ] });
    expect(data.groups.dates.samples).toEqual([
      { memory_id: ids.dated, content: 'The budget is set each spring', valid_at_before: '2026-11-01T00:00:00.000Z', valid_at_after: '2021-03-04T00:00:00.000Z', note_title: 'Kickoff 2021-03-04' },
      { memory_id: ids.both, content: 'Dana Whitfield has worked with Acme Corp since 2019', valid_at_before: '2026-11-01T00:00:00.000Z', valid_at_after: '2019-01-01T00:00:00.000Z', stated: '2019' },
    ]);
    expect(data.groups.ended).toMatchObject({ memories: 1, samples: [{ memory_id: ids.retired, invalid_at: '2026-11-05T09:00:00.000Z' }] });
    expect(all(db)).toEqual(before);
  });

  it('writes the groups asked for as one run, and undoes exactly that run', async () => {
    const { db, ids, row, about, tidy } = setup();
    const untouched = all(db);
    const first = await tidy({ dry_run: false, groups: ['ended'] });
    expect(first.data).toMatchObject({ memories: 1, groups: { ended: { memories: 1 } } });
    expect(first.data.groups.subjects).toBeUndefined();
    expect(row(ids.retired)).toMatchObject({ expired_at: null, invalid_at: '2026-11-05T09:00:00.000Z' });
    const between = all(db);

    const second = await tidy({ dry_run: false });
    expect(second.data).toMatchObject({ dry_run: false, memories: 3, run: expect.any(String) });
    expect(about(ids.both)).toEqual(['acme', 'dana']);
    expect(row(ids.both)).toMatchObject({ valid_at: '2019-01-01T00:00:00.000Z', updated_at: second.data.run });
    expect(JSON.parse(String(row(ids.both).metadata_json))).toEqual({ mood: 'good', true_since: '2019', noted_on: '2021-03-04' });
    expect(row(ids.settled).valid_at).toBe('2026-11-01T00:00:00.000Z');
    expect((await tidy()).data).toMatchObject({ memories: 0, runs: [
      { run: second.data.run, memories: 3, can_undo: 3, undone: 0 }, { run: first.data.run, memories: 1, can_undo: 1, undone: 0 },
    ] });

    // A preview of the undo writes nothing.
    const after = all(db);
    expect((await tidy({ undo: second.data.run })).data).toMatchObject({ dry_run: true, restored: 3 });
    expect(all(db)).toEqual(after);
    expect((await tidy({ undo: second.data.run, dry_run: false })).data).toMatchObject({ restored: 3, changed_since: 0, already_undone: 0 });
    expect(all(db)).toEqual(between);
    expect((await tidy({ undo: second.data.run, dry_run: false })).data).toMatchObject({ restored: 0, already_undone: 3 });
    expect((await tidy({ undo: first.data.run, dry_run: false })).data).toMatchObject({ restored: 1 });
    expect(all(db)).toEqual(untouched);
    expect((await tidy({ samples: 0 })).data.runs).toMatchObject([{ can_undo: 0, undone: 3 }, { can_undo: 0, undone: 1 }]);
  });

  it('leaves alone what changed after the run, and subjects that are not the run’s', async () => {
    const { db, server, ids, row, about, tidy } = setup();
    // Matched as it was written.
    const fresh = Number(db.prepare(`INSERT INTO memories (source, scope, content, created_at, updated_at, evidence_kind, evidence_ref) VALUES ('chat', 'vault', 'Dana Whitfield likes tea', '2026-12-01', '2026-12-01', 'conversation', 'c')`).run().lastInsertRowid);
    expect(matchNewMemorySubjects(db, fresh)).toBe(1);
    const { data: { run } } = await tidy({ dry_run: false });
    later();
    expect((await callTool(server, 'update-memory', { id: ids.named, category: 'rule' })).ok).toBe(true);
    expect((await tidy()).data.runs).toEqual([{ run, memories: 4, can_undo: 3, undone: 0 }]);
    expect((await tidy({ undo: run, dry_run: false })).data).toMatchObject({ restored: 3, changed_since: 1 });
    expect(about(ids.named)).toEqual(['dana']);
    expect(row(ids.named).category).toBe('rule');
    expect(about(ids.both)).toEqual([]);
    expect(about(fresh)).toEqual(['dana']);
    // The next run finds again what the undo put back.
    expect((await tidy()).data.memories).toBe(3);
  });

  it('ends a fact by the dates the run corrects, and gives what it brings back its own', async () => {
    const { db, ids, row, about, tidy } = setup();
    const add = (content: string, more: Record<string, unknown>): number => {
      const values = { source: 'curator', scope: 'vault', content, created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z', valid_at: '2026-11-01T00:00:00.000Z', evidence_kind: 'note', evidence_node_id: 'kickoff', evidence_hash: 'h', ...more };
      return Number(db.prepare(`INSERT INTO memories (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values).map((key) => `@${key}`).join(', ')})`).run(values).lastInsertRowid);
    };
    const retired = { expired_at: '2026-11-05T09:00:00.000Z', expire_reason: 'contradicted' };
    // Its replacement is dated by when it was written, and the run dates it by its note.
    const old = add('The office is in Porto', { ...retired, valid_at: '2020-01-01T00:00:00.000Z', superseded_by: ids.dated });
    // Its own start is wrong too: held to it, the end would be the day it was written.
    const since = add('Acme Corp runs the pilot', { ...retired, superseded_by: ids.settled });
    db.prepare("UPDATE memories SET valid_at = '2021-06-01T00:00:00.000Z' WHERE id = ?").run(ids.settled);
    const before = all(db);

    // Alone, it changes no date, and the end still rests on the one the replacement should have.
    expect((await tidy({ groups: ['ended'] })).data.groups.ended.samples).toMatchObject([
      { memory_id: ids.retired }, { memory_id: old, invalid_at: '2021-03-04T00:00:00.000Z' }, { memory_id: since, invalid_at: '2026-11-01T00:00:00.000Z' },
    ]);
    const { data } = await tidy({ dry_run: false });
    expect(data).toMatchObject({ memories: 6, groups: { subjects: { memories: 2 }, dates: { memories: 2 }, ended: { memories: 3 } } });
    expect(row(old)).toMatchObject({ expired_at: null, invalid_at: '2021-03-04T00:00:00.000Z' });
    expect(row(since)).toMatchObject({ expired_at: null, valid_at: '2021-03-04T00:00:00.000Z', invalid_at: '2021-06-01T00:00:00.000Z' });
    expect(about(since)).toEqual(['acme']);
    expect((await tidy()).data.memories).toBe(0);
    await tidy({ undo: data.run, dry_run: false });
    expect(all(db)).toEqual(before);
  });

  it('undoes the runs of the jobs it replaced, but not what the owner settled since', async () => {
    const { db, ids, row, tidy } = setup();
    // As those jobs wrote them: one history row a memory, all with the run's time.
    const wrote = (id: number, run: string, change: string, reason: string, set: Record<string, unknown>, previous: Record<string, unknown>): void => {
      db.prepare(`UPDATE memories SET ${Object.keys(set).map((key) => `${key} = @${key}`).join(', ')}, updated_at = @run WHERE id = @id`).run({ ...set, run, id });
      db.prepare('INSERT INTO memory_history (memory_id, changed_at, change, reason, previous_json) VALUES (?, ?, ?, ?, ?)').run(id, run, change, reason, JSON.stringify(previous));
    };
    const [byNote, byText, ended] = ['2026-11-20T03:50:00.000Z', '2026-12-06T21:31:00.000Z', '2026-12-23T01:36:00.000Z'];
    const before = all(db);
    const written = { valid_at: '2026-11-01T00:00:00.000Z' };
    for (const id of [ids.dated, ids.nobody]) wrote(id, byNote, 'edited', 'dated-by-note', { valid_at: '2021-03-04T00:00:00.000Z' }, written);
    wrote(ids.both, byText, 'edited', 'dated-by-text', { valid_at: '2019-01-01T00:00:00.000Z', metadata_json: '{"mood":"good","true_since":"2019","noted_on":"2026-11-01"}' }, { ...written, metadata: { mood: 'good' } });
    const retired = { expired_at: '2026-11-05T09:00:00.000Z', expire_reason: 'contradicted', invalid_at: null, superseded_by: null };
    wrote(ids.retired, ended, 'ended', 'retired-as-contradicted-ended', { expired_at: null, expire_reason: null, invalid_at: '2026-11-05T09:00:00.000Z' }, retired);

    expect((await tidy({ samples: 0 })).data.runs).toEqual([
      { run: ended, memories: 1, can_undo: 1, undone: 0 }, { run: byText, memories: 1, can_undo: 1, undone: 0 }, { run: byNote, memories: 2, can_undo: 2, undone: 0 },
    ]);
    // Their word can be marked without moving updated_at: what the run gave it stays.
    const word = db.prepare('UPDATE memories SET owner_word_json = ? WHERE id = ?');
    for (const id of [ids.nobody, ids.retired]) word.run('{"at":"2026-12-23T09:00:00.000Z","act":"stated","via":"web app"}', id);
    expect((await tidy({ samples: 0 })).data.runs).toMatchObject([{ can_undo: 0 }, { can_undo: 1 }, { can_undo: 1 }]);
    expect((await tidy({ undo: ended, dry_run: false })).data).toMatchObject({ restored: 0, changed_since: 1 });
    expect(row(ids.retired).expired_at).toBeNull();
    word.run(null, ids.retired);

    expect((await tidy({ undo: ended, dry_run: false })).data).toMatchObject({ restored: 1, changed_since: 0 });
    expect((await tidy({ undo: byText, dry_run: false })).data).toMatchObject({ restored: 1 });
    expect((await tidy({ undo: byNote, dry_run: false })).data).toMatchObject({ restored: 1, changed_since: 1 });
    expect(row(ids.nobody).valid_at).toBe('2021-03-04T00:00:00.000Z');
    db.prepare('UPDATE memories SET valid_at = ? WHERE id = ?').run(written.valid_at, ids.nobody);
    expect(all(db)).toEqual(before);
  });

  it('says when there is no such run', async () => {
    const { tidy } = setup();
    expect(await tidy({ undo: 'yesterday' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});
