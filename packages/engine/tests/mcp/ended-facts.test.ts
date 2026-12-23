import { describe, it, expect } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { registerMemoriesTools } from '../../src/mcp/tools/memories.js';
import { MemoryService } from '../../src/memories/service.js';
import { memoriesBearingOn } from '../../src/memories/bearing.js';
import type { Embedder } from '../../src/search/embedder.js';
import type { MemoryConsolidator } from '../../src/mcp/tools/memory-consolidation.js';
import { callTool } from './memories.test.js';

// An ended fact (#903): a memory whose fact was true and changed stays live, read as true until
// its invalid_at, instead of being retired and hidden.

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

function setup(consolidator?: MemoryConsolidator) {
  const db = createTestDb();
  const service = new MemoryService(db, { embedder: angleEmbedder(), ...(consolidator ? { consolidator } : {}) });
  const server = new McpServer({ name: 'test', version: '0' });
  registerMemoriesTools(server, service);
  const create = async (content: string, extra: Record<string, unknown> = {}) =>
    (await callTool(server, 'create-memory', { evidence: EV, source: 'chat', content, ...extra })).data.id as number;
  const row = (id: number) => db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Record<string, unknown>;
  const setValidAt = (id: number, at: string) => db.prepare('UPDATE memories SET valid_at = ?, created_at = ? WHERE id = ?').run(at, at, id);
  return { db, service, server, create, row, setValidAt };
}

describe('expire-memory keep_readable (#903)', () => {
  it('ends the fact: the memory stays live, true until the superseding memory\'s date', async () => {
    const t = setup();
    const old = await t.create('@0 the deal is in discovery');
    const next = await t.create('@80 the deal is in trial');
    t.setValidAt(old, '2026-11-01T00:00:00.000Z');
    t.setValidAt(next, '2026-12-19T00:00:00.000Z');
    const res = await callTool(t.server, 'expire-memory', { id: old, reason: 'stage moved', superseded_by: next, keep_readable: true });
    expect(res.ok).toBe(true);
    expect(res.data).toMatchObject({ id: old, ended: true, expired_at: null, invalid_at: '2026-12-19T00:00:00.000Z', superseded_by: next });
    const history = await callTool(t.server, 'get-memory', { id: old, include_history: true });
    expect(history.data.history).toMatchObject([{ change: 'ended', reason: 'stage moved' }]);
    const again = await callTool(t.server, 'expire-memory', { id: old, reason: 'stage moved', superseded_by: next, keep_readable: true });
    expect(again.data).toMatchObject({ already_ended: true, invalid_at: '2026-12-19T00:00:00.000Z' });
    t.db.close();
  });

  it('a superseding memory dated before this one began ends it at its own start, never earlier', async () => {
    // The replacement comes from an older note: its date is no end for a fact a later note stated.
    const t = setup();
    const old = await t.create('@0 the deal is in discovery');
    const next = await t.create('@80 the deal is in trial');
    t.setValidAt(old, '2026-11-01T00:00:00.000Z');
    t.setValidAt(next, '2010-06-06T00:00:00.000Z');
    const res = await callTool(t.server, 'expire-memory', { id: old, reason: 'stage moved', superseded_by: next, keep_readable: true });
    expect(res.data).toMatchObject({ ended: true, invalid_at: '2026-11-01T00:00:00.000Z', superseded_by: next });
    t.db.close();
  });

  it('takes a given end date, as a day or a time, and refuses one it cannot read', async () => {
    const t = setup();
    const id = await t.create('@0 the office is in Lisbon');
    const bad = await callTool(t.server, 'expire-memory', { id, reason: 'moved', keep_readable: true, invalid_at: 'last spring' });
    expect(bad.ok).toBe(false);
    expect(bad.error.code).toBe('INVALID_PARAMS');
    expect(t.row(id).invalid_at).toBeNull();
    const res = await callTool(t.server, 'expire-memory', { id, reason: 'moved', keep_readable: true, invalid_at: '2026-04-01' });
    expect(res.data).toMatchObject({ ended: true, invalid_at: '2026-04-01T00:00:00.000Z', superseded_by: null });
    t.db.close();
  });

  it('without a date or a superseding memory, ends it now', async () => {
    const t = setup();
    const id = await t.create('@0 the office is in Lisbon');
    const before = new Date().toISOString();
    const res = await callTool(t.server, 'expire-memory', { id, reason: 'moved', keep_readable: true });
    expect(res.data.invalid_at >= before).toBe(true);
    t.db.close();
  });

  it('refuses an end in the future: a fact that ends later has not ended yet', async () => {
    const t = setup();
    const id = await t.create('@0 do not mention the launch');
    const res = await callTool(t.server, 'expire-memory', { id, reason: 'until launch', keep_readable: true, invalid_at: '2099-01-15' });
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('INVALID_PARAMS');
    expect(t.row(id).invalid_at).toBeNull();
    // A superseding memory dated ahead ends it now, not later.
    const next = await t.create('@80 the launch moved');
    t.db.prepare('UPDATE memories SET valid_at = ? WHERE id = ?').run('2099-01-15T00:00:00.000Z', next);
    const before = new Date().toISOString();
    const ended = await callTool(t.server, 'expire-memory', { id, reason: 'moved', keep_readable: true, superseded_by: next });
    expect(ended.data.invalid_at >= before && ended.data.invalid_at < '2099').toBe(true);
    t.db.close();
  });

  it('cannot be combined with purge or reactivate', async () => {
    const t = setup();
    const id = await t.create('@0 a fact');
    const purge = await callTool(t.server, 'expire-memory', { id, purge: true, confirm: true, keep_readable: true });
    expect(purge.error.code).toBe('INVALID_PARAMS');
    const reactivate = await callTool(t.server, 'expire-memory', { id, reason: 'x', reactivate: true, keep_readable: true });
    expect(reactivate.error.code).toBe('INVALID_PARAMS');
    expect(t.row(id)).toMatchObject({ expired_at: null, invalid_at: null });
    t.db.close();
  });

  it('leaves a retired memory alone', async () => {
    const t = setup();
    const id = await t.create('@0 a fact');
    await callTool(t.server, 'expire-memory', { id, reason: 'deleted' });
    const res = await callTool(t.server, 'expire-memory', { id, reason: 'moved', keep_readable: true });
    expect(res.data).toMatchObject({ already_expired: true, invalid_at: null });
    t.db.close();
  });
});

