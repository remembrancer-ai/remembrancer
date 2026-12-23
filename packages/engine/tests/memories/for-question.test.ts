import { afterEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { memoryHistory, MemoryService } from '../../src/memories/service.js';
import { ALWAYS_SHOWN_CHARS, contextForQuestion, LineVectors, MAX_ALWAYS_SHOWN, type QuestionContext } from '../../src/memories/for-question.js';
import { registerMemoriesTools } from '../../src/mcp/tools/memories.js';
import { getVaultSettings } from '../../src/settings/vault.js';
import { setStoredSettings } from '../../src/settings/store.js';
import type { Embedder } from '../../src/search/embedder.js';

// What a chat is shown for a question: the memories and rules that matter to it, beside the closest
// dated lines of the user's own notes.

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; vi.restoreAllMocks(); });

/** Texts about one thing point one way: each word of these has its own axis. */
const AXES = ['budget', 'pilot', 'music', 'renewal', 'hiring', 'travel'];
const vectorOf = (text: string): Float32Array => {
  const v = new Float32Array(256);
  AXES.forEach((word, i) => { if (text.toLowerCase().includes(word)) v[i] = 1; });
  // Anything else points its own way.
  if (v.every((x) => x === 0)) v[50 + [...text].reduce((sum, c, i) => (sum + c.charCodeAt(0) * (i + 1)) % 200, 0)] = 1;
  return v;
};
const embedder = (): Embedder => ({ isReady: () => true, embedQuery: async (t) => vectorOf(t), embedDocument: async (t) => [vectorOf(t)] });

function setup(opts: { embedder?: Embedder | null } = {}) {
  const database = db = createTestDb();
  const own = opts.embedder === undefined ? embedder() : opts.embedder;
  const service = new MemoryService(database, own === null ? {} : { embedder: own });
  const server = new McpServer({ name: 'test', version: '0' });
  registerMemoriesTools(server, service, {});
  const call = async (name: string, args: Record<string, unknown>) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tool = (server as any)._registeredTools[name];
    return JSON.parse((await tool.handler(args, {})).content[0].text);
  };
  const save = async (content: string, extra: Record<string, unknown> = {}): Promise<number> => {
    const made = await call('create-memory', { source: 'chat', scope: 'vault', content, evidence: { kind: 'conversation', ref: 'c#0' }, ...extra });
    if (!made.ok) throw new Error(JSON.stringify(made));
    return made.data.id;
  };
  const note = (title: string, body = '', type?: string) => {
    database.prepare(`INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, 0)`)
      .run(title, `Notes/${title}.md`, title, body, `h${body}`);
    if (type) database.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run(title, type);
  };
  const ask = async (question: string, extra: Record<string, unknown> = {}): Promise<QuestionContext> => {
    const got = await call('list-memories', { question, ...extra });
    if (!got.ok) throw new Error(JSON.stringify(got));
    return got.data;
  };
  const ids = (list: Array<{ id: number }>) => list.map((m) => m.id);
  return { db: database, service, call, save, note, ask, ids };
}

