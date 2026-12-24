import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { MemoryService, getMemoryRow } from '../../src/memories/service.js';
import { upgradeConversationsStore } from '../../src/db/migrate.js';
import { registerMemoriesTools } from '../../src/mcp/tools/memories.js';
import type { ConsolidationVerdict, MemoryConsolidator } from '../../src/mcp/tools/memory-consolidation.js';
import type { Embedder } from '../../src/search/embedder.js';
import { dueOf, noteNight } from '../../src/memories/attention.js';
import { openQuestionOf, ownerWordOf, statementOf } from '../../src/memories/owner-word.js';
import { tidyMemories } from '../../src/memories/tidy.js';
import { WEB_APP_CLIENT_ID } from '../../src/web-app/sessions.js';
import {
  clearEarlierOwnerWords, markEarlierOwnerWords, markEarlierOwnerWordsOnce,
} from '../../src/memories/earlier-owner-words.js';

// What the owner says about a memory stands: no check, sweep or model changes it, and when a newer
// source disagrees both are kept and the owner is asked.

const EV = { kind: 'conversation', ref: 'test#0' } as const;
const CHAT = { authInfo: { token: 't', clientId: '3f8a5c2e-0000-4000-8000-000000000000', scopes: [] } };
const SWEEP = { authInfo: { token: 't', clientId: 'service-curator', scopes: [] } };
const WEB_APP = { authInfo: { token: '', clientId: WEB_APP_CLIENT_ID, scopes: [] } };
const CHAT_MODEL = { ...SWEEP, _meta: { 'vault-engine/chat-model': 'Obsidian chat' } };

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

/** The angle a leading "@<letter> " gives a text's vector. Letters, since figures are compared. */
const DEGREES: Record<string, number> = { a: 0, b: 1, c: 5, d: 30, e: 31, f: 40, g: 60, h: 80 };

function angleEmbedder(embedding: (text: string) => Promise<void> = async () => {}): Embedder {
  const embed = (text: string): Float32Array => {
    const rad = ((DEGREES[/^@(\w) /.exec(text)?.[1] ?? ''] ?? 90) * Math.PI) / 180;
    const v = new Float32Array(256);
    v[0] = Math.cos(rad); v[1] = Math.sin(rad);
    return v;
  };
  return { isReady: () => true, embedQuery: async (t) => { await embedding(t); return embed(t); }, embedDocument: async (t) => [embed(t)] };
}

function setup(opts: { embedder?: boolean; verdict?: () => ConsolidationVerdict; embedding?: (text: string) => Promise<void> } = {}) {
  const database = db = createTestDb();
  const consolidator = opts.verdict ? { consolidate: async () => opts.verdict!() } as unknown as MemoryConsolidator : undefined;
  const service = new MemoryService(database, {
    ...(opts.embedder === false ? {} : { embedder: angleEmbedder(opts.embedding) }), ...(consolidator ? { consolidator } : {}),
  });
  const server = new McpServer({ name: 'test', version: '0' });
  registerMemoriesTools(server, service, { editorLabel: () => 'client 3f8a5c2e "Chat App"' });
  const call = async (name: string, args: Record<string, unknown>, extra: Record<string, unknown> = CHAT) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tool = (server as any)._registeredTools[name];
    return JSON.parse((await tool.handler(args, extra)).content[0].text);
  };
  const save = async (content: string, extra: Record<string, unknown> = {}, as = CHAT as Record<string, unknown>) =>
    call('create-memory', { source: 'chat', scope: 'vault', content, evidence: EV, ...extra }, as);
  const row = (id: number) => getMemoryRow(database, id)!;
  const note = (id: string, day: string | null, createdAt = Date.parse(`${day}T12:00:00Z`)) => {
    database.prepare(`INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES (?, ?, ?, '', 'h', 0, 0, ?)`)
      .run(id, `Notes/${id}.md`, day === null ? id : `${day} ${id}`, createdAt);
  };
  return { db: database, service, server, call, save, row, note };
}

const fromNote = (id: string) => ({ source: 'curator', evidence: { kind: 'note', node_id: id, hash: 'h' } });