describe('reactivate an ended memory (#903)', () => {
  it('clears its end and replacement, and keeps them in its history', async () => {
    const t = setup();
    const old = await t.create('@0 the deal is in discovery');
    const next = await t.create('@80 the deal is in trial');
    await callTool(t.server, 'expire-memory', { id: old, reason: 'stage moved', superseded_by: next, keep_readable: true, invalid_at: '2026-12-19' });
    const res = await callTool(t.server, 'expire-memory', { id: old, reason: 'owner: still true', reactivate: true });
    expect(res.data).toMatchObject({ reactivated: true, expired_at: null, invalid_at: null, superseded_by: null });
    const history = await callTool(t.server, 'get-memory', { id: old, include_history: true });
    expect(history.data.history).toMatchObject([
      { change: 'ended', reason: 'stage moved' },
      { change: 'reactivated', reason: 'owner: still true', previous: { invalid_at: '2026-12-19T00:00:00.000Z', superseded_by: next } },
    ]);
    const live = await callTool(t.server, 'expire-memory', { id: old, reason: 'again', reactivate: true });
    expect(live.data.already_live).toBe(true);
    t.db.close();
  });
});

describe('editing an ended fact (#903)', () => {
  it('keeps it ended: a new version of its text keeps the end and the memory that ended it', async () => {
    const t = setup();
    const old = await t.create('@0 the deal is in discovry');
    const next = await t.create('@80 the deal is in trial');
    await callTool(t.server, 'expire-memory', { id: old, reason: 'stage moved', superseded_by: next, keep_readable: true, invalid_at: '2026-12-19' });
    const res = await callTool(t.server, 'update-memory', { id: old, content: '@0 the deal is in discovery', evidence: EV });
    expect(res.error ?? null).toBeNull();
    const version = res.data.id as number;
    expect(version).not.toBe(old);
    expect(t.row(version)).toMatchObject({ expired_at: null, invalid_at: '2026-12-19T00:00:00.000Z', superseded_by: next });
    expect(t.row(old)).toMatchObject({ expire_reason: 'superseded-by-update', superseded_by: version });
    t.db.close();
  });

  it('a category edit leaves its end alone', async () => {
    const t = setup();
    const id = await t.create('@0 the deal is in discovery');
    await callTool(t.server, 'expire-memory', { id, reason: 'moved', keep_readable: true, invalid_at: '2026-12-19' });
    await callTool(t.server, 'update-memory', { id, category: 'note' });
    expect(t.row(id)).toMatchObject({ category: 'note', invalid_at: '2026-12-19T00:00:00.000Z' });
    t.db.close();
  });
});

