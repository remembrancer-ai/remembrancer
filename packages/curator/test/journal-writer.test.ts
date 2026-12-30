import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../src/db/migrate.js';
import { insertJournalEvent, unjournaledEvents, type JournalEventInsert } from '../src/db/journal.js';
import { ActionRecorder } from '../src/journal/recorder.js';
import { LEDE_MAX_TOKENS, LEDE_REASONING_BUDGET, ledeClient, markJournalNotes, writeJournalEntry, type JournalWriterDeps } from '../src/journal/writer.js';
import { addToCheckRun, startCheckRun } from '../src/db/memory-check.js';
import { EngineError, type CheckResult, type Engine } from '../src/engine.js';
import type { LlmClient, LlmConfiguration, StructuredCallRequest } from '../src/llm/types.js';
import type { Config } from '../src/config.js';
import { defaultsFor, type VaultSettings } from '@vault/settings-registry';
import type OpenAI from 'openai';
import { OpenAiCompatLlmClient } from '../src/llm/openai-compat.js';
import type { FallbackGroup } from '@vault/contract';
import { writeFallbackEvent as recordFallbackEvent } from '../src/fallbacks.js';
import { UsageReporter } from '../src/usage-reporter.js';

const NOW = new Date('2026-07-13T09:04:00.000Z'); // 05:04 America/New_York

function event(overrides: Partial<JournalEventInsert> = {}): JournalEventInsert {
  return {
    ts: NOW.toISOString(), run_ref: 'r1', trigger: 'scheduled', function: 'org-sweep',
    kind: 'action', action: 'typed', node_id: null, target: null,
    detail: 'typed "X" → recipe', dry_run: 0, ...overrides,
  };
}

interface FakeEngine {
  engine: Engine;
  appends: Array<{ nodeId: string; text: string }>;
  created: Array<{ title: string; directory?: string; types: string[] }>;
  noteExists: boolean;
  noteMarked: boolean;
  failAppend: boolean;
  schemaEnsures: number;
  createdFields: Array<Record<string, unknown>>;
  marks: Array<{ nodeId: string; kind: string }>;
}

function fakeEngine(): FakeEngine {
  const f: FakeEngine = { appends: [], created: [], noteExists: false, noteMarked: false, failAppend: false, schemaEnsures: 0, createdFields: [], marks: [], engine: undefined as never };
  f.engine = {
    ensureNoteSchema: async () => { f.schemaEnsures += 1; },
    getNodeByTitle: async (title: string) => {
      if (!f.noteExists) throw new EngineError('NODE_NOT_FOUND', `no node titled ${title}`);
      return { id: 'journal-node', title, fields: f.noteMarked ? { vault_engine_projection: 'journal' } : {} } as never;
    },
    markSuiteNote: async (nodeId: string, kind: string) => { f.marks.push({ nodeId, kind }); f.noteMarked = true; },
    createNode: async (args: { title: string; types: string[]; directory?: string; fields?: Record<string, unknown> }) => {
      f.created.push({ title: args.title, directory: args.directory, types: args.types });
      f.createdFields.push(args.fields ?? {});
      f.noteExists = true;
      f.noteMarked = Object.prototype.hasOwnProperty.call(args.fields ?? {}, 'vault_engine_projection');
      return { node_id: 'journal-node', file_path: `Wikis/${args.title}.md` };
    },
    appendNodeBody: async (nodeId: string, text: string) => {
      if (f.failAppend) throw new EngineError('WRITE_FAILED', 'disk on fire');
      f.appends.push({ nodeId, text });
    },
  } as unknown as Engine;
  return f;
}

function setup(llmLede: string | Error = 'LLM LEDE.') {
  const db = new Database(':memory:');
  runMigrations(db);
  const fake = fakeEngine();
  const llm: LlmClient = {
    structuredCall: async () => {
      if (llmLede instanceof Error) throw llmLede;
      return { output: { lede: llmLede }, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };
    },
  };
  const config = {
    journalEnabled: true, journalModel: null, model: 'test-model', curatorTz: 'America/New_York',
    fieldGuessModel: 'accounts/fireworks/models/gpt-oss-120b',
    fieldGuessModelError: null, fieldGuessCap: 25, fieldGuessMaxTokens: 2000,
  } as Config;
  const deps: JournalWriterDeps = { engine: fake.engine, llm, config, db, recorder: new ActionRecorder(db) };
  return { db, fake, deps };
}