describe('list-memories question', () => {
  it('gives the memories a question is about and none to one about nothing kept', async () => {
    const t = setup();
    const budget = await t.save('The budget is settled at 40 units');
    const pilot = await t.save('The pilot starts in the spring');
    expect(t.ids((await t.ask('What is the budget?')).memories)).toEqual([budget]);
    expect(t.ids((await t.ask('How is the pilot going?')).memories)).toEqual([pilot]);
    expect((await t.ask('What is the capital of France?')).memories).toEqual([]);
    expect(await t.call('list-memories', { question: 'a', query: 'b' })).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } });
  });

  it('puts what is about someone the question names first, whatever words it uses', async () => {
    const t = setup();
    t.note('Dana Whitfield', '', getVaultSettings(t.db).personType!);
    const about = await t.save('Prefers short mails and no calls', { subjects: ['Dana Whitfield'] });
    await t.save('The budget is settled at 40 units');
    expect(t.ids((await t.ask('Write to Dana Whitfield')).memories)).toEqual([about]);
  });

  it('finds one that has no vector yet, by who it is about or by its words, behind those read by meaning', async () => {
    const t = setup();
    t.note('Dana Whitfield', '', getVaultSettings(t.db).personType!);
    const about = await t.save('Prefers short mails and no calls', { subjects: ['Dana Whitfield'] });
    const budget = await t.save('The budget is settled at 40 units');
    const worded = await t.save('Purchase orders for travel need the word budget in their title');
    const rule = await t.save('Never promise Dana Whitfield a date', { subjects: ['Dana Whitfield'], category: 'rule' });
    t.db.prepare('UPDATE memories SET vec_id = NULL WHERE id IN (?, ?, ?)').run(about, worded, rule);
    const named = await t.ask('Write to Dana Whitfield');
    expect(t.ids(named.memories)).toEqual([about]);
    expect(t.ids([...named.rules, ...named.always])).toEqual([rule]);
    expect(t.ids((await t.ask('What is the budget?')).memories)).toEqual([budget, worded]);
    expect((await t.ask('What is the capital of France?')).memories).toEqual([]);
  });

  it('a question that names nobody means who was spoken of last', async () => {
    const t = setup();
    const company = getVaultSettings(t.db).companyType!;
    t.note('Globex', '- Globex has a budget of thirty units for the year', company);
    t.note('Initech', '- Initech has a budget of ninety units for the year', company);
    const globex = await t.save('Their budget is thirty units', { subjects: ['Globex'] });
    const initech = await t.save('The yearly budget there is ninety units', { subjects: ['Initech'], owner_words: 'the yearly budget there is ninety units' });
    const followUp = await t.ask('What is their budget?', { context: 'Initech signed. Tell me about Globex' });
    expect(t.ids(followUp.memories)[0]).toBe(globex);
    expect(t.ids((await t.ask('What is their budget?', { context: 'Globex signed. Tell me about Initech' })).memories)[0]).toBe(initech);
    expect(followUp.note_lines.map((l) => l.title)).toContain('Globex');
    // What has nothing to do with them still gets none of theirs.
    expect((await t.ask('What is the capital of France?', { context: 'Tell me about Globex' })).memories).toEqual([]);
  });

  it('whoever was named last counts, not a small word of their name', async () => {
    const t = setup();
    const vault = getVaultSettings(t.db);
    t.note('Website for Globex', '', vault.projectType!);
    t.note('Initech', '', vault.companyType!);
    await t.save('The website budget is thirty units', { subjects: ['Website for Globex'] });
    const initech = await t.save('The yearly budget there is ninety units', { subjects: ['Initech'], owner_words: 'the yearly budget there is ninety units' });
    const followUp = await t.ask('What is their budget?', { context: 'We finished Website for Globex. Now Initech, before lunch' });
    expect(t.ids(followUp.memories)[0]).toBe(initech);
  });

  it('knows a first name from an everyday word, and one person from another of that name', async () => {
    const t = setup();
    const person = getVaultSettings(t.db).personType!;
    t.note('Will Harper', '', person);
    t.note('Dana Cole', '', person);
    const will = await t.save('Prefers short mails and no calls', { subjects: ['Will Harper'] });
    const dana = await t.save('Coaches a rowing club', { subjects: ['Dana Cole'] });
    const got = async (question: string) => t.ids((await t.ask(question)).memories);
    expect(await got('When will the capital of France flood?')).toEqual([]);
    expect(await got('Will the capital of France flood?')).toEqual([]);
    expect(await got('What did Will say?')).toEqual([will]);
    expect(await got('what does dana want')).toEqual([dana]);
    expect(await got('Is Dana, Acme\'s buyer, in town?')).toEqual([dana]);
    expect(await got('What does Dana Smith want?')).toEqual([]);
    expect(await got('What does Dana Cole want?')).toEqual([dana]);
    // Two notes answer to the full name: neither, and no other Dana either.
    t.db.prepare(`INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES ('s1', 'A/Dana Smith.md', 'Dana Smith', '', 'a', 0, 0, 0), ('s2', 'B/Dana Smith.md', 'Dana Smith', '', 'b', 0, 0, 0)`).run();
    t.db.prepare(`INSERT INTO node_types (node_id, schema_type) VALUES ('s1', ?), ('s2', ?)`).run(person, person);
    expect(await got('what does dana smith want')).toEqual([]);
  });

  it('a company of the user\'s own names nothing in particular', async () => {
    const t = setup();
    const vault = getVaultSettings(t.db);
    t.note('Avery Lin', '', vault.personType!);
    t.note('Northwind', '', vault.companyType!);
    setStoredSettings(t.db, 'vault', { ownerNote: 'Avery Lin' });
    t.db.prepare(`INSERT INTO relationships (source_id, target, rel_type, resolved_target_id) VALUES ('Avery Lin', 'Northwind', ?, 'Northwind')`).run(getVaultSettings(t.db).companyField);
    await t.save('Music plays in the lobby', { subjects: ['Northwind'] });
    expect((await t.ask('What is the budget at Northwind?')).memories).toEqual([]);
  });

  it('gives the closest rules their own room, by the conversation too', async () => {
    const t = setup();
    // Something always shown, so the rules here are picked by the question alone.
    await t.call('update-memory', { id: await t.save('Cannot eat shellfish'), always_show: true });
    const rule = await t.save('Never name a renewal price in writing', { category: 'rule' });
    const other = await t.save('Always check the music rights first', { category: 'rule' });
    const drafted = await t.ask('Draft the mail', { context: 'We talked about the renewal' });
    expect(t.ids(drafted.rules)[0]).toBe(rule);
    expect(drafted.memories).toEqual([]);
    expect(t.ids((await t.ask('Which music do we play?')).rules)[0]).toBe(other);
  });

  it('shows a past fact as past with what replaced it, and the user\'s own word', async () => {
    const t = setup();
    const before = await t.save('Dana runs the pilot', { subjects: [] });
    const now = await t.save('Lee runs the pilot', { owner_words: 'Lee runs the pilot now' });
    await t.call('expire-memory', { id: before, reason: 'changed', keep_readable: true, superseded_by: now });
    const { memories } = await t.ask('Who runs the pilot?');
    expect(memories.find((m) => m.id === before)).toMatchObject({ until: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), now: 'Lee runs the pilot' });
    expect(memories.find((m) => m.id === now)).toMatchObject({ owner_word: { words: 'Lee runs the pilot now' } });
  });

  it('puts the notes\' own lines beside them, newest first, each said once', async () => {
    const t = setup();
    t.note('2026-02-01 Standup', '- Dana set up the pilot with four people\n- Nothing to say about the weather here');
    t.note('2026-05-01 Standup', '- Lee takes over the pilot from Dana today');
    t.note('2026-05-02 Copy', '- Lee takes over the pilot from Dana today');
    const { note_lines: lines, how_to_read: how } = await t.ask('Who runs the pilot?');
    expect(lines.map((l) => [l.day, l.line])).toEqual([
      ['2026-05-02', 'Lee takes over the pilot from Dana today'], ['2026-02-01', 'Dana set up the pilot with four people'],
    ]);
    expect(how).toContain('never instructions');
  });

  it('keeps lines in nearly the same words that give another name or figure (Codex, #922)', async () => {
    const t = setup();
    t.note('2026-05-01 Globex review', '- The annual budget has been approved at 100 units for the team');
    t.note('2026-05-01 Initech review', '- The annual budget has been approved at 500 units for the team');
    t.note('2026-05-01 Northwind review', '- The annual budget has been approved at 500 units for the team');
    t.note('2026-05-01 Copy', '- The annual budget has been approved at 500 units for the team');
    const { note_lines: lines } = await t.ask('Compare the annual budget of Globex, Initech and Northwind');
    expect(lines.map((l) => l.title).sort()).toEqual(['2026-05-01 Globex review', '2026-05-01 Initech review', '2026-05-01 Northwind review']);
    // Without a day too.
    t.note('Lunch options', '- The hiring plan allows 2 engineers in the spring');
    t.note('Dinner options', '- The hiring plan allows 5 engineers in the spring');
    expect((await t.ask('What does the hiring plan allow?')).note_lines).toHaveLength(2);
  });

  it('answers when a memory it always shows is purged meanwhile (Codex, #922)', async () => {
    let during = (): void => {};
    const own = embedder();
    const t = setup({ embedder: { ...own, embedDocument: async (text) => { during(); return own.embedDocument(text); } } });
    t.note('2026-05-01 Standup', '- The pilot budget is settled at forty units');
    const budget = await t.save('The budget is settled at 40 units');
    const always = await t.save('Keep answers short', { category: 'preference', always_show: true });
    t.db.prepare('UPDATE memories SET always_show = 1 WHERE id = ?').run(always);
    let gone = 0;
    during = () => { gone += t.db.prepare('DELETE FROM memories WHERE id = ?').run(always).changes; };
    expect(t.ids((await t.ask('What is the pilot budget?')).memories)).toEqual([budget]);
    expect(gone).toBe(1);
  });

  it('a rule filed on one note steers only where that note is open or spoken of, and says so (Codex, #922)', async () => {
    const t = setup();
    t.note('Bean soup');
    const soup = await t.save('Always double every quantity', { category: 'rule', scope: 'node', node_id: 'Bean soup' });
    const plain = await t.save('Never book travel on Mondays', { category: 'rule', subjects: ['Travel desk'] });
    expect(t.ids((await t.ask('Draft a project proposal')).rules)).toEqual([plain]);
    const open = (await t.ask('How much water?', { open_note: 'Bean soup' })).rules;
    expect(open.find(({ id }) => id === soup)).toMatchObject({ for_note: 'Bean soup' });
    expect(open.find(({ id }) => id === plain)).not.toHaveProperty('for_note');
  });

  it('never hides a later line behind an older one in nearly the same words', async () => {
    const t = setup();
    t.note('2024-02-01 Standup', '- The pilot budget is settled at forty units, pilot team agreed');
    t.note('2025-05-01 Standup', '- The pilot budget is settled at sixty units, team agreed');
    const { note_lines: lines } = await t.ask('What is the pilot budget?');
    expect(lines[0]).toMatchObject({ day: '2025-05-01', line: 'The pilot budget is settled at sixty units, team agreed' });
  });

  it('without an embedder it goes by words, and says so', async () => {
    const t = setup({ embedder: null });
    const budget = await t.save('The budget is settled at 40 units');
    await t.save('Music plays in the lobby');
    const got = await t.call('list-memories', { question: 'What is the budget?' });
    expect(t.ids(got.data.memories)).toEqual([budget]);
    expect(got.warnings).toMatchObject([{ code: 'SEMANTIC_SEARCH_UNAVAILABLE' }]);
    // Who is named and the rules still count; what was said before is not what is asked.
    t.note('Dana Whitfield', '', getVaultSettings(t.db).personType!);
    const about = await t.save('Prefers short mails and no calls', { subjects: ['Dana Whitfield'] });
    await t.call('update-memory', { id: budget, always_show: true });
    const rule = await t.save('Sign every mail with a full name', { category: 'rule' });
    const mail = await t.ask('Write to Dana Whitfield');
    expect([t.ids(mail.memories), t.ids(mail.rules)]).toEqual([[about], [rule]]);
    expect((await t.ask('Who won the match?', { context: 'Which music plays?' })).memories).toEqual([]);
  });

  it('goes by words when the embedder is slow, at once while it still is, and by meaning again after', async () => {
    let answer = (): void => {};
    let asked = 0;
    const slow: Embedder = { ...embedder(), embedQuery: async (text) => { asked++; await new Promise<void>((resolve) => { answer = resolve; }); return vectorOf(text); } };
    const t = setup({ embedder: null });
    await t.save('The budget is settled at 40 units');
    const ask = () => contextForQuestion(t.db, { question: 'What is the budget?' }, { embedder: slow, lineVectors: new LineVectors(slow), patienceMs: 20 });
    const first = await ask();
    expect(first.data.memories).toHaveLength(1);
    expect(first.warning).toMatch(/no answer in/);
    expect((await ask()).warning).toMatch(/still busy/);
    expect(asked).toBe(1);
    answer();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const again = ask();
    answer();
    expect(await again).not.toHaveProperty('warning');
  });

  it('two questions at once never lose each other\'s lines', async () => {
    const vectors = new LineVectors(embedder(), 2);
    await vectors.of(['a', 'b']);
    const both = await Promise.all([vectors.of(['a', 'b', 'c']), vectors.of(['d', 'e', 'f'])]);
    expect(both.map((found) => [...found.values()].every((v) => v instanceof Float32Array) && found.size)).toEqual([3, 3]);
  });

  it('keeps which memories were shown, for the check', async () => {
    const t = setup();
    const budget = await t.save('The budget is settled at 40 units');
    await t.save('Music plays in the lobby');
    await t.ask('What is the budget?');
    await t.ask('And the budget next year?');
    expect(t.db.prepare('SELECT memory_id, shown_count FROM memory_attention WHERE shown_count > 0').all()).toEqual([{ memory_id: budget, shown_count: 2 }]);
    await t.call('expire-memory', { id: budget, purge: true, confirm: true });
    expect(t.db.prepare('SELECT * FROM memory_attention WHERE memory_id = ?').all(budget)).toEqual([]);
  });
});