describe('giving the owner\'s word', () => {
  it('puts what is close to it in line for the check, also when the merge check fails', async () => {
    const t = setup({ verdict: () => { throw new Error('403 Key limit exceeded'); } });
    noteNight(t.db, 'ran');
    const old = (await t.save('@c Dana owns the budget')).data.id;
    const far = (await t.save('@h Lee runs Northwind')).data.id;
    t.db.prepare('DELETE FROM memory_attention').run();
    const said = await t.save('@d Dana no longer owns the budget', { owner_words: 'Dana no longer owns the budget' });
    expect(said).toMatchObject({ ok: true, warnings: [{ code: 'MEMORY_CONSOLIDATION_FAILED' }] });
    // The check is shown what they said, near or not (Codex, #930).
    expect(dueOf(t.db, old).reasons).toEqual([{ why: `the user has ruled on memory ${said.data.id}, which is close to it`, other_id: said.data.id }]);
    expect(dueOf(t.db, far).reasons).toEqual([]);
    expect(dueOf(t.db, said.data.id).reasons).toEqual([]);
  });

  it('marks what the user said, corrected, confirmed, ended, retired and brought back', async () => {
    const t = setup();
    const said = (await t.save('@a Dana runs Acme', { owner_words: 'Dana runs Acme' })).data;
    expect(said.owner_word).toMatchObject({ act: 'stated', words: 'Dana runs Acme', via: 'client 3f8a5c2e "Chat App"', ref: 'test#0' });

    const fixed = (await t.call('update-memory', { id: said.id, content: '@a Lee runs Acme', evidence: EV, owner_words: 'no, Lee does' })).data;
    expect(fixed.owner_word).toMatchObject({ act: 'corrected', words: 'no, Lee does' });
    expect(ownerWordOf(t.row(said.id))).toMatchObject({ act: 'corrected' });

    const confirmed = (await t.call('update-memory', { id: fixed.id, owner_words: 'yes, still Lee' })).data;
    expect(confirmed).toMatchObject({ id: fixed.id, content: '@a Lee runs Acme', owner_word: { act: 'confirmed', words: 'yes, still Lee' } });

    const ended = (await t.call('expire-memory', { id: fixed.id, reason: 'left', keep_readable: true, owner_words: 'Lee left' })).data;
    expect(ended).toMatchObject({ ended: true, owner_word: { act: 'ended' } });
    const back = (await t.call('expire-memory', { id: fixed.id, reason: 'mistake', reactivate: true, owner_words: 'Lee is back' })).data;
    expect(back).toMatchObject({ invalid_at: null, owner_word: { act: 'brought_back' } });
    const gone = (await t.call('expire-memory', { id: fixed.id, reason: 'never true', owner_words: 'that was never right' })).data;
    expect(gone.expired_at).not.toBeNull();
    expect(gone.owner_word).toMatchObject({ act: 'retired', words: 'that was never right' });

    const history = (await t.call('get-memory', { id: fixed.id, include_history: true })).data.history as Array<{ change: string }>;
    expect(history.filter((h) => h.change === 'owner').length).toBeGreaterThanOrEqual(3);
  });

  it('is taken from a chat or a local client, never from a service of the suite', async () => {
    const t = setup();
    const refused = await t.save('@a Dana runs Acme', { owner_words: 'Dana runs Acme' }, SWEEP);
    expect(refused.error.code).toBe('INVALID_PARAMS');
    expect(t.db.prepare('SELECT COUNT(*) c FROM memories').get()).toEqual({ c: 0 });
    // The suite's own chat gives where it found the quote; one from before that check is asked to update.
    expect((await t.save('@a Dana runs Acme', { owner_words: 'Dana runs Acme' }, CHAT_MODEL)).error.message).toMatch(/did not check/);
    const quoted = await t.save('@a Dana runs Acme', { owner_words: 'Dana runs Acme', owner_words_ref: 'chat-1#4' }, CHAT_MODEL);
    expect(quoted.data.owner_word).toMatchObject({ ref: 'chat-1#4', via: expect.stringMatching(/^chat "Obsidian chat"/) });
    const over = await t.call('expire-memory', { id: quoted.data.id, reason: 'left', keep_readable: true, owner_words: 'she left', owner_words_ref: 'chat-1#6' }, CHAT_MODEL);
    expect(over.data.owner_word).toMatchObject({ act: 'ended', ref: 'chat-1#6' });
    // The web app's own box: the user types the memory, and no model is involved.
    const typed = await t.save('@g Sam keeps the minutes', { source: 'web-app', owner_words: 'Sam keeps the minutes' }, WEB_APP);
    expect(typed.data.owner_word).toMatchObject({ act: 'stated', via: 'web app' });
    expect((await t.save('@h Lee runs Northwind', { owner_words: 'Lee runs Northwind' }, {})).data.owner_word.via).toBe('a local client');
  });

  it('a chat may not call a source theirs without it; a service that read the note may', async () => {
    const t = setup();
    const said = { ...EV, quote: 'Dana runs Acme', said_by: 'The owner' };
    const by = async (content: string, as: Record<string, unknown>, extra = {}) => {
      const { data } = await t.save(content, { evidence: said, ...extra }, as);
      return (await t.call('get-memory', { id: data.id })).data.sources[0].said_by;
    };
    expect(await by('@a Dana runs Acme', CHAT)).toBeNull();
    expect(await by('@d Sam keeps the minutes', CHAT, { owner_words: 'Sam keeps the minutes' })).toBe('The owner');
    expect(await by('@h Lee runs Northwind', SWEEP)).toBe('The owner');
  });

  it('is what the user does on the web app\'s Memory page, without a quote', async () => {
    const t = setup();
    const act = (name: string, args: Record<string, unknown>) => t.call(name, args, WEB_APP);
    const made = (await act('create-memory', { source: 'owner', scope: 'vault', content: '@a Dana runs Acme', evidence: { kind: 'conversation', ref: 'web-app' } })).data;
    expect(made.owner_word).toMatchObject({ act: 'stated', via: 'web app' });
    expect(made.owner_word).not.toHaveProperty('words');
    const changed = (await act('update-memory', { id: made.id, content: '@g Lee runs Acme', evidence: { kind: 'conversation', ref: 'web-app' } })).data;
    expect(changed.owner_word.act).toBe('corrected');
    expect((await act('update-memory', { id: changed.id })).data.owner_word.act).toBe('confirmed');
    expect((await act('expire-memory', { id: changed.id, keep_readable: true, reason: 'left' })).data.owner_word.act).toBe('ended');
    expect((await act('expire-memory', { id: changed.id, reason: 'reactivated', reactivate: true })).data.owner_word.act).toBe('brought_back');
    expect((await act('expire-memory', { id: changed.id, purge: true, confirm: true })).ok).toBe(true);

    // Of two look-alikes they keep one: the other is a repeat, not a mistake.
    const kept = (await t.save('@d Sam keeps the minutes')).data.id;
    const repeat = (await t.save('@h Sam keeps the minutes')).data.id;
    await act('expire-memory', { id: repeat, reason: `duplicate-of:${kept}`, superseded_by: kept, unless_subjects_apart: true });
    expect(ownerWordOf(t.row(repeat))?.act).toBe('retired');
    await act('expire-memory', { id: kept, reason: 'x', purge: true, confirm: true });
    expect((await t.save('@h Sam keeps the minutes')).ok).toBe(true);
  });

  it('leaves a memory nobody ruled on without the fields', async () => {
    const t = setup();
    const { data } = await t.save('@a Dana runs Acme');
    expect(data).not.toHaveProperty('owner_word');
    expect(data).not.toHaveProperty('open_question');
  });

  it('confirms a memory that already says it in the same words, and keeps a near one beside it', async () => {
    const t = setup();
    const first = (await t.save('@a The rent is 2000')).data;
    const same = (await t.save('@a the rent is 2000', { owner_words: 'the rent is 2000' })).data;
    expect(same).toMatchObject({ id: first.id, operation: 'noop', owner_word: { act: 'stated' } });
    // Nearly the same text, another figure: the owner's words are not turned away as a repeat.
    const other = (await t.save('@b The rent is 2100', { owner_words: 'rent is 2100' }));
    expect(other.ok).toBe(true);
    expect(other.data.id).not.toBe(first.id);
  });

  it('works without an embedder', async () => {
    const t = setup({ embedder: false });
    const first = (await t.save('The rent is 2000')).data;
    expect((await t.save('The rent is 2000', { owner_words: 'rent is 2000' })).data).toMatchObject({ id: first.id, operation: 'noop' });
    await t.call('expire-memory', { id: first.id, reason: 'wrong', owner_words: 'wrong' });
    expect((await t.save('The rent is 2000')).error.details).toMatchObject({ ruled_out: true, existing_id: first.id });
  });
});