describe('writeJournalEntry', () => {
  it('labels its lede call without touching a build\'s usage context (Codex, #776)', async () => {
    const { db, deps } = setup();
    const recorded: Array<Record<string, unknown>> = [];
    const usage = new UsageReporter({ recordUsage: async (args: Record<string, unknown>) => { recorded.push(args); } } as never,
      { provider: 'openrouter', experiment: null, variant: null });
    const llm = usage.wrap(deps.llm);
    // A build in the lane holds the shared slot while an on-demand entry is written outside it.
    usage.setContext({ project: 'Alpha', runRef: 'build-run' });
    for (const n of [1, 2, 3]) insertJournalEvent(db, event({ detail: `typed "X${n}" → recipe` }));
    await writeJournalEntry({ ...deps, llm, usage }, { kind: 'run-refs', runRefs: ['r1'] }, 'on-demand: Alpha Dossier', NOW);
    // The build's next call is still its own.
    await llm.structuredCall({ model: 'test-model', maxTokens: 10, system: 's', user: 'u', toolName: 't', toolDescription: 'd', schema: {} });
    await usage.flush();
    expect(recorded.map(row => [row['source_ref'], row['purpose']])).toEqual([['journal', 'journal'], ['Alpha', 'wiki-synthesis']]);
    expect(recorded[1]!['run_ref']).toBe('build-run');
  });

  it('creates the monthly note marked as the suite\'s own, and marks an unmarked one once (#600)', async () => {
    const { db, fake, deps } = setup();
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.createdFields).toEqual([{ vault_engine_projection: 'journal' }]);
    expect(fake.marks).toEqual([]);

    const unmarked = setup();
    unmarked.fake.noteExists = true;
    insertJournalEvent(unmarked.db, event({ run_ref: 'r2' }));
    await writeJournalEntry(unmarked.deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    insertJournalEvent(unmarked.db, event({ run_ref: 'r3' }));
    await writeJournalEntry(unmarked.deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(unmarked.fake.marks).toEqual([{ nodeId: 'journal-node', kind: 'journal' }]);
    expect(unmarked.fake.appends).toHaveLength(2);
  });

  it('still writes the entry when marking the note fails (#600)', async () => {
    const { db, fake, deps } = setup();
    fake.noteExists = true;
    fake.engine.markSuiteNote = async () => { throw new EngineError('WRITE_FAILED', 'refused'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      insertJournalEvent(db, event());
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      expect(fake.appends).toHaveLength(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('could not mark');
    } finally {
      warn.mockRestore();
    }
  });

  it('creates the monthly note on first write (Wikis/, type note) and appends the entry', async () => {
    const { db, fake, deps } = setup();
    for (let i = 0; i < 3; i++) insertJournalEvent(db, event({ detail: `typed "N${i}" → note` }));
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.created).toEqual([{ title: 'Curator Journal — 2026-07', directory: 'Wikis', types: ['note'] }]);
    expect(fake.schemaEnsures).toBe(1); // a vault may have no `note` type yet
    expect(fake.appends).toHaveLength(1);
    const text = fake.appends[0]!.text;
    expect(text).toContain('## 2026-07-13 05:04 — nightly sweep');
    expect(text).toContain('LLM LEDE.'); // ≥3 actions → LLM lede
    expect(text).toContain('- typed "N0" → note');
    expect(unjournaledEvents(db)).toHaveLength(0); // stamped after successful append
  });

  it('creates the monthly note in the wiki folder Engine reports', async () => {
    const { db, fake, deps } = setup();
    deps.config = { ...deps.config, wikiDir: 'Curator Wikis' };
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.created).toEqual([{ title: 'Curator Journal — 2026-07', directory: 'Curator Wikis', types: ['note'] }]);
  });

  it('creates the monthly note as the vault map\'s journal kind, and finds an existing one by title', async () => {
    const { db, fake, deps } = setup();
    const kinds: string[] = [];
    fake.engine.ensureNoteSchema = async (type: string) => { kinds.push(type); };
    deps.config = { ...deps.config, vault: { ...(defaultsFor('vault') as unknown as VaultSettings), journalType: 'log' } };
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.created).toEqual([{ title: 'Curator Journal — 2026-07', directory: 'Wikis', types: ['log'] }]);
    expect(kinds).toEqual(['log']);
  });

  it('is off when the journal kind is none: nothing read, written or stamped', async () => {
    const { db, fake, deps } = setup();
    const getNodeByTitle = vi.spyOn(fake.engine, 'getNodeByTitle');
    deps.config = { ...deps.config, vault: { ...(defaultsFor('vault') as unknown as VaultSettings), journalType: null } };
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(getNodeByTitle).not.toHaveBeenCalled();
    expect(fake.created).toEqual([]);
    expect(fake.appends).toEqual([]);
    expect(unjournaledEvents(db)).toHaveLength(1);
  });

  it('appends to an existing monthly note without creating it or its schema', async () => {
    const { db, fake, deps } = setup();
    fake.noteExists = true;
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.created).toEqual([]);
    expect(fake.schemaEnsures).toBe(0);
    expect(fake.appends).toEqual([{ nodeId: 'journal-node', text: expect.stringContaining('typed "X" → recipe') }]);
  });

  describe('what the memory check changed', () => {
    const changed = (memory_id: number, over: Partial<CheckResult> = {}): CheckResult => ({ memory_id, outcome: 'changed', category: 'fact', before: `Dana leads team ${memory_id}`, after: `Lee leads team ${memory_id}`,
      because: { node_id: 'n', title: 'Reorg', day: '2026-07-10', text: 'Lee leads it now' }, ...over });
    const night = (db: Database.Database, results: CheckResult[], state: 'done' | 'undone' = 'done') => {
      startCheckRun(db, { runRef: 'night-1', mode: 'night', limitUsd: 0.3 });
      addToCheckRun(db, 'night-1', 0, results.map(result => ({ state, result })));
      for (const result of results) insertJournalEvent(db, event({ run_ref: 'night-1', function: 'memory-check', action: `memory-${result.outcome}`, target: String(result.memory_id), detail: `memory ${result.memory_id} line` }));
      insertJournalEvent(db, event({ run_ref: 'night-1', function: 'memory-check', kind: 'summary', action: null, detail: JSON.stringify({ line: '9 memories checked', stats: {} }) }));
    };

    it('leads with what recent notes say is new, and folds the rest away with how to take it back', async () => {
      const { db, fake, deps } = setup();
      const seen: string[] = [];
      deps.llm = { structuredCall: async ({ user }: StructuredCallRequest) => { seen.push(user); return { output: { lede: 'LEE LEADS.' }, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }; } };
      night(db, [
        changed(1), changed(2, { outcome: 'ended', after: 'The pilot is over!' }), changed(3),
        changed(4, { because: { title: 'Old note', day: '2026-05-01', text: 'x' } }), // no news any more
        changed(5, { outcome: 'reworded' }), changed(6, { outcome: 'ended', after: undefined }), changed(7, { because: { day: null, text: 'said in a chat' } }),
        changed(8), changed(9), changed(10),
      ]);
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      const text = fake.appends[0]!.text;
      const news = text.slice(text.indexOf('**What changed**'), text.indexOf('\n\n', text.indexOf('**What changed**')));
      expect(news.split('\n').filter(line => line.startsWith('- '))).toHaveLength(5);
      expect(news).toContain('- Lee leads team 1. Was: Dana leads team 1. From [[Reorg]] (2026-07-10). (m1)');
      expect(news).toContain('- The pilot is over! Was: Dana leads team 2.');
      expect(text.indexOf('LEE LEADS.')).toBeLessThan(text.indexOf('**What changed**'));
      const folded = text.slice(text.indexOf('> [!note]-'));
      expect(folded).toContain('> [!note]- 5 more memory changes');
      for (const id of [4, 5, 6, 7, 10]) expect(folded).toContain(`> - memory ${id} line`);
      expect(folded).toContain('memory_ids with its number: it is back as it was, and counts as your word. To take all of them back: action undo, run_id night-1.');
      expect(folded.trimEnd().split('\n').every(line => line.startsWith('>'))).toBe(true);
      expect(text.match(/memory 4 line/g)).toHaveLength(1);
      expect(seen[0]).toContain('**What changed**');
      expect(seen[0]).not.toContain('memory 4 line');
    });

    it('says so when a change was taken back since, and counts the changes when no model writes the opening', async () => {
      const { db, fake, deps } = setup(new Error('offline'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      night(db, [changed(1), changed(2), changed(3)], 'undone');
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      const { text } = fake.appends[0]!;
      expect(text).not.toContain('**What changed**');
      expect(text).toContain('A quiet run');
      expect(text).toContain('> - memory 1 line (taken back since)');
      expect(text).not.toContain('action undo');
    });

    it('leads with the newest notes, and not with what someone has corrected or taken back since', async () => {
      const { db, fake, deps } = setup(new Error('offline'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const on = (day: string) => ({ because: { title: 'Reorg', day, text: 'x' } });
      const retired = { expired_at: '2026-07-12T00:00:00.000Z' };
      const state: Record<number, object> = { 1: retired, 2: retired, 3: retired, 4: {}, 5: { invalid_at: '2026-07-10' }, 51: {}, 11: {}, 21: retired, 31: {}, 41: {}, 6: {},
        7: { invalid_at: '2026-07-10', ...retired }, 71: {}, 61: retired, 62: retired, 63: retired };
      const reads = vi.fn(async ({ ids }: { ids?: readonly number[] }) => ({ total: null, memories: ids!.filter(id => state[id]).map(id => ({ id, expired_at: null, invalid_at: null, ...state[id] })) }));
      Object.assign(fake.engine, { listMemoriesWithTotal: reads });
      night(db, [
        ...[61, 62, 63].map(id => changed(id, on('2026-07-03'))),
        changed(7, { outcome: 'ended', now_id: 71, ...on('2026-07-11') }), // over, and retired by someone since
        changed(1, { now_id: 11, ...on('2026-07-09') }), changed(2, { now_id: 21, ...on('2026-07-11') }), changed(3, { now_id: 31, ...on('2026-07-10') }),
        changed(4, { now_id: 41, ...on('2026-07-11') }), changed(5, { outcome: 'ended', now_id: 51, ...on('2026-07-08') }), changed(6, { outcome: 'asked', after: undefined }),
      ]);
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      const { text } = fake.appends[0]!;
      const news = text.slice(text.indexOf('**What changed**'), text.indexOf('> [!note]-'));
      expect([...news.matchAll(/\(m(\d+)\)/g)].map(([, id]) => Number(id))).toEqual([3, 1, 5, 61, 62]);
      expect(text).toContain('> - memory 2 line (changed since)');
      expect(text).toContain('> - memory 4 line (changed since)');
      expect(text).toContain('> - memory 7 line (changed since)');
      expect(text).toContain('> - memory 63 line\n');
      expect(text).toContain('9 memories changed');
      expect(reads).toHaveBeenCalledTimes(1);
    });

    it('tells the changes as they were made when the Engine can not say how they are now', async () => {
      const { db, fake, deps } = setup(new Error('offline'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      Object.assign(fake.engine, { listMemoriesWithTotal: async () => { throw new EngineError('INTERNAL_ERROR', 'offline'); } });
      night(db, [changed(1), changed(2, { outcome: 'reworded', now_id: 21 })]);
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      expect(fake.appends[0]!.text).toContain('Was: Dana leads team 1.');
      expect(fake.appends[0]!.text).toContain('> - memory 2 line\n');
    });

    it('repeats nothing of a memory that was erased since', async () => {
      const { db, fake, deps } = setup(new Error('offline'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      Object.assign(fake.engine, { listMemoriesWithTotal: async () => ({ total: null, memories: [{ id: 2, expired_at: '2026-07-12', invalid_at: null }, { id: 3, expired_at: null, invalid_at: null }, { id: 4, expired_at: '2026-07-12', invalid_at: null }, { id: 42, expired_at: null, invalid_at: null }] }) });
      // The old one is gone, the new wording of the second, and what the third and fourth were held against (Codex, #931).
      night(db, [changed(1), changed(2, { now_id: 21 }), changed(3, { outcome: 'asked', after: undefined, ask: 'Dana or Lee?', because: { memory_id: 31, day: null, text: 'Lee leads team 3' } }),
        changed(4, { now_id: 42, because: { memory_id: 41, day: '2026-07-10', text: 'Lee leads team 4' } })]);
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      const { text } = fake.appends[0]!;
      expect(text).not.toMatch(/leads team|memory \d line/);
      for (const id of [1, 2, 3, 4]) expect(text).toContain(`> - memory ${id}: changed, and what it was about has been erased since`);
    });

    it('says how many changes of a run were told before, since taking it back takes those too', async () => {
      const { db, fake, deps } = setup(new Error('offline'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      night(db, [changed(1), changed(2)]);
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      expect(fake.appends[0]!.text).toContain('run_id night-1.');
      // An answer that came later.
      addToCheckRun(db, 'night-1', 0, [{ state: 'done', result: changed(3) }]);
      insertJournalEvent(db, event({ run_ref: 'night-1', function: 'memory-check', action: 'memory-changed', target: '3', detail: 'memory 3 line' }));
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      expect(fake.appends[1]!.text).toContain('run_id night-1 (with it 2 told in an earlier entry).');
    });

    it('shows a memory\'s own markup as text', async () => {
      const { db, fake, deps } = setup(new Error('offline'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      night(db, [changed(1, { after: 'Lee leads <img src=x> ![[secret.png]] team 1' })]);
      insertJournalEvent(db, event({ run_ref: 'night-1', function: 'memory-check', action: 'memory-ended', target: '9', detail: 'memory 9 is over: "<script>x</script>"' }));
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      const { text } = fake.appends[0]!;
      expect(text).toContain('- Lee leads &lt;img src=x> team 1. Was:');
      expect(text).toContain('> - memory 9 is over: "&lt;script>x&lt;/script>"');
    });

    it('asks about what they said is over, and against what they ruled out', async () => {
      const { db, fake, deps } = setup();
      const long = `Lee ${'really '.repeat(40)}runs it`;
      Object.assign(fake.engine, { markQuestionsAsked: async () => {}, questionsForOwner: async () => [
        { memory_id: 5, content: 'Dana runs the pilot', owner_said: true, over: true, says: 'Dana runs the pilot', title: 'Kickoff', day: '2026-07-01' },
        { memory_id: 6, content: 'Acme <b>renews</b>', owner_said: false, ask: 'Is <i>it</i> so?', says: 'Acme does not renew', other_id: 7, ruled_out: true, day: '2026-01-05' },
        { memory_id: 8, content: 'Dana runs it', owner_said: false, says: long, other_id: 9 },
      ] });
      insertJournalEvent(db, event());
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW, { questions: true });
      const { text } = fake.appends[0]!;
      expect(text).toContain('- Which holds? You said "Dana runs the pilot" is over; [[Kickoff]] (2026-07-01) says it still holds. (m5)');
      expect(text).toContain('- Is &lt;i>it&lt;/i> so? I have "Acme &lt;b>renews&lt;/b>"; you ruled out "Acme does not renew" (memory 7). (m6)');
      expect(text).toMatch(/memory 9 says "Lee really [a-z ]+…"\. \(m8\)/);
    });

    it('tells a change taken back by its number as an action, with no run to undo', async () => {
      const { db, fake, deps } = setup();
      insertJournalEvent(db, event({ run_ref: 'some-undo', function: 'memory-check', action: 'memory-check-undone', target: '1', detail: '1 change of the memory check undone' }));
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
      const { text } = fake.appends[0]!;
      expect(text).toContain('1 change of the memory check undone');
      expect(text).not.toMatch(/some-undo|memor(y|ies) changed|What changed/);
    });

    it('puts up to three open questions to the owner at night, each once, and goes without where the Engine has none', async () => {
      const { db, fake, deps } = setup();
      const asked: Array<Array<{ memory_id: number; since?: string }>> = [];
      const questions = vi.fn(async (limit: number) => [
        { memory_id: 5, since: '2026-07-01T09:00:00.000Z', content: 'Dana runs the pilot', owner_said: true, ask: 'Who runs the pilot now: Dana or Lee?', says: 'Lee runs the pilot', title: 'Kickoff', day: '2026-07-01' },
        { memory_id: 6, content: 'Acme renews in May', owner_said: false, says: 'Acme ![logo](https://example.com/a.png) ![[logo.png]] renews in [June](https://example.com) %%<b>', other_id: 7, day: '2026-01-05' },
        { memory_id: 8, content: 'Lee leads the team', owner_said: false, says: 'Lee leads the team', other_id: 9 },
      ].slice(0, limit));
      Object.assign(fake.engine, { questionsForOwner: questions, markQuestionsAsked: async (put: typeof asked[number]) => { asked.push(put); } });
      insertJournalEvent(db, event());
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'on-demand sweep', NOW);
      expect(questions).not.toHaveBeenCalled();
      insertJournalEvent(db, event());
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW, { questions: true });
      expect(questions).toHaveBeenCalledWith(3);
      expect(fake.appends[1]!.text).toContain([
        '**Questions for you** (answer in any chat, or leave them)',
        '- Who runs the pilot now: Dana or Lee? You said "Dana runs the pilot"; [[Kickoff]] (2026-07-01) says "Lee runs the pilot". (m5)',
        '- Which holds? I have "Acme renews in May"; memory 7 (2026-01-05) says "Acme renews in June &lt;b>". (m6)',
        '- Which holds? I have "Lee leads the team". (m8)',
      ].join('\n'));
      // With when each was raised, so that one raised since is not taken for it (#932).
      expect(asked).toMatchObject([[{ memory_id: 5, since: '2026-07-01T09:00:00.000Z' }, { memory_id: 6 }, { memory_id: 8 }]]);
      // One that never reached the note is put to them again.
      fake.failAppend = true;
      insertJournalEvent(db, event());
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW, { questions: true });
      expect(asked).toHaveLength(1);
      fake.failAppend = false;
      Object.assign(fake.engine, { questionsForOwner: async () => { throw new EngineError('INVALID_PARAMS', 'no such action'); } });
      await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW, { questions: true });
      expect(fake.appends).toHaveLength(3);
      expect(fake.appends[2]!.text).not.toContain('Questions for you');
    });
  });

  it('uses the deterministic lede (no LLM call) for ≤2 clean actions', async () => {
    const boom = vi.fn(async () => { throw new Error('LLM must not be called'); });
    const { db, fake, deps } = setup();
    deps.llm = { structuredCall: boom };
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'on-demand: X', NOW);
    expect(boom).not.toHaveBeenCalled();
    expect(fake.appends[0]!.text).toContain('Quick update: typed "X" → recipe.');
  });

  it('never calls the model with modelLede: false, however many actions or errors', async () => {
    const boom = vi.fn(async () => { throw new Error('LLM must not be called'); });
    const { db, fake, deps } = setup();
    deps.llm = { structuredCall: boom };
    for (let i = 0; i < 3; i++) insertJournalEvent(db, event({ detail: `typed "N${i}" → note` }));
    insertJournalEvent(db, event({ kind: 'summary', action: null, detail: JSON.stringify({ line: 'failed', stats: { errors: 1 } }) }));
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'wiki field check', NOW, { modelLede: false });
    expect(boom).not.toHaveBeenCalled();
    expect(fake.appends[0]!.text).toContain('Quick update: typed "N0" → note;');
  });

  it('falls back to the deterministic lede when the LLM fails (entry still written)', async () => {
    const { db, fake, deps } = setup(new Error('model offline'));
    for (let i = 0; i < 3; i++) insertJournalEvent(db, event());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    warn.mockRestore();
    expect(fake.appends).toHaveLength(1);
    expect(fake.appends[0]!.text).toContain('Quick update:');
  });

  it('run-refs scope journals only its own events; a failed append leaves events unstamped', async () => {
    const { db, fake, deps } = setup();
    insertJournalEvent(db, event({ run_ref: 'mine', detail: 'mine' }));
    insertJournalEvent(db, event({ run_ref: 'other', detail: 'other' }));
    await writeJournalEntry(deps, { kind: 'run-refs', runRefs: ['mine'] }, 'on-demand: P', NOW);
    expect(fake.appends[0]!.text).toContain('mine');
    expect(fake.appends[0]!.text).not.toContain('other');
    expect(unjournaledEvents(db).map(r => r.detail)).toEqual(['other']);

    fake.failAppend = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await writeJournalEntry(deps, { kind: 'run-refs', runRefs: ['other'] }, 'on-demand: Q', NOW);
    warn.mockRestore();
    expect(unjournaledEvents(db).map(r => r.detail)).toEqual(['other']); // rolls forward
  });

  it('writes nothing for an empty scope or when journalEnabled is false', async () => {
    const { db, fake, deps } = setup();
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.appends).toHaveLength(0);
    (deps.config as { journalEnabled: boolean }).journalEnabled = false;
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.appends).toHaveLength(0);
  });
});

describe('the lede call (#256)', () => {
  /** A client that records each call's request and the configuration it was bound to. */
  function configurable(base: LlmConfiguration) {
    const calls: Array<{ request: StructuredCallRequest; configuration: LlmConfiguration }> = [];
    const make = (configuration: LlmConfiguration): LlmClient => ({
      configurationFor: () => ({ ...configuration }),
      withConfiguration: (next) => make(next),
      structuredCall: async (request) => {
        calls.push({ request, configuration });
        return { output: { lede: 'LLM LEDE.' }, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };
      },
    });
    return { llm: make(base), calls };
  }

  it('bounds reasoning with a budget on OpenRouter, leaving room to answer (#431)', async () => {
    const { db, fake, deps } = setup();
    const { llm, calls } = configurable({ provider: 'openrouter', reasoningEffort: 'high' });
    deps.llm = llm;
    for (let i = 0; i < 3; i++) insertJournalEvent(db, event({ detail: `typed "N${i}" → note` }));
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.configuration).toEqual({ provider: 'openrouter', reasoningEffort: null, reasoningBudget: LEDE_REASONING_BUDGET });
    expect(calls[0]!.request.maxTokens).toBe(LEDE_MAX_TOKENS);
    expect(LEDE_MAX_TOKENS).toBeGreaterThanOrEqual(4000);
    expect(LEDE_MAX_TOKENS - LEDE_REASONING_BUDGET).toBeGreaterThanOrEqual(3000);
    expect(fake.appends[0]!.text).toContain('LLM LEDE.');
  });

  it('sends the OpenRouter budget even when no shared effort is set, and replaces a bound one', () => {
    for (const base of [
      { provider: 'openrouter', reasoningEffort: null },
      { provider: 'openrouter', reasoningEffort: null, reasoningBudget: 6000 },
    ] satisfies LlmConfiguration[]) {
      const { llm } = configurable(base);
      expect(ledeClient(llm, 'm').configurationFor!('m'))
        .toEqual({ provider: 'openrouter', reasoningEffort: null, reasoningBudget: LEDE_REASONING_BUDGET });
    }
  });

  it('sends reasoning.max_tokens and no reasoning_effort in the real OpenRouter request', async () => {
    const adapter = new OpenAiCompatLlmClient({} as OpenAI, { provider: 'openrouter', fireworksExtensions: false, reasoningEffort: 'high' });
    const preview = await ledeClient(adapter, 'qwen/qwen3.7-plus').previewStructuredCall!({ model: 'qwen/qwen3.7-plus',
      maxTokens: LEDE_MAX_TOKENS, system: 's', user: 'u', toolName: 'emit_journal_lede', toolDescription: 'd', schema: {} });
    expect(preview.payload).toMatchObject({ max_tokens: LEDE_MAX_TOKENS, reasoning: { max_tokens: LEDE_REASONING_BUDGET } });
    expect(preview.payload).not.toHaveProperty('reasoning_effort');
  });

  it('asks other providers for low effort only where an effort is already sent', () => {
    for (const provider of ['fireworks', 'openai'] as const) {
      const { llm } = configurable({ provider, reasoningEffort: 'high' });
      expect(ledeClient(llm, 'm').configurationFor!('m')).toEqual({ provider, reasoningEffort: 'low' });
    }
  });

  it('never adds a reasoning effort where none is sent, and leaves Anthropic alone', () => {
    for (const base of [
      { provider: 'fireworks', reasoningEffort: null },
      { provider: 'anthropic', reasoningEffort: null },
    ] satisfies LlmConfiguration[]) {
      const { llm } = configurable(base);
      expect(ledeClient(llm, 'm')).toBe(llm);
    }
    const plain: LlmClient = { structuredCall: async () => ({ output: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }) };
    expect(ledeClient(plain, 'm')).toBe(plain);
  });
});

describe('markJournalNotes (#600)', () => {
  it('marks only unmarked monthly journal notes', async () => {
    const marks: string[] = [];
    const engine = {
      listNotesTitled: async () => [
        { id: 'sep', title: 'Curator Journal — 2026-09', marked: false },
        { id: 'oct', title: 'Curator Journal — 2026-10', marked: true },
        { id: 'spec', title: 'Curator Journal — Design Spec', marked: false },
        { id: 'bad-month', title: 'Curator Journal — 2026-13', marked: false },
      ],
      markSuiteNote: async (nodeId: string, kind: string) => { marks.push(`${nodeId}:${kind}`); },
    };
    expect(await markJournalNotes(engine)).toBe(1);
    expect(marks).toEqual(['sep:journal']);
  });
});

describe('service problems in the journal (#757)', () => {
  const exa: FallbackGroup = {
    service: 'web-search', failed: 'exa', reason: 'HTTP 402', attention: true, count: 14,
    first_at: '2026-07-13T02:10:00.000Z', last_at: '2026-07-13T08:40:00.000Z', fell_back_to: { bing: 12, duckduckgo: 2 }, detail: null,
    line: 'Web search: Exa failed 14 times (HTTP 402). Instead: Bing 12, DuckDuckGo 2.',
  };

  function withEngineRecord(fake: FakeEngine, answers: Array<FallbackGroup[] | Error>) {
    const asked: Array<Record<string, unknown>> = [];
    (fake.engine as unknown as { usageReport: unknown }).usageReport = async (args: Record<string, unknown>) => {
      asked.push(args);
      const answer = answers[asked.length - 1] ?? [];
      if (answer instanceof Error) throw answer;
      return { data: { groups: [], totals: {}, fallbacks: answer }, warnings: [] };
    };
    return asked;
  }

  it('lists both records, opens with what needs attention, and reports each fallback once', async () => {
    const { db, fake, deps } = setup();
    const asked = withEngineRecord(fake, [[exa], []]);
    recordFallbackEvent(db, { service: 'wiki-memories', failed: '"Harbor Lights"', fallback: 'built without memories', reason: 'timeout', attention: false },
      new Date('2026-07-13T08:00:00.000Z'));
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(fake.appends[0]!.text).toBe('\n## 2026-07-13 05:04 — nightly sweep\n\n'
      + 'Needs attention: Web search: Exa failed 14 times (HTTP 402). Instead: Bing 12, DuckDuckGo 2.\n\n'
      + 'Quick update: typed "X" → recipe.\n\n'
      + '**Service problems**\n'
      + '- **Needs attention:** Web search: Exa failed 14 times (HTTP 402). Instead: Bing 12, DuckDuckGo 2.\n'
      + '- Wiki builds: the memories for "Harbor Lights" could not be read once (timeout). The wiki was built without them.\n\n'
      + '**Org sweep**\n- typed "X" → recipe\n');
    expect(asked[0]).toEqual({ since: '2026-07-12T09:04:00.000Z', until: '2026-07-13T09:02:00.000Z', include_fallbacks: true, limit: 1 });

    insertJournalEvent(db, event({ run_ref: 'r2' }));
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', new Date('2026-07-13T10:04:00.000Z'));
    expect(asked[1]).toMatchObject({ since: '2026-07-13T09:02:00.000Z' });
    expect(fake.appends[1]!.text).not.toContain('Service problems');
    expect(fake.appends[1]!.text).not.toContain('Needs attention');
  });

  it('tells them once, and says the entry stands, when its questions could not be marked as asked (#928)', async () => {
    const { db, fake, deps } = setup();
    const asked = withEngineRecord(fake, [[exa], []]);
    Object.assign(fake.engine, {
      questionsForOwner: async () => [{ memory_id: 5, content: 'Dana runs the pilot', owner_said: true, says: 'Lee runs the pilot', other_id: 6 }],
      markQuestionsAsked: async () => { throw new EngineError('INTERNAL_ERROR', 'offline'); },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW, { questions: true });
    expect(fake.appends[0]!.text).toContain('**Service problems**');
    expect(warn.mock.calls.flat().join('\n')).toMatch(/the entry was written, but its questions were not marked as asked.*offline/);
    expect(warn.mock.calls.flat().join('\n')).not.toContain('journal entry not written');
    warn.mockRestore();
    insertJournalEvent(db, event({ run_ref: 'r2' }));
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', new Date('2026-07-13T10:04:00.000Z'));
    expect(asked[1]).toMatchObject({ since: '2026-07-13T09:02:00.000Z' });
    expect(fake.appends[1]!.text).not.toContain('Service problems');
  });

  it('keeps the model lede to the run, and says when the Engine\'s record could not be read', async () => {
    const { db, fake, deps } = setup();
    withEngineRecord(fake, [new Error('Engine unreachable')]);
    const users: string[] = [];
    deps.llm = { structuredCall: async (req: StructuredCallRequest) => {
      users.push(req.user);
      return { output: { lede: 'LLM LEDE.' }, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } };
    } } as LlmClient;
    for (const run of ['r1', 'r2', 'r3']) insertJournalEvent(db, event({ run_ref: run }));
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    expect(users[0]).not.toContain('Service problems');
    expect(fake.appends[0]!.text).toContain('LLM LEDE.\n\n**Service problems**\n'
      + "- The Engine's record of its fallbacks could not be read (Engine unreachable); a later entry will report them.");
  });

  it('names every fallback its window covers, counting what it does not list one by one (Codex, #768)', async () => {
    const { db, fake, deps } = setup();
    withEngineRecordCapped(fake, [exa], 4);
    for (let i = 0; i < 25; i++) {
      recordFallbackEvent(db, { service: 'wiki-memories', failed: `"Wiki ${String(i).padStart(2, '0')}"`, fallback: 'built without memories',
        reason: 'timeout', attention: false }, new Date(NOW.getTime() - 3_600_000));
    }
    insertJournalEvent(db, event());
    await writeJournalEntry(deps, { kind: 'all-unjournaled' }, 'nightly sweep', NOW);
    const text = fake.appends[0]!.text;
    const listed = text.split('\n').filter((line) => line.startsWith('- Wiki builds:') || line.startsWith('- **Needs attention:**'));
    expect(listed).toHaveLength(20);
    expect(text).toContain('- 6 more kinds of fallback, 6 in all (wiki memories 6), not listed one by one; curator-status shows the most frequent.');
    expect(text).toContain('- The Engine recorded 3 more kinds of fallback than it reports at once; usage-report over a shorter time lists them.');
  });

  function withEngineRecordCapped(fake: FakeEngine, groups: FallbackGroup[], total: number) {
    (fake.engine as unknown as { usageReport: unknown }).usageReport = async () =>
      ({ data: { groups: [], totals: {}, fallbacks: groups, fallback_group_count: total }, warnings: [] });
  }
});