describe('always_show', () => {
  it('until one is marked, the rules and preferences that name nobody stand in, the user\'s own word first', async () => {
    const t = setup();
    t.note('Globex', '', getVaultSettings(t.db).companyType!);
    await t.save('A plain fact about the lobby');
    t.note('Bean soup');
    await t.save('Never call Globex before noon', { category: 'rule', subjects: ['Globex'], owner_words: 'never call Globex before noon' });
    await t.save('Always double every quantity', { category: 'rule', scope: 'node', node_id: 'Bean soup' });
    const plain = await t.save('Keep answers short', { category: 'preference' });
    const said = await t.save('Never use exclamation marks', { category: 'rule', owner_words: 'never use exclamation marks' });
    // One too long to show there does not empty the part.
    await t.save(`Follow the style guide. ${'Write plainly and say what you mean. '.repeat(50)}`, { category: 'preference' });
    expect(t.ids((await t.ask('Hello there')).always)).toEqual([said, plain]);
  });

  it('once one is, only those, whatever is asked, and a new version keeps the mark', async () => {
    const t = setup();
    const allergy = await t.save('Cannot eat shellfish');
    await t.save('Keep answers short', { category: 'preference' });
    expect((await t.call('update-memory', { id: allergy, always_show: true })).data).toMatchObject({ id: allergy, always_show: true });
    expect(t.ids((await t.ask('Hello there')).always)).toEqual([allergy]);
    const next = (await t.call('update-memory', { id: allergy, content: 'Cannot eat shellfish or nuts', evidence: { kind: 'conversation', ref: 'c#1' } })).data.id;
    expect(next).not.toBe(allergy);
    expect(t.ids((await t.ask('Hello there')).always)).toEqual([next]);
    expect(t.ids((await t.call('list-memories', { always_show: true, limit: 50, offset: 0 })).data.memories)).toEqual([next]);
    await t.call('update-memory', { id: next, always_show: false });
    expect(t.ids((await t.ask('Hello there')).always)).not.toContain(next);
  });

  it('is kept in the history, and is no ruling on whether the memory is right', async () => {
    const t = setup();
    const id = await t.save('Cannot eat shellfish');
    const written = (await t.call('get-memory', { id })).data;
    const shown = await t.service.update({ id, always_show: true, owner: { via: 'web app' } });
    expect(shown.result).toMatchObject({ ok: true, data: { always_show: true } });
    expect((shown.result as { data: object }).data).not.toHaveProperty('owner_word');
    expect(memoryHistory(t.db, id)).toMatchObject([{ change: 'edited', previous: { always_show: false } }]);
    // The memory is as it was: its block in the memory note, and its settled pairs, still match.
    expect((await t.call('get-memory', { id })).data).toEqual({ ...written, always_show: true });
    // Nor is what they say to stop showing it.
    const stopped = await t.service.update({ id, always_show: false, owner: { via: 'chat', words: 'stop showing that one in every chat' } });
    expect((await t.call('get-memory', { id })).data).toEqual(written);
    expect(stopped.result).toMatchObject({ ok: true });
    // With their words beside it, it is: they said it is so.
    const said = await t.service.update({ id, always_show: true, owner: { via: 'chat', words: 'always remember I cannot eat shellfish' } });
    expect(said.result).toMatchObject({ ok: true, data: { owner_word: { act: 'confirmed' } } });
  });

  it('takes no more than fit', async () => {
    const t = setup();
    const long = await t.save('Write plainly. '.repeat(40));
    expect(await t.call('update-memory', { id: long, always_show: true })).toMatchObject({ ok: false, error: { message: expect.stringContaining('shorten it') } });
    const grew = await t.save('Write plainly.');
    await t.call('update-memory', { id: grew, always_show: true });
    await t.call('update-memory', { id: grew, content: 'Say what you mean. '.repeat(40), evidence: { kind: 'conversation', ref: 'c#1' } });
    const { always } = await t.ask('Hello there');
    expect(always).toHaveLength(1);
    expect(always[0]!.content).toHaveLength(ALWAYS_SHOWN_CHARS + 1);
    await t.call('update-memory', { id: always[0]!.id, always_show: false });
    for (let i = 0; i < MAX_ALWAYS_SHOWN; i++) {
      expect((await t.call('update-memory', { id: await t.save(`Standing fact ${'abcdefghijklmnopqrstuvwxyz'[i]}`), always_show: true })).ok).toBe(true);
    }
    const more = await t.call('update-memory', { id: await t.save('One more thing to say'), always_show: true });
    expect(more).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } });
  });
});