describe('nothing else changes a memory the owner settled', () => {
  it('refuses a new text, a new category, an end, a retirement and a purge, and allows subjects', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme', { owner_words: 'Dana runs Acme' })).data;
    for (const [tool, args] of [
      ['update-memory', { id, content: '@a Lee runs Acme', evidence: EV }],
      ['update-memory', { id, category: 'rule' }],
      ['expire-memory', { id, reason: 'evidence-changed' }],
      ['expire-memory', { id, reason: 'contradicted', keep_readable: true }],
      ['expire-memory', { id, reason: 'tidy', purge: true, confirm: true }],
    ] as const) {
      for (const as of [SWEEP, CHAT]) {
        const res = await t.call(tool, args, as);
        expect(res.error).toMatchObject({ code: 'CONFLICT', details: { owner_settled: true } });
      }
    }
    expect(t.row(id)).toMatchObject({ content: '@a Dana runs Acme', category: null, expired_at: null, invalid_at: null });
    expect((await t.call('update-memory', { id, subjects: ['Dana Whitfield'] }, SWEEP)).ok).toBe(true);
    expect(ownerWordOf(t.row(id))).toMatchObject({ act: 'stated' });
  });

  it('a retired one is brought back only by them', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme')).data;
    await t.call('expire-memory', { id, reason: 'never true', owner_words: 'never true' });
    expect((await t.call('expire-memory', { id, reason: 'undo', reactivate: true }, SWEEP)).error.details.owner_settled).toBe(true);
    expect((await t.call('expire-memory', { id, reason: 'undo', reactivate: true, owner_words: 'it is true after all' })).ok).toBe(true);
  });

  it('a statement they ruled out is not saved again, unless they say it', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme 2')).data;
    await t.call('expire-memory', { id, reason: 'never true', owner_words: 'never true' });
    t.note('wiki', '2026-06-01');
    for (const [content, extra] of [
      ['@a Dana runs Acme 2', {}], ['@a  dana runs acme 2.', {}], ['@a Dana runs the Acme 2', { scope: 'node', node_id: 'wiki' }],
    ] as const) {
      const again = await t.save(content, { source: 'curator', ...extra }, SWEEP);
      expect(again.error).toMatchObject({ code: 'DUPLICATE_MEMORY', details: { ruled_out: true, existing_id: id } });
    }
    // Nor by rewording another memory into it.
    const other = (await t.save('@h Lee runs Northwind')).data.id;
    expect((await t.call('update-memory', { id: other, content: '@a Dana runs Acme 2', evidence: EV })).error.details.ruled_out).toBe(true);
    expect((await t.save('@a Dana runs Acme 2', { owner_words: 'Dana runs Acme 2' })).ok).toBe(true);
    // Their later word stands: a repeat of it is an ordinary one.
    const repeat = await t.save('@a Dana runs Acme 2');
    expect(repeat.error.code).toBe('DUPLICATE_MEMORY');
    expect(repeat.error.details.ruled_out).toBeUndefined();
  });

  it('nor when they rule it out while it is being saved or written into another memory (Codex, #920)', async () => {
    let during = async (): Promise<void> => {};
    const t = setup({ embedding: async (text) => { if (text === '@a Dana runs Acme 2') await during(); } });
    const { id } = (await t.save('@a Dana runs Acme 2')).data;
    const other = (await t.save('@h Lee runs Northwind')).data.id;
    const ruleOut = async (): Promise<void> => {
      during = async () => {};
      await t.call('expire-memory', { id, reason: 'never true', owner_words: 'never true' });
    };
    during = ruleOut;
    expect((await t.save('@a Dana runs Acme 2', { source: 'curator' }, SWEEP)).error.details).toMatchObject({ ruled_out: true, existing_id: id });

    await t.call('expire-memory', { id, reason: 'it is', reactivate: true, owner_words: 'it is true after all' });
    during = ruleOut;
    expect((await t.call('update-memory', { id: other, content: '@a Dana runs Acme 2', evidence: EV })).error.details).toMatchObject({ ruled_out: true, existing_id: id });
    expect(t.row(other).expired_at).toBeNull();
  });

  it('nor does another copy of it come back, unless they bring it back (Codex, #920)', async () => {
    const t = setup();
    const copy = (await t.save('@a Dana runs Acme', { source: 'curator' }, SWEEP)).data.id;
    const ended = (await t.save('@a Dana runs Acme', { source: 'claude' })).data.id;
    const { id } = (await t.save('@a Dana runs Acme')).data;
    await t.call('expire-memory', { id: copy, reason: 'unsupported' }, SWEEP);
    await t.call('expire-memory', { id: ended, reason: 'over', keep_readable: true }, SWEEP);
    await t.call('expire-memory', { id, reason: 'wrong', owner_words: 'that was never true' });
    for (const other of [copy, ended]) {
      expect((await t.call('expire-memory', { id: other, reason: 'undo', reactivate: true }, SWEEP)).error).toMatchObject({ code: 'CONFLICT', details: { owner_settled: true } });
    }
    expect(t.row(copy).expired_at).not.toBeNull();
    expect(t.row(ended).invalid_at).not.toBeNull();
    expect((await t.call('expire-memory', { id: copy, reason: 'it is', reactivate: true, owner_words: 'it is true after all' })).ok).toBe(true);
    // Their latest word on it lets the other through.
    expect((await t.call('expire-memory', { id: ended, reason: 'undo', reactivate: true }, SWEEP)).ok).toBe(true);
  });

  it('what they said is over is a question when a newer note says it, by whatever way it comes (Codex, #920)', async () => {
    const t = setup();
    t.note('Later', '2099-01-05'); t.note('Before', '2020-01-05');
    const over = (await t.save('@a Dana runs Acme')).data.id;
    await t.call('expire-memory', { id: over, reason: 'over', keep_readable: true, owner_words: 'that is over' });
    const other = (await t.save('@h Lee runs Northwind', fromNote('Before'), SWEEP)).data.id;
    const says = (note: string) => t.call('update-memory', { id: other, content: '@a Dana runs Acme', evidence: fromNote(note).evidence }, SWEEP);
    expect((await says('Before')).error.details.over).toBe(true);
    expect(openQuestionOf(t.row(over))).toBeNull();
    const now = await says('Later');
    expect(now.ok).toBe(true);
    expect(openQuestionOf(t.row(over))).toMatchObject({ memory_id: now.data.id, says: '@a Dana runs Acme', node_id: 'Later' });
    // The same when a retired one comes back.
    t.db.prepare('UPDATE memories SET open_question_json = NULL').run();
    await t.call('expire-memory', { id: now.data.id, reason: 'unsupported' }, SWEEP);
    expect((await t.call('expire-memory', { id: now.data.id, reason: 'undo', reactivate: true }, SWEEP)).ok).toBe(true);
    expect(openQuestionOf(t.row(over))).toMatchObject({ memory_id: now.data.id, node_id: 'Later' });
  });

  it('the opposite, a changed value and another order are other statements, however alike their vectors', async () => {
    const t = setup();
    for (const [wrong, right] of [
      ['@a Dana is the CFO of Acme', '@b Dana is not the CFO of Acme'],
      ['@d The standup is on Tuesday at 10am', '@e The standup is on Thursday at 10am'],
      ['@h Sam prefers email over calls', '@h Sam prefers calls over email'],
    ] as const) {
      const { id } = (await t.save(wrong)).data;
      await t.call('expire-memory', { id, reason: 'wrong', owner_words: 'that is wrong' });
      expect((await t.save(right, { source: 'curator' }, SWEEP)).ok).toBe(true);
    }
    expect(statementOf('It costs $500, not 5%.')).not.toBe(statementOf('It costs €500, not 5%.'));
    expect(statementOf('Margin was -5%')).not.toBe(statementOf('Margin was 5%'));
  });

  it('the same words about another company are another statement', async () => {
    const t = setup();
    for (const name of ['Acme', 'Northwind']) {
      t.db.prepare("INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, '', 'h', 0, 0)").run(name, `${name}.md`, name);
      t.db.prepare("INSERT INTO node_types (node_id, schema_type) VALUES (?, 'company')").run(name);
    }
    const { id } = (await t.save('@a has 500 staff', { subjects: ['Acme'] })).data;
    await t.call('expire-memory', { id, reason: 'wrong', owner_words: 'no they do not' });
    expect((await t.save('@a has 500 staff', { subjects: ['Acme'] })).error.details.ruled_out).toBe(true);
    expect((await t.save('@a has 500 staff', { subjects: ['Northwind'] })).ok).toBe(true);
  });

  it('one they retired after its note was deleted stays out, and an upgrade does not bring one back', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme')).data;
    t.db.prepare("UPDATE memories SET expired_at = '2026-05-01T00:00:00.000Z', expire_reason = 'source-deleted' WHERE id = ?").run(id);
    await t.call('expire-memory', { id, reason: 'x', owner_words: 'that was never true' });
    expect((await t.save('@a Dana runs Acme', { source: 'curator' }, SWEEP)).error.details.ruled_out).toBe(true);
    expect((await t.call('expire-memory', { id, reason: 'undo', reactivate: true }, SWEEP)).error.details.owner_settled).toBe(true);

    const wrong = (await t.save('@h Lee runs Northwind')).data.id;
    await t.call('expire-memory', { id: wrong, reason: 'contradicted', owner_words: 'never right' });
    expect(tidyMemories(t.db, { dryRun: false, groups: ['ended'] }).memories).toBe(0);
    expect(t.row(wrong).expired_at).not.toBeNull();
  });

  it('tidying a retired memory says nothing about whether it was right', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme')).data;
    const next = (await t.save('@h Lee runs Acme')).data.id;
    t.db.prepare("UPDATE memories SET expired_at = '2026-05-01T00:00:00.000Z', expire_reason = 'evidence-changed', superseded_by = ? WHERE id = ?").run(next, id);
    const tidied = await t.service.update({ id, category: 'fact', owner: { via: 'memory note' } });
    expect(tidied.result).toMatchObject({ ok: true, data: { category: 'fact' } });
    expect(t.row(id).owner_word_json).toBeNull();
    expect((await t.call('update-memory', { id, owner_words: 'yes' })).error.message).toContain(`replaced by memory ${next}`);
  });

  it.each(['noop', 'update', 'contradict'] as const)('and whatever the merge check makes of it: %s (Codex, #920)', async (operation) => {
    let verdict: ConsolidationVerdict = { operation: 'add', reason: 'new' };
    const t = setup({ verdict: () => verdict });
    t.note('Later', '2099-01-05'); t.note('Before', '2020-01-05');
    const over = (await t.save('@a Dana runs Acme')).data.id;
    await t.call('expire-memory', { id: over, reason: 'over', keep_readable: true, owner_words: 'that is over' });
    const other = (await t.save('@d Dana leads Acme', fromNote('Before'), SWEEP)).data.id;
    verdict = { operation, target_id: other, reason: 'x' };
    const saved = (await t.save('@a Dana runs Acme', fromNote('Later'), SWEEP)).data;
    expect(saved.operation).toBe(operation);
    expect(openQuestionOf(t.row(over))).toMatchObject({ memory_id: saved.id, says: '@a Dana runs Acme', node_id: 'Later' });
  });

  it('a question about what they said is over stays when the memory that raised it gains a detail', async () => {
    let verdict: ConsolidationVerdict = { operation: 'add', reason: 'new' };
    const t = setup({ verdict: () => verdict });
    t.note('Later', '2099-01-05'); t.note('Last', '2099-01-09');
    const over = (await t.save('@a Dana runs Acme')).data.id;
    await t.call('expire-memory', { id: over, reason: 'over', keep_readable: true, owner_words: 'that is over' });
    const newer = (await t.save('@a Dana runs Acme', fromNote('Later'), SWEEP)).data.id;
    verdict = { operation: 'update', target_id: newer, reason: 'more' };
    const more = (await t.save('@d Dana runs Acme with Lee', fromNote('Last'), SWEEP)).data;
    expect(more).toMatchObject({ operation: 'update', superseded: [{ id: newer }] });
    expect(openQuestionOf(t.row(over))).toMatchObject({ memory_id: more.id, says: '@a Dana runs Acme' });
  });

  it('one they said is over is not current again from an older source; a newer one is asked about', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme', { source: 'curator' }, SWEEP)).data;
    await t.call('expire-memory', { id, reason: 'left', keep_readable: true, owner_words: 'she left' });
    t.note('kickoff', '2020-01-05'); t.note('standup', '2099-01-05');
    expect((await t.save('@a Dana runs Acme', fromNote('kickoff'), SWEEP)).error).toMatchObject({ code: 'DUPLICATE_MEMORY', details: { over: true, existing_id: id } });
    const newer = (await t.save('@a Dana runs Acme', fromNote('standup'), SWEEP)).data;
    expect(newer).toMatchObject({ operation: 'add', owner_kept: [id] });
    expect(JSON.parse(t.row(id).open_question_json!)).toMatchObject({ memory_id: newer.id, node_id: 'standup' });
    // A note with no day is as old as the vault has it, when it is read again too (Codex, #920).
    t.db.prepare('UPDATE memories SET open_question_json = NULL WHERE id = ?').run(id);
    await t.call('expire-memory', { id: newer.id, reason: 'deleted', purge: true, confirm: true }, SWEEP);
    t.note('jottings', null, Date.parse('2020-01-05T09:00:00Z'));
    expect((await t.save('@a Dana runs Acme', fromNote('jottings'), SWEEP)).error).toMatchObject({ code: 'DUPLICATE_MEMORY', details: { over: true } });
    t.note('afterwards', null, Date.now() + 60_000);
    expect((await t.save('@a Dana runs Acme', fromNote('afterwards'), SWEEP)).data).toMatchObject({ operation: 'add', owner_kept: [id] });
    // Ending it again is no new disagreement.
    expect((await t.call('expire-memory', { id, reason: 'contradicted', keep_readable: true }, SWEEP)).data.already_ended).toBe(true);
  });

  it('a copy nobody ruled on does not let it back in, nor does one of theirs about another company', async () => {
    const t = setup();
    for (const name of ['Acme', 'Northwind']) {
      t.db.prepare("INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, '', 'h', 0, 0)").run(name, `${name}.md`, name);
      t.db.prepare("INSERT INTO node_types (node_id, schema_type) VALUES (?, 'company')").run(name);
    }
    const { id } = (await t.save('@a has 500 staff', { subjects: ['Acme'] })).data;
    expect((await t.save('@a has 500 staff', { source: 'curator', subjects: ['Acme'] }, SWEEP)).ok).toBe(true);
    await t.call('expire-memory', { id, reason: 'wrong', owner_words: 'no they do not' });
    expect((await t.save('@a has 500 staff', { source: 'claude', subjects: ['Acme'] })).error.details.ruled_out).toBe(true);
    expect((await t.save('@a has 500 staff', { source: 'owner', subjects: ['Northwind'], owner_words: 'Northwind has 500 staff' }, {})).ok).toBe(true);
    expect((await t.save('@a has 500 staff', { source: 'claude', subjects: ['Acme'] })).error.details.ruled_out).toBe(true);
  });

  it('a chat read again counts from when it was held, and the chat they said it in is no news', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme', { source: 'curator' }, SWEEP)).data;
    await t.call('expire-memory', { id, reason: 'left', keep_readable: true, owner_words: 'she left', owner_words_ref: 'now#6' }, CHAT_MODEL);
    upgradeConversationsStore(t.db);
    const held = t.db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, 'c', '2020-01-05T00:00:00.000Z', ?)");
    held.run('old', '2020-01-05T00:00:00.000Z'); held.run('now', '2099-01-05T00:00:00.000Z'); held.run('next', '2099-01-05T00:00:00.000Z');
    const read = (ref: string) => t.save('@a Dana runs Acme', { source: 'curator', evidence: { kind: 'conversation', ref } }, SWEEP);
    expect((await read('old')).error.details.over).toBe(true);
    expect((await read('now')).error.details.over).toBe(true);
    await new Promise((r) => setTimeout(r, 2));
    expect((await read('next')).data).toMatchObject({ operation: 'add', owner_kept: [id] });
  });

  it('the text they corrected is ruled out too; one another source replaced is not', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme')).data;
    await t.call('update-memory', { id, content: '@h Lee runs Acme', evidence: EV, owner_words: 'Lee does' });
    expect((await t.save('@a Dana runs Acme', { source: 'curator' }, SWEEP)).error.details.ruled_out).toBe(true);
    const other = (await t.save('@f The kickoff is Monday')).data.id;
    await t.call('update-memory', { id: other, content: '@g The kickoff is Tuesday', evidence: EV });
    expect((await t.save('@f The kickoff is Monday')).ok).toBe(true);
  });
});

