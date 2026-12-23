import { describe, it, expect } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { registerMemoriesTools } from '../../src/mcp/tools/memories.js';
import { MemoryService } from '../../src/memories/service.js';
import { parseMemoryNote, renderMemoryNote, validateParsedMemoryNote } from '../../src/memories/note-format.js';
import type { Embedder } from '../../src/search/embedder.js';
import { callTool } from './memories.test.js';

// backfill-ended-facts (#903): memories retired as contradicted before a contradiction ended a
// fact come back as ended facts, true until a date and linked to what replaced them.

const EV = { kind: 'conversation', ref: 'test#0' } as const;

/** Embeds text as a unit vector at an angle parsed from a leading "@<deg> " tag. */
function angleEmbedder(): Embedder {
  const embed = (text: string): Float32Array => {
    const m = /^@(\d+) /.exec(text);
    const rad = ((m ? Number(m[1]) : 90) * Math.PI) / 180;
    const v = new Float32Array(256);
    v[0] = Math.cos(rad);
    v[1] = Math.sin(rad);
    return v;
  };
  return {
    isReady: () => true,
    async embedQuery(text: string) { return embed(text); },
    async embedDocument(text: string) { return [embed(text)]; },
  };
}

function setup() {
  const db = createTestDb();
  const service = new MemoryService(db, { embedder: angleEmbedder() });
  const server = new McpServer({ name: 'test', version: '0' });
  registerMemoriesTools(server, service);
  const create = async (content: string) =>
    (await callTool(server, 'create-memory', { evidence: EV, source: 'chat', content })).data.id as number;
  const row = (id: number) => db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Record<string, unknown>;
  const dates = (id: number, d: { valid_at?: string; expired_at?: string; invalid_at?: string | null }) => {
    for (const [k, v] of Object.entries(d)) db.prepare(`UPDATE memories SET ${k} = ? WHERE id = ?`).run(v, id);
  };
  /** Retire `loser` as contradicted by `winner` the way both checks did before #903. */
  const retire = async (loser: number, winner: number | undefined, reason = 'contradicted') => {
    const res = await callTool(server, 'expire-memory', { id: loser, reason, ...(winner !== undefined ? { superseded_by: winner } : {}) });
    expect(res.ok).toBe(true);
  };
  const backfill = (args: Record<string, unknown> = {}) => callTool(server, 'backfill-ended-facts', args);
  return { db, service, server, create, row, dates, retire, backfill };
}