describe('an ended fact is settled (#903)', () => {
  it('is never a merge candidate: the same fact said again is added, not dropped as a repeat', async () => {
    let calls = 0;
    const t = setup({ async consolidate() { calls += 1; return { operation: 'add', reason: 'x' }; } });
    const old = await t.create('@0 the deal is in discovery');
    await callTool(t.server, 'expire-memory', { id: old, reason: 'moved', keep_readable: true });
    const res = await callTool(t.server, 'create-memory', { evidence: EV, source: 'chat', content: '@0 the deal is in discovery' });
    expect(res.data.operation).toBe('add');
    expect(res.data.id).not.toBe(old);
    expect(calls).toBe(0);
    t.db.close();
  });

  it('is read as of a day before its end, and not after', async () => {
    const t = setup();
    const id = await t.create('@0 the office is in Lisbon');
    t.setValidAt(id, '2026-01-01T00:00:00.000Z');
    await callTool(t.server, 'expire-memory', { id, reason: 'moved', keep_readable: true, invalid_at: '2026-06-01' });
    const ids = async (asOf: string) =>
      ((await callTool(t.server, 'list-memories', { source: 'chat', as_of: asOf })).data.memories as Array<{ id: number }>).map((m) => m.id);
    expect(await ids('2026-03-01T00:00:00.000Z')).toEqual([id]);
    expect(await ids('2026-07-01T00:00:00.000Z')).toEqual([]);
    t.db.close();
  });

  it('is no noop or update target when it ended while the merge call ran', async () => {
    let target = 0;
    let end: () => void = () => {};
    for (const operation of ['noop', 'update'] as const) {
      const t = setup({ async consolidate() { end(); return { operation, target_id: target, reason: 'same' }; } });
      target = await t.create('@0 the deal is in discovery');
      end = () => { t.db.prepare("UPDATE memories SET invalid_at = '2026-12-19T00:00:00.000Z' WHERE id = ?").run(target); };
      const res = await callTool(t.server, 'create-memory', { evidence: EV, source: 'chat', content: '@20 the deal is in discovery stage' });
      expect(res.data.operation).toBe('add');
      expect(t.row(target)).toMatchObject({ expired_at: null, invalid_at: '2026-12-19T00:00:00.000Z' });
      t.db.close();
      end = () => {};
    }
  });

  it('carries its end into get-node include_memories', async () => {
    const t = setup();
    t.db.prepare('INSERT INTO nodes (id, file_path, title) VALUES (?, ?, ?)').run('n1', 'n1.md', 'Acme');
    const note = { kind: 'note', node_id: 'n1', hash: 'h' };
    const ended = await t.create('@0 Acme uses one shared demo org', { evidence: note, source: 'curator' });
    const current = await t.create('@80 Acme has 40 staff', { evidence: note, source: 'curator' });
    await callTool(t.server, 'expire-memory', { id: ended, reason: 'changed', keep_readable: true, invalid_at: '2026-05-01' });
    const rule = await t.create('@40 never share Acme pricing', { evidence: note, source: 'curator', category: 'rule' });
    await callTool(t.server, 'expire-memory', { id: rule, reason: 'lifted', keep_readable: true, invalid_at: '2026-06-01' });
    const bearing = memoriesBearingOn(t.service, 'n1').memories;
    expect(bearing.find((m) => m.id === ended)).toMatchObject({ invalid_at: '2026-05-01T00:00:00.000Z' });
    expect(bearing.find((m) => m.id === current)).not.toHaveProperty('invalid_at');
    // Ended ones go after every current one, an ended rule included.
    expect(bearing.map((m) => m.id)[0]).toBe(current);
    t.db.close();
  });
});