describe('a source that disagrees', () => {
  const contradicts = { operation: 'contradict', target_id: 1, reason: 'changed' } as ConsolidationVerdict;
  /** A note's memory the owner confirmed in a chat. */
  const settled = async (t: ReturnType<typeof setup>): Promise<{ id: number }> => {
    const { id } = (await t.save('@a Dana runs Acme', { source: 'curator' }, SWEEP)).data;
    return (await t.call('update-memory', { id, owner_words: 'yes, Dana' })).data;
  };

  it('newer than their word: both are kept, and the memory is marked for them to be asked, once', async () => {
    const t = setup({ verdict: () => contradicts });
    const { id } = await settled(t);
    t.note('standup', '2099-01-05');
    const next = await t.save('@d Lee runs Acme', fromNote('standup'), SWEEP);
    expect(next.data).toMatchObject({ operation: 'add', superseded: [], owner_kept: [id] });
    const row = t.row(id);
    expect(row).toMatchObject({ expired_at: null, invalid_at: null, superseded_by: null });
    const listed = (await t.call('list-memories', { owner_word: 'open', limit: 50, offset: 0 })).data.memories;
    expect(listed).toMatchObject([{ id, open_question: { says: '@d Lee runs Acme', memory_id: next.data.id, node_id: 'standup' } }]);
    // A second one leaves the first question standing.
    await t.save('@e Sam runs Acme', fromNote('standup'), SWEEP);
    expect(JSON.parse(t.row(id).open_question_json!).says).toBe('@d Lee runs Acme');
    // Their answer closes it.
    await t.call('update-memory', { id, owner_words: 'still Dana' });
    expect(t.row(id).open_question_json).toBeNull();
    expect((await t.call('list-memories', { owner_word: 'settled', limit: 50, offset: 0 })).data.memories.map((m: { id: number }) => m.id)).toEqual([id]);
  });

  it('older than their word: they have already answered it, so nothing is saved', async () => {
    const t = setup({ verdict: () => contradicts });
    const { id } = await settled(t);
    t.note('kickoff', '2020-01-05');
    const old = await t.save('@d Lee runs Acme', fromNote('kickoff'), SWEEP);
    expect(old.data).toMatchObject({ id, operation: 'noop' });
    expect(t.row(id).open_question_json).toBeNull();
    expect(t.db.prepare('SELECT COUNT(*) c FROM memories').get()).toEqual({ c: 1 });
  });

  it('raises no question on what they said is over, when they have since confirmed the opposite (#937)', async () => {
    let target = 0;
    const t = setup({ verdict: () => (target === 0 ? { operation: 'add', reason: 'new' } : { operation: 'contradict', target_id: target, reason: 'changed' }) as ConsolidationVerdict });
    const over = (await t.save('@a Dana runs Acme', { source: 'curator' }, SWEEP)).data.id;
    await t.call('expire-memory', { id: over, reason: 'over', keep_readable: true, owner_words: 'Dana left Acme' });
    const now = (await t.save('@d Lee runs Acme', { source: 'curator' }, SWEEP)).data.id;
    await t.call('update-memory', { id: now, owner_words: 'yes, Lee' });
    const said = (id: number, at: string) => t.db.prepare("UPDATE memories SET owner_word_json = json_set(owner_word_json, '$.at', ?) WHERE id = ?").run(at, id);
    said(over, '2026-03-01T12:00:00.000Z'); said(now, '2026-06-01T12:00:00.000Z');
    target = now;
    // Newer than the first, older than the second: they have answered it.
    t.note('between', '2026-04-10');
    expect((await t.save('@a Dana runs Acme', fromNote('between'), SWEEP)).data).toMatchObject({ id: now, operation: 'noop' });
    expect([over, now].map((id) => openQuestionOf(t.row(id)))).toEqual([null, null]);
    // Newer than both: they are asked.
    t.note('after', '2026-07-10');
    expect((await t.save('@a Dana runs Acme', fromNote('after'), SWEEP)).data.operation).toBe('add');
    expect(openQuestionOf(t.row(over)) ?? openQuestionOf(t.row(now))).toMatchObject({ says: '@a Dana runs Acme', node_id: 'after' });
  });

  it('a note of the same day counts as newer only when it was made after they spoke', async () => {
    const t = setup({ verdict: () => contradicts });
    const { id } = await settled(t);
    t.db.prepare('UPDATE memories SET owner_word_json = ? WHERE id = ?').run(JSON.stringify({ at: '2026-06-10T12:00:00.000Z', act: 'stated', via: 'x' }), id);
    t.note('morning', '2026-06-10', Date.parse('2026-06-10T09:00:00Z'));
    expect((await t.save('@d Lee runs Acme', fromNote('morning'), SWEEP)).data.operation).toBe('noop');
    t.note('evening', '2026-06-10', Date.parse('2026-06-10T15:00:00Z'));
    expect((await t.save('@e Lee runs Acme', fromNote('evening'), SWEEP)).data.owner_kept).toEqual([id]);
    expect(t.row(id).open_question_json).not.toBeNull();
  });

  it('one that adds detail leaves theirs as they said it', async () => {
    const t = setup({ verdict: () => ({ operation: 'update', target_id: 1, reason: 'more' }) as ConsolidationVerdict });
    const { id } = await settled(t);
    const more = (await t.save('@d Dana runs Acme from Lisbon', { source: 'curator' }, SWEEP)).data;
    expect(more).toMatchObject({ operation: 'add', owner_kept: [id] });
    expect(t.row(id)).toMatchObject({ content: '@a Dana runs Acme', expired_at: null, open_question_json: null });
  });

  it('and so does one of theirs that takes the place of what a chat had saved: the old text stays out (Codex, #920)', async () => {
    const t = setup({ verdict: () => ({ operation: 'update', target_id: 1, reason: 'more' }) as ConsolidationVerdict });
    const { id } = (await t.save('@a Dana runs Acme as its CFO')).data;
    const next = (await t.save('@d Dana runs Acme as its COO', { owner_words: 'Dana is the COO at Acme' })).data;
    expect(next).toMatchObject({ operation: 'update', superseded: [{ id }], owner_word: { act: 'corrected' } });
    expect((await t.call('expire-memory', { id, reactivate: true, reason: 'undo' }, SWEEP)).error).toMatchObject({ code: 'CONFLICT', details: { owner_settled: true } });
    t.note('kickoff', '2020-01-05');
    expect((await t.save('@a Dana runs Acme as its CFO', fromNote('kickoff'), SWEEP)).error).toMatchObject({ code: 'DUPLICATE_MEMORY', details: { ruled_out: true } });
  });

  it.each([
    ['@d Dana prefers email', '@a Dana prefers phone'],
    ['@d Lee reports to Dana', '@a Dana reports to Lee'],
    ['@d Dana does not run the pilot', '@a Dana runs the pilot'],
  ])('and so when no name or figure tells the two apart: %s (Codex, #922)', async (theirs, old) => {
    const t = setup({ verdict: () => ({ operation: 'update', target_id: 1, reason: 'more' }) as ConsolidationVerdict });
    const { id } = (await t.save(old)).data;
    expect((await t.save(theirs, { owner_words: theirs.slice(3) })).data).toMatchObject({ operation: 'update', owner_word: { act: 'corrected' } });
    t.note('standup', '2099-01-05');
    expect((await t.save(old, fromNote('standup'), SWEEP)).error).toMatchObject({ code: 'DUPLICATE_MEMORY', details: { ruled_out: true, existing_id: id } });
  });

  it('but not when their words only add to it: that text was right', async () => {
    const t = setup({ verdict: () => ({ operation: 'update', target_id: 1, reason: 'more' }) as ConsolidationVerdict });
    const { id } = (await t.save('@a Dana runs the pilot')).data;
    const next = (await t.save('@d Dana runs the pilot and owns its budget', { owner_words: 'Dana runs the pilot and owns its budget' })).data;
    expect(next).toMatchObject({ operation: 'update', superseded: [{ id }], owner_word: { act: 'stated' } });
    expect(ownerWordOf(t.row(id))).toBeNull();
    // Once that is over, a newer note may still say the part that holds.
    await t.call('expire-memory', { id: next.id, reason: 'over', keep_readable: true, owner_words: 'not the budget any more' });
    t.note('standup', '2099-01-05');
    expect((await t.save('@a Dana runs the pilot', fromNote('standup'), SWEEP)).ok).toBe(true);
  });

  it('a nightly end by a newer memory is refused and asked about', async () => {
    const t = setup();
    const { id } = (await t.save('@a Dana runs Acme', { owner_words: 'Dana runs Acme' })).data;
    t.note('standup', '2099-01-05');
    const next = (await t.save('@h Lee runs Acme', fromNote('standup'), SWEEP)).data.id;
    const res = await t.call('expire-memory', { id, reason: 'contradicted', superseded_by: next, keep_readable: true }, SWEEP);
    expect(res.error).toMatchObject({ code: 'CONFLICT', details: { owner_settled: true, open_question: true } });
    expect(JSON.parse(t.row(id).open_question_json!)).toMatchObject({ says: '@h Lee runs Acme', memory_id: next });
  });

  it('the owner\'s own new words still end what a chat had saved without them', async () => {
    const t = setup({ verdict: () => contradicts });
    const { id } = (await t.save('@a Dana runs Acme')).data;
    const next = (await t.save('@d Lee runs Acme', { owner_words: 'Lee runs Acme now' })).data;
    expect(next).toMatchObject({ operation: 'contradict', superseded: [{ id }], owner_word: { act: 'stated' } });
    expect(t.row(id).invalid_at).not.toBeNull();
    // Which is their word on that one as well: it is not current again without them, nor from an older note (Codex, #920).
    expect(ownerWordOf(t.row(id))).toMatchObject({ act: 'ended', words: 'Lee runs Acme now' });
    expect((await t.call('expire-memory', { id, reactivate: true, reason: 'undo' }, SWEEP)).error).toMatchObject({ code: 'CONFLICT', details: { owner_settled: true } });
    t.note('kickoff', '2020-01-05');
    expect((await t.save('@a Dana runs Acme', fromNote('kickoff'), SWEEP)).error).toMatchObject({ code: 'DUPLICATE_MEMORY', details: { over: true, existing_id: id } });
  });

  it('and what they had said themselves: their later word ends it, and nothing is asked', async () => {
    const t = setup({ verdict: () => contradicts });
    const { id } = (await t.save('@a Lives in Lisbon', { owner_words: 'I live in Lisbon' })).data;
    const next = (await t.save('@d Lives in Porto', { owner_words: 'I moved to Porto' })).data;
    expect(next).toMatchObject({ operation: 'contradict', superseded: [{ id }] });
    expect(t.row(id)).toMatchObject({ superseded_by: next.id, open_question_json: null });
    expect(ownerWordOf(t.row(id))).toMatchObject({ act: 'ended', words: 'I moved to Porto' });
  });

  it('saying again what is already their word answers the question about it', async () => {
    let verdict: ConsolidationVerdict = contradicts;
    const t = setup({ verdict: () => verdict });
    const { id } = (await t.save('@a Lives in Lisbon', { owner_words: 'I live in Lisbon' })).data;
    t.note('standup', '2099-01-05');
    await t.save('@d Lives in Porto', { source: 'chat', evidence: { kind: 'note', node_id: 'standup', hash: 'h' } }, SWEEP);
    expect(t.row(id).open_question_json).not.toBeNull();
    verdict = { operation: 'noop', target_id: id, reason: 'same' } as ConsolidationVerdict;
    const again = (await t.save('@f Still lives in Lisbon', { owner_words: 'I still live in Lisbon' })).data;
    expect(again).toMatchObject({ id, operation: 'noop', owner_word: { act: 'confirmed', words: 'I still live in Lisbon' } });
    expect(t.row(id).open_question_json).toBeNull();
  });

  it('a correction keeps their earlier word and the question it answers in the history', async () => {
    const t = setup({ verdict: () => contradicts });
    const { id } = await settled(t);
    t.note('standup', '2099-01-05');
    await t.save('@d Lee runs Acme', fromNote('standup'), SWEEP);
    await t.call('update-memory', { id, content: '@h Sam runs Acme', evidence: EV, owner_words: 'it is Sam now' });
    const history = (await t.call('get-memory', { id, include_history: true })).data.history as Array<{ change: string; previous: Record<string, unknown> }>;
    expect(history.at(-1)).toMatchObject({ change: 'owner', previous: { owner_word: { words: 'yes, Dana' }, open_question: { says: '@d Lee runs Acme' } } });
  });

  it('a repeat in their words takes the subjects and category they gave', async () => {
    const t = setup();
    const { id } = (await t.save('@a The deck is confidential')).data;
    const same = (await t.save('@a the deck is confidential', { owner_words: 'the deck is confidential', category: 'rule', subjects: ['Northwind'] })).data;
    expect(same).toMatchObject({ id, category: 'rule', subjects: [{ name: 'Northwind' }] });
  });

  it('a memory about another company is no disagreement', async () => {
    const t = setup();
    for (const name of ['Acme', 'Northwind']) {
      t.db.prepare("INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, '', 'h', 0, 0)").run(name, `${name}.md`, name);
      t.db.prepare("INSERT INTO node_types (node_id, schema_type) VALUES (?, 'company')").run(name);
    }
    const { id } = (await t.save('@a The CRM is Zed', { owner_words: 'the CRM is Zed', subjects: ['Acme'] })).data;
    t.note('standup', '2099-01-05');
    const next = (await t.save('@h The CRM is Yon', { ...fromNote('standup'), subjects: ['Northwind'] }, SWEEP)).data.id;
    const res = await t.call('expire-memory', { id, reason: 'contradicted', superseded_by: next, keep_readable: true, unless_subjects_apart: true }, SWEEP);
    expect(res.error.details).toEqual({ subjects_apart: true });
    expect(t.row(id).open_question_json).toBeNull();
  });
});