describe('backfill-ended-facts (#903)', () => {
  it('previews by default and changes nothing', async () => {
    const t = setup();
    const old = await t.create('@0 the deal is in discovery');
    const next = await t.create('@80 the deal is in trial');
    await t.retire(old, next);
    const before = t.row(old);
    const res = await t.backfill();
    expect(res.ok).toBe(true);
    expect(res.data).toMatchObject({ dry_run: true, ended: 1, without_vector: 0 });
    expect(res.data.samples).toMatchObject([{ memory_id: old, superseded_by: next }]);
    expect(t.row(old)).toEqual(before);
    t.db.close();
  });

  it('ends each memory retired as contradicted: live, true until its date, the link kept', async () => {
    const t = setup();
    // The save-time check set an end date: it is kept.
    const dated = await t.create('@0 the office is in Lisbon');
    const datedBy = await t.create('@30 the office is in Porto');
    await t.retire(dated, datedBy);
    t.dates(dated, { invalid_at: '2026-03-01T00:00:00.000Z', expired_at: '2026-03-05T10:00:00.000Z' });
    // No end date: the replacing memory's date.
    const plain = await t.create('@60 the pilot runs on 20 seats');
    const plainBy = await t.create('@90 the pilot runs on 40 seats');
    await t.retire(plain, plainBy);
    t.dates(plainBy, { valid_at: '2026-06-01T00:00:00.000Z' });
    t.dates(plain, { expired_at: '2026-06-03T09:00:00.000Z' });
    // A replacement dated after the retirement: the day it was retired.
    const late = await t.create('@120 the renewal is due in May');
    const lateBy = await t.create('@150 the renewal is due in June');
    await t.retire(late, lateBy);
    t.dates(lateBy, { valid_at: '2026-09-01T00:00:00.000Z' });
    t.dates(late, { expired_at: '2026-07-01T08:00:00.000Z' });
    // Nothing replaced it: the day it was retired.
    const alone = await t.create('@180 the demo uses the shared account');
    await t.retire(alone, undefined);
    t.dates(alone, { expired_at: '2026-08-02T07:00:00.000Z' });
    // Each was true from before its end.
    for (const id of [dated, plain, late, alone]) t.dates(id, { valid_at: '2026-01-01T00:00:00.000Z' });

    const preview = await t.backfill();
    expect(preview.data).toMatchObject({ ended: 4, end_dates: { kept: 1, replacement: 1, retirement: 2, start: 0 } });
    const res = await t.backfill({ dry_run: false });
    expect(res.data).toMatchObject({ dry_run: false, ended: 4 });

    const expectEnded = (id: number, invalidAt: string, supersededBy: number | null) =>
      expect(t.row(id)).toMatchObject({ expired_at: null, expire_reason: null, invalid_at: invalidAt, superseded_by: supersededBy });
    expectEnded(dated, '2026-03-01T00:00:00.000Z', datedBy);
    expectEnded(plain, '2026-06-01T00:00:00.000Z', plainBy);
    expectEnded(late, '2026-07-01T08:00:00.000Z', lateBy);
    expectEnded(alone, '2026-08-02T07:00:00.000Z', null);

    // Read as a past fact by the default listing, and its history keeps the retirement it cleared.
    const listed = await callTool(t.server, 'list-memories', { ids: [plain] });
    expect(listed.data.memories).toMatchObject([{ id: plain, invalid_at: '2026-06-01T00:00:00.000Z' }]);
    const history = await callTool(t.server, 'get-memory', { id: plain, include_history: true });
    expect(history.data.history).toMatchObject([{
      change: 'ended',
      reason: 'retired-as-contradicted-ended',
      previous: { expired_at: '2026-06-03T09:00:00.000Z', expire_reason: 'contradicted', invalid_at: null, superseded_by: plainBy },
    }]);

    // Nothing is left to end.
    expect((await t.backfill()).data).toMatchObject({ ended: 0 });
    t.db.close();
  });

  it('reads an end stamped at the retirement as no date, and never ends a fact before it began', async () => {
    const t = setup();
    // Retirements until November 2026 stamped invalid_at with the retirement's own time: the
    // replacing memory's date is used instead.
    const stamped = await t.create('@0 the team has six engineers');
    const stampedBy = await t.create('@30 the team has eight engineers');
    await t.retire(stamped, stampedBy);
    t.dates(stamped, { valid_at: '2026-02-01T00:00:00.000Z', expired_at: '2026-11-02T11:05:43.985Z', invalid_at: '2026-11-02T11:05:43.985Z' });
    t.dates(stampedBy, { valid_at: '2026-09-07T00:00:00.000Z' });
    // The replacement comes from an older note: the memory's own start, not 2010.
    const older = await t.create('@60 the account is owned by the east team');
    const olderBy = await t.create('@90 the account is owned by the west team');
    await t.retire(older, olderBy);
    t.dates(older, { valid_at: '2026-11-03T00:00:00.000Z', expired_at: '2026-11-03T12:54:00.000Z' });
    t.dates(olderBy, { valid_at: '2010-06-06T00:00:00.000Z' });
    // A stamped end whose replacement is older still: its start as well.
    const both = await t.create('@120 the pilot is paused');
    const bothBy = await t.create('@150 the pilot is live');
    await t.retire(both, bothBy);
    t.dates(both, { valid_at: '2026-09-30T00:00:00.000Z', expired_at: '2026-11-02T12:18:00.000Z', invalid_at: '2026-11-02T12:18:00.000Z' });
    t.dates(bothBy, { valid_at: '2017-06-26T00:00:00.000Z' });
    // An end the save-time check gave, earlier than the memory's start: its start.
    const early = await t.create('@180 the lead is the regional manager');
    const earlyBy = await t.create('@210 the lead is the new director');
    await t.retire(early, earlyBy);
    t.dates(early, { valid_at: '2026-07-24T00:00:00.000Z', expired_at: '2026-11-06T16:00:00.000Z', invalid_at: '2026-07-01T00:00:00.000Z' });

    const preview = await t.backfill();
    expect(preview.data).toMatchObject({ ended: 4, end_dates: { kept: 0, replacement: 1, retirement: 0, start: 3 } });
    await t.backfill({ dry_run: false });
    expect(t.row(stamped)).toMatchObject({ expired_at: null, invalid_at: '2026-09-07T00:00:00.000Z', superseded_by: stampedBy });
    expect(t.row(older)).toMatchObject({ expired_at: null, invalid_at: '2026-11-03T00:00:00.000Z', superseded_by: olderBy });
    expect(t.row(both)).toMatchObject({ expired_at: null, invalid_at: '2026-09-30T00:00:00.000Z', superseded_by: bothBy });
    expect(t.row(early)).toMatchObject({ expired_at: null, invalid_at: '2026-07-24T00:00:00.000Z', superseded_by: earlyBy });

    // Undo puts back the stamped end as it was.
    await t.backfill({ undo: true, dry_run: false });
    expect(t.row(stamped)).toMatchObject({ expired_at: '2026-11-02T11:05:43.985Z', expire_reason: 'contradicted', invalid_at: '2026-11-02T11:05:43.985Z' });
    t.db.close();
  });

  it('leaves memories retired for other reasons, and live ones, alone', async () => {
    const t = setup();
    const keep = await t.create('@0 the team meets on Mondays');
    const dup = await t.create('@30 a duplicate fact');
    const dupOf = await t.create('@60 a duplicate fact, fuller');
    await t.retire(dup, dupOf, `duplicate-of:${dupOf}`);
    const deleted = await t.create('@90 a deleted fact');
    await t.retire(deleted, undefined, 'deleted');
    const before = [keep, dup, deleted].map(t.row);
    const res = await t.backfill({ dry_run: false });
    expect(res.data).toMatchObject({ ended: 0 });
    expect([keep, dup, deleted].map(t.row)).toEqual(before);
    t.db.close();
  });

  it('notes a replacement retired since, unless the backfill ends it too, and keeps the link either way', async () => {
    const t = setup();
    const first = await t.create('@0 the budget is 10k');
    const second = await t.create('@30 the budget is 20k');
    const third = await t.create('@60 the budget is 30k');
    await t.retire(first, second);
    await t.retire(second, third);
    // Another loser whose replacement was later merged away.
    const other = await t.create('@90 the kickoff is in March');
    const merged = await t.create('@120 the kickoff is in April');
    const fuller = await t.create('@150 the kickoff is in April, in Porto');
    await t.retire(other, merged);
    await t.retire(merged, fuller, `duplicate-of:${fuller}`);

    const res = await t.backfill({ dry_run: false });
    expect(res.data).toMatchObject({ ended: 3, replacement_retired: 1 });
    expect(t.row(first)).toMatchObject({ expired_at: null, superseded_by: second });
    expect(t.row(second)).toMatchObject({ expired_at: null, superseded_by: third });
    expect(t.row(other)).toMatchObject({ expired_at: null, superseded_by: merged });
    expect(t.row(merged).expired_at).not.toBeNull();
    t.db.close();
  });

  it('only before retired_before, and refuses one it cannot read', async () => {
    const t = setup();
    const early = await t.create('@0 early fact');
    const lateOne = await t.create('@30 late fact');
    const by = await t.create('@60 the fact now');
    await t.retire(early, by);
    await t.retire(lateOne, by);
    t.dates(early, { expired_at: '2026-12-01T00:00:00.000Z' });
    t.dates(lateOne, { expired_at: '2026-12-23T00:00:00.000Z' });
    const bad = await t.backfill({ retired_before: 'before the deploy' });
    expect(bad.ok).toBe(false);
    expect(bad.error.code).toBe('INVALID_PARAMS');
    const res = await t.backfill({ dry_run: false, retired_before: '2026-12-22' });
    expect(res.data).toMatchObject({ ended: 1 });
    expect(t.row(early).expired_at).toBeNull();
    expect(t.row(lateOne).expired_at).toBe('2026-12-23T00:00:00.000Z');
    t.db.close();
  });

  it('embeds a memory that had no vector', async () => {
    const t = setup();
    const old = await t.create('@0 the vendor is Acme');
    const next = await t.create('@80 the vendor is Initech');
    await t.retire(old, next);
    const vecId = t.row(old).vec_id as number;
    t.db.prepare('DELETE FROM memory_embedding_vec WHERE id = ?').run(vecId);
    t.db.prepare('UPDATE memories SET vec_id = NULL WHERE id = ?').run(old);
    const preview = await t.backfill();
    expect(preview.data).toMatchObject({ without_vector: 1 });
    const res = await t.backfill({ dry_run: false });
    expect(res.data).toMatchObject({ ended: 1, without_vector: 1, embedded: 1 });
    expect(t.row(old).vec_id).not.toBeNull();
    t.db.close();
  });

  it('leaves the memory note editable: a block rendered before reads as stale, not as an edit', async () => {
    const t = setup();
    const old = await t.create('@0 the deal is in discovery');
    const next = await t.create('@80 the deal is in trial');
    await t.retire(old, next);
    const before = renderMemoryNote(t.service.snapshotAll(), []);
    await t.backfill({ dry_run: false });
    const parsed = parseMemoryNote(before.bytes);
    if (!parsed.ok) throw new Error('parse failed');
    const plan = validateParsedMemoryNote(parsed, t.service.snapshotAll());
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.ops.every(op => op.kind === 'noop')).toBe(true);
    t.db.close();
  });

  it('undo retires again, as before, what nothing has changed since', async () => {
    const t = setup();
    const a = await t.create('@0 fact a');
    const b = await t.create('@30 fact b');
    const by = await t.create('@60 the fact now');
    await t.retire(a, by);
    await t.retire(b, by);
    t.dates(a, { invalid_at: '2026-05-01T00:00:00.000Z' });
    const before = { a: t.row(a), b: t.row(b) };
    await t.backfill({ dry_run: false });
    // Someone brings b back as current: its change is theirs, and undo leaves it.
    const back = await callTool(t.server, 'expire-memory', { id: b, reason: 'still true', reactivate: true });
    expect(back.data).toMatchObject({ reactivated: true, invalid_at: null });

    const preview = await t.backfill({ undo: true });
    expect(preview.data).toMatchObject({ dry_run: true, retired_again: 1, changed_since: 1, already_undone: 0 });
    expect(t.row(a).expired_at).toBeNull();
    const res = await t.backfill({ undo: true, dry_run: false });
    expect(res.data).toMatchObject({ retired_again: 1, changed_since: 1 });
    const { updated_at: _u, ...was } = before.a;
    expect(t.row(a)).toMatchObject(was);
    expect(t.row(b)).toMatchObject({ expired_at: null, invalid_at: null });
    expect((await t.backfill({ undo: true })).data).toMatchObject({ retired_again: 0, already_undone: 1 });
    t.db.close();
  });
});