describe('what they had ruled on before (earlier-owner-words.ts)', () => {
  function vault() {
    const t = setup();
    const add = (id: number, over: Record<string, unknown> = {}) => {
      const row = {
        id, source: 'curator', scope: 'vault', content: `m${id}`, created_at: '2026-05-01T00:00:00.000Z', updated_at: '2026-05-01T00:00:00.000Z',
        expired_at: null, invalid_at: null, expire_reason: null, superseded_by: null, evidence_kind: 'note', evidence_ref: null, changed_by: null, ...over,
      } as Record<string, unknown>;
      t.db.prepare(`INSERT INTO memories (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
    };
    const receipt = (key: string, outcome: string, source: number | null, result: number | null, at: string) =>
      t.db.prepare('INSERT INTO memory_note_receipts (block_key, edit_hash, outcome, source_memory_id, result_memory_id, applied_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(key, 'h', outcome, source, result, at);
    const acts = () => Object.fromEntries((t.db.prepare('SELECT id, owner_word_json j FROM memories WHERE owner_word_json IS NOT NULL ORDER BY id').all() as Array<{ id: number; j: string }>)
      .map((row) => [row.id, JSON.parse(row.j).act]));
    return { ...t, add, receipt, acts };
  }
  const LABEL = 'client 3f8a5c2e "Chat App"';
  const RETIRED = '2026-05-02T00:00:00.000Z';

  it('marks what they typed, corrected, brought back and called wrong, and nothing a sweep did', () => {
    const t = vault();
    t.add(1);
    t.add(2, { source: 'owner' });
    t.add(3, { source: 'web-app' });
    // Corrected in a chat, whichever way it names the conversation, and a conversation sweep's own merge.
    t.add(5, { evidence_kind: 'conversation', evidence_ref: 'chat with the user', changed_by: LABEL });
    t.add(4, { expired_at: RETIRED, expire_reason: 'superseded-by-update', superseded_by: 5 });
    t.add(7, { evidence_kind: 'conversation', evidence_ref: '11111111-2222-3333-4444-555555555555', changed_by: LABEL });
    t.add(6, { expired_at: RETIRED, expire_reason: 'superseded-by-update', superseded_by: 7 });
    // Called wrong in a chat, and retired by the checks.
    t.add(8, { expired_at: RETIRED, expire_reason: 'incorrect: never happened', changed_by: LABEL });
    for (const [id, reason] of [[9, 'contradicted'], [10, 'duplicate-of:1'], [11, 'evidence-changed'], [12, 'source-deleted']] as const) {
      t.add(id, { expired_at: RETIRED, expire_reason: reason, changed_by: LABEL });
    }
    t.add(20, { expired_at: RETIRED, expire_reason: 'duplicate of 812, says the user', changed_by: LABEL });
    // Corrected twice: both texts they replaced are out, though the first correction is no longer current.
    t.add(23, { evidence_kind: 'conversation', evidence_ref: '11111111-2222-3333-4444-555555555555#4' });
    t.add(22, { expired_at: RETIRED, expire_reason: 'superseded-by-update', superseded_by: 23 });
    t.add(21, { expired_at: RETIRED, expire_reason: 'superseded-by-update', superseded_by: 22 });
    t.receipt('e', 'updated', 21, 22, RETIRED);
    // A chat's rewording of what they typed is not what they typed.
    t.add(25, { source: 'owner' });
    t.add(24, { source: 'owner', expired_at: RETIRED, expire_reason: 'superseded-by-update', superseded_by: 25 });
    // Brought back by a person, and by the undo of a run.
    t.add(13); t.add(14);
    const history = t.db.prepare("INSERT INTO memory_history (memory_id, changed_at, change, reason, previous_json) VALUES (?, ?, 'reactivated', ?, '{}')");
    history.run(13, RETIRED, 'still true'); history.run(14, RETIRED, 'extraction-run-undone');
    // Edited in the memory note.
    t.add(16); t.add(15, { expired_at: RETIRED, expire_reason: 'superseded-by-update', superseded_by: 16 });
    t.add(17, { expired_at: RETIRED, expire_reason: 'owner-edited-memory-note' });
    t.add(18); t.add(19);
    t.receipt('a', 'updated', 15, 16, RETIRED); t.receipt('b', 'expired', 17, null, RETIRED);
    t.receipt('c', 'updated', 18, 18, RETIRED); t.receipt('d', 'conflict', 19, null, RETIRED);

    const before = t.db.prepare('SELECT id, updated_at FROM memories ORDER BY id').all();
    const result = markEarlierOwnerWords(t.db);
    expect(t.acts()).toEqual({
      2: 'stated', 3: 'stated', 4: 'corrected', 5: 'corrected', 8: 'retired', 13: 'brought_back',
      15: 'corrected', 16: 'corrected', 17: 'retired', 18: 'confirmed', 21: 'corrected', 22: 'corrected', 23: 'corrected',
    });
    expect(result.marked).toBe(13);
    expect(t.db.prepare('SELECT id, updated_at FROM memories ORDER BY id').all()).toEqual(before);
    expect(markEarlierOwnerWords(t.db).marked).toBe(0);
  });

  it('runs once, and comes back out without touching a word given since', async () => {
    const t = vault();
    t.add(1, { source: 'owner' }); t.add(2, { source: 'owner' });
    expect(markEarlierOwnerWordsOnce(t.db)?.marked).toBe(2);
    t.add(3, { source: 'owner' });
    expect(markEarlierOwnerWordsOnce(t.db)).toBeNull();
    await t.call('update-memory', { id: 2, owner_words: 'yes' });
    expect(clearEarlierOwnerWords(t.db)).toBe(1);
    expect(t.acts()).toEqual({ 2: 'confirmed' });
  });
});
