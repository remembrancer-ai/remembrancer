import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { BackgroundBuilds } from '../src/background-builds.js';
import { DailyBudget, createRunBudget, dailyBudgetPolicy, ledgerSpend, withDailyBudget, worstCaseCallUsd, type RunBudgetFactory } from '../src/budget.js';
import type { Config } from '../src/config.js';
import type { CoreDeps } from '../src/core.js';
import { unjournaledEvents } from '../src/db/journal.js';
import { addToCheckRun, checkRun, checksSpentSince, compareNote, finishCheckRun, keepMemoryBatch, memoryBatchesOut, mostItCosts, moveBatchHash, noteCompared, notesToCompare, recentCheckRuns, startCheckRun, undosToDo } from '../src/db/memory-check.js';
import { budgetChargeStore } from '../src/db/budget-charges.js';
import { insertOnDemandRun } from '../src/db/on-demand-runs.js';
import { lastSweepAt, ledgerHash, upsertLedger } from '../src/db/memory-sweep.js';
import { MissingProviderKeyError } from '@vault/llm';
import { runMigrations } from '../src/db/migrate.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { ledgerVerdict } from '../src/db/reconcile.js';
import { recordVerdict } from './helpers/reconcile-ledger.js';
import { EngineError, type CheckPacket, type CheckResult, type CheckVerdict, type Engine, type UndoneCheck } from '../src/engine.js';
import { ActionRecorder } from '../src/journal/recorder.js';
import { StructuredCallFailure, type BatchAnswer, type BatchTicket, type LlmClient, type StructuredCallRequest } from '../src/llm/types.js';
import { MemoryNight } from '../src/memory-check/night.js';
import { checkQuestions, lookQuestion, looksFrom, memoriesPerRequest, verdictsFrom, type Ask } from '../src/memory-check/questions.js';
import { applyMemoryCheck, finishUndos, memoryCheckStatus, startMemoryCheck, undoMemoryCheck, viewMemoryCheck } from '../src/memory-check/run.js';
import { changeLine, pickUpMemoryAnswers } from '../src/memory-check/work.js';
import { catalogPricing } from '../src/pricing.js';
import { makeCheckMemoriesHandler } from '../src/tools/check-memories.js';
import { CurationQueue } from '../src/queue.js';

const HAIKU = 'claude-haiku-5-5';
const PLAIN = 'plain-model';
const CONFIG = {
  model: PLAIN, memorySweepModel: HAIKU, memoryCheckEnabled: true, memoryDailyBudgetCents: 30, dailyBudgetCents: 100, runDailyBudgetCents: 500,
  memorySweepEnabled: true, memorySweepTypes: ['meeting'], memorySweepPaths: [], memorySweepCap: 1, memorySweepNoteCap: 3, memorySweepMaxTokens: 4000, memorySweepExtractionCap: 50,
  bodyCharCap: null, curatorTz: 'UTC', vault: { ownerNote: 'Avery Stone', dateField: 'date' },
  modelPricing: { [PLAIN]: { input: 0.4, output: 2, cacheRead: 0.1, cacheWrite: 0.4 } },
  modelProviders: { [HAIKU]: 'anthropic', [PLAIN]: 'openrouter' },
} as unknown as Config;

interface Note { id: string; title: string; body: string; hash: string }
type Says = Partial<Record<'read' | 'look' | 'check', (request: StructuredCallRequest) => unknown>>;
type Result = { usage: { input: number; output: number; cacheRead: number; cacheWrite: number }; output: unknown };

const USAGE = { input: 10_000, output: 5_000, cacheRead: 0, cacheWrite: 0 };
const kindOf = ({ toolName }: StructuredCallRequest) => (toolName === 'record_checks' ? 'check' as const : toolName === 'name_entries' ? 'look' as const : 'read' as const);
const askedIds = (request: StructuredCallRequest): number[] => [...request.user.matchAll(/^### ENTRY (\d+)/gm)].map(([, id]) => Number(id));
const stand = (id: number, over: Record<string, unknown> = {}) => ({ id, quote: '', said_by: '', standing: 'settled', reach: '', source_says: 'fully', verdict: 'stands', same_as: 0, rests_on: '', day: '', now_reads: '', ask: '', ...over });
const cutOff = () => new StructuredCallFailure('cut off', USAGE, 'truncated');

/** A provider that answers from `says`; its batches end when `ready` says so. */
function provider(says: Says, batched = true) {
  const requests: StructuredCallRequest[] = [];
  const batches: Array<{ id: string; requests: Array<{ id: string; request: StructuredCallRequest }> }> = [];
  const state = { ready: (_id: string): boolean => true };
  const collected: string[] = [];
  const cancelled: string[] = [];
  const answer = (request: StructuredCallRequest): Result => {
    const output = says[kindOf(request)]?.(request) ?? (kindOf(request) === 'read' ? { facts: [] } : kindOf(request) === 'look' ? { look_again: [] } : { checked: askedIds(request).map(id => stand(id)) });
    if (output instanceof Error) throw output;
    return { usage: USAGE, output };
  };
  const llm = {
    structuredCall: async (request: StructuredCallRequest) => { requests.push(request); return answer(request); },
    batchesFor: (model: string) => (!batched || model !== HAIKU ? null : {
      send: async (asked: ReadonlyArray<{ id: string; request: StructuredCallRequest }>): Promise<BatchTicket> => {
        const id = `batch-${batches.length + 1}`;
        batches.push({ id, requests: [...asked] });
        requests.push(...asked.map(each => each.request));
        return { batchId: id, sentAt: new Date().toISOString(), model, requests: asked.map(each => ({ id: each.id, toolName: each.request.toolName, maxTokens: each.request.maxTokens, worstUsd: 0 })) };
      },
      collect: async (ticket: BatchTicket): Promise<BatchAnswer[] | null> => {
        if (!state.ready(ticket.batchId)) return null;
        collected.push(ticket.batchId);
        return batches.find(batch => batch.id === ticket.batchId)!.requests.map(({ id, request }): BatchAnswer => {
          try { return { id, result: answer(request) } as BatchAnswer; } catch (error) { return { id, failure: error as StructuredCallFailure }; }
        });
      },
      resume: () => {}, cancel: async (ticket: BatchTicket) => { cancelled.push(ticket.batchId); }, drop: () => {},
    }),
  } as unknown as LlmClient;
  return { llm, requests, batches, state, collected, cancelled, of: (kind: 'read' | 'look' | 'check') => requests.filter(request => kindOf(request) === kind) };
}

/** An Engine that holds notes and a line of memories to check. */
function vault(opts: { told?: Record<number, number[]>; notes?: Note[]; line?: number[]; ended?: CheckResult[]; known?: Record<string, number[]>; spent?: number } = {}) {
  const notes = new Map((opts.notes ?? []).map(note => [note.id, note]));
  let line = [...(opts.line ?? [])];
  const calls: string[] = [];
  const created: string[] = [];
  const applied: Array<{ run: string; verdicts: CheckVerdict[]; dryRun: boolean }> = [];
  const told = new Map(Object.entries(opts.told ?? {}).map(([id, others]) => [Number(id), others]));
  const result = ({ memory_id, verdict, now_reads, day, read }: CheckVerdict): CheckResult => ({
    memory_id, category: 'fact', before: `memory ${memory_id}`, ...(read.told ? { told: read.told as number[] } : {}),
    outcome: verdict === 'stands' ? 'stands' : verdict === 'cannot_tell' ? 'unclear' : verdict === 'never_right' ? 'removed' : verdict === 'same_as' ? 'repeat' : now_reads ? 'changed' : 'ended',
    ...(now_reads ? { after: now_reads } : {}), ...(day ? { until: day } : {}),
  });
  const engine = {
    watchSpend: () => () => {},
    usageReport: async () => ({ data: { groups: [{ purpose: 'memory-sweep', cost_usd: opts.spent ?? 0 }], group_count: 1, totals: { cost_usd: opts.spent ?? 0 } }, warnings: [] }),
    listChangedNodes: async () => ({ nodes: [...notes.values()].map(({ id, title }) => ({ id, title, file_path: `Meetings/${title}.md`, file_mtime: Date.now() - 1000 })), truncated: false }),
    listMemoriesWithTotal: async () => ({ memories: [], total: 0 }),
    getNode: async (id: string) => {
      const note = notes.get(id);
      if (!note) throw new EngineError('NOT_FOUND', 'gone');
      return { id, title: note.title, body: note.body, fields: {}, types: ['meeting'], metadata: { content_hash: note.hash } };
    },
    createMemory: async ({ content }: { content: string }) => { created.push(content); return { operation: 'add', id: 1000 + created.length, superseded: [] }; },
    noteNight: async (state: string) => { calls.push(`night:${state}`); },
    noteReadAgain: async (id: string) => { calls.push(`read-again:${id}`); return 0; },
    knownForNotes: async (ids: string[]) => ids.filter(id => notes.has(id)).map(id => ({ node_id: id, content_hash: notes.get(id)!.hash, text: `NOTE ${id}`, known: opts.known?.[id] ?? [] })),
    markMemoriesDue: async (marks: Array<{ memory_id: number; other_id?: number }>) => { for (const { memory_id, other_id } of marks) if (other_id !== undefined) told.set(memory_id, [...(told.get(memory_id) ?? []), other_id]); const ids = marks.map(mark => mark.memory_id); calls.push(`due:${ids.join(',')}`); line = [...ids, ...line.filter(id => !ids.includes(id))]; return ids.length; },
    checkQueue: async (limit: number, exclude: number[] = []) => ({ next: line.filter(id => !exclude.includes(id)).slice(0, limit).map(id => ({ id, due: false })), due: 0, unchecked: line.length, comparedWhenSaved: false }),
    checkPackets: async (ids: number[]): Promise<CheckPacket[]> => ids.map(id => ({
      memory_id: id, read: { updated_at: 'then', source: 'read', sources: [], marks: 0, ...(told.has(id) ? { told: told.get(id) } : {}) }, text: `### ENTRY ${id}`, near: [],
      refs: { entry: { from: 'own', day: '2026-01-01', text: `memory ${id}` }, p1: { from: 'own', node_id: 'n', day: '2026-01-01', text: 'Dana runs the pilot for Acme' }, p2: { from: 'newer', node_id: 'm', day: '2026-02-01', text: 'Lee runs the pilot now' } },
    })),
    applyMemoryChecks: async (run: string, verdicts: CheckVerdict[], dryRun: boolean) => {
      applied.push({ run, verdicts, dryRun });
      if (!dryRun) line = line.filter(id => !verdicts.some(verdict => verdict.memory_id === id));
      return verdicts.map(result);
    },
    endPastMemories: async () => opts.ended ?? [],
    undoMemoryChecks: async (what: { run: string } | { ids: number[] }, _dryRun: boolean) => ('ids' in what ? what.ids : [2]).map(id => ({ memory_id: id, run: applied.find(one => !one.dryRun && one.verdicts.some(({ memory_id }) => memory_id === id))?.run ?? null, undone: true, content: `memory ${id}` })),
  };
  return { engine: engine as unknown as Engine, notes, calls, created, applied, line: () => line };
}

/** Has it take back what a run changed, each change once, as the Engine does. Returns its calls. */
function takesBackOnce(store: ReturnType<typeof vault>): unknown[] {
  const calls: unknown[] = [];
  const back = new Set<string>();
  Object.assign(store.engine, { undoMemoryChecks: async (what: { run: string } | { ids: readonly number[] }, dryRun: boolean): Promise<UndoneCheck[]> => {
    calls.push(what);
    return store.applied.filter(one => !one.dryRun).flatMap(({ run, verdicts }) => verdicts.flatMap(({ memory_id, verdict }): UndoneCheck[] => {
      const key = `${run} ${memory_id}`;
      if (verdict !== 'ended' || back.has(key) || ('run' in what ? what.run !== run : !what.ids.includes(memory_id))) return [];
      if (!dryRun) back.add(key);
      return [{ memory_id, run, undone: true, content: `memory ${memory_id}` }];
    }));
  } });
  return calls;
}

/** While `gone`, nothing the Curator asks of the Engine is answered. */
function away(store: ReturnType<typeof vault>): { gone: boolean } {
  const state = { gone: false };
  const engine = store.engine as unknown as Record<string, unknown>;
  for (const [name, method] of Object.entries(engine)) {
    if (typeof method !== 'function' || name === 'watchSpend') continue;
    engine[name] = async (...args: unknown[]) => { if (state.gone) throw new Error('fetch failed'); return (method as (...given: unknown[]) => unknown)(...args); };
  }
  return state;
}

const open: Database.Database[] = [];
function setUp(store: ReturnType<typeof vault>, model: ReturnType<typeof provider>, config: Partial<Config> = {}, db?: Database.Database) {
  if (!db) { db = new Database(':memory:'); runMigrations(db); open.push(db); }
  const settings = { ...CONFIG, ...config } as Config;
  const day = new DailyBudget(ledgerSpend({ usageReport: async () => ({ data: { groups: [], group_count: 0, totals: { cost_usd: 0 } }, warnings: [] }) } as never));
  const llm = withDailyBudget(model.llm, day, dailyBudgetPolicy(settings));
  const runBudget: RunBudgetFactory = run => createRunBudget({
    llm: model.llm, policy: dailyBudgetPolicy(settings), engine: { usageReport: async () => ({ data: { groups: [], group_count: 0, totals: { cost_usd: 0 } }, warnings: [] }) } as never, limitUsd: run.limitUsd, runRef: run.runRef, budgets: new Set<DailyBudget>(),
  });
  const running: Array<Promise<unknown>> = [];
  const deps: CoreDeps & { db: Database.Database } = {
    engine: store.engine, llm, config: settings, queue: new CurationQueue(), db, recorder: new ActionRecorder(db), runBudget, builds: new BackgroundBuilds(work => { running.push(work); }),
  };
  return { deps, db, day, done: () => Promise.all(running) };
}
/** As another process that is gone would have left it. */
const orphan = (db: Database.Database, table: 'memory_batches' | 'memory_check_runs') => { db.prepare(`UPDATE ${table} SET pid = 999999999, process_ref = 'gone'`).run(); };

const DEAR = { modelPricing: { [HAIKU]: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, [PLAIN]: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } } } as unknown as Partial<Config>;
const NOTE: Note = { id: 'n1', title: 'Pilot sync', body: 'Lee runs the pilot now. Dana moved to the Globex account.', hash: 'h1' };
const FACT = { quote: 'Lee runs the pilot now', said_by: 'the note', standing: 'settled', reach: 'the pilot', content: 'Lee Okafor runs the Acme pilot', category: 'fact', subjects: [] };
const night = async (deps: CoreDeps, wait: () => Promise<void> = async () => {}): Promise<MemoryNight> => {
  const opened = await MemoryNight.open(deps, { dryRun: false, trigger: 'scheduled' }, wait);
  if (!(opened instanceof MemoryNight)) throw new Error(`no night: ${opened}`);
  await opened.ask();
  return opened;
};
const lines = (db: Database.Database) => unjournaledEvents(db).map(event => `${event.function}/${event.kind}: ${event.detail}`);

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); for (const db of open.splice(0)) db.close(); });

describe('the night', () => {
  it('reads what changed, checks what it puts in doubt first and older memories after, and writes one line for each change', async () => {
    const store = vault({ notes: [NOTE], line: [7, 8], known: { n1: [2, 3] }, ended: [{ memory_id: 9, outcome: 'ended', category: 'fact', before: 'The trial runs', until: '2026-12-20' }] });
    const model = provider({
      read: () => ({ facts: [FACT, { ...FACT, quote: 'words that are not there', content: 'Made up' }] }),
      look: () => ({ look_again: [{ id: 2, words: 'Lee runs the pilot now' }, { id: 99, words: 'never shown' }] }),
      check: request => ({ checked: askedIds(request).map(id => (id === 2 ? stand(2, { verdict: 'part_changed', now_reads: 'Lee runs the pilot', rests_on: 'p2', day: '2026-02-01' }) : stand(id))) }),
    });
    const { deps, db } = setUp(store, model);
    await (await night(deps)).finish();
    expect(store.created).toEqual([FACT.content]);
    expect(store.calls).toEqual(expect.arrayContaining(['read-again:n1', 'due:2']));
    expect(askedIds(model.of('check')[0]!)).toEqual([2, 7, 8]);
    expect(store.line()).toEqual([]);
    expect(ledgerHash(db, 'n1')).toBe('h1');
    expect(lastSweepAt(db)).not.toBeNull();
    expect(notesToCompare(db)).toEqual([]);
    expect(memoryBatchesOut(db)).toEqual([]);
    expect(recentCheckRuns(db, 5)).toMatchObject([{ mode: 'night', stood: 2, note: null, items: [{ result: { memory_id: 9 } }, { state: 'done', result: { memory_id: 2, outcome: 'changed' } }] }]);
    const written = lines(db).join('\n');
    expect(written).toContain('memory 9 is over since 2026-12-20: "The trial runs"');
    expect(written).toContain('memory 2 now "Lee runs the pilot"; before, until 2026-02-01, "memory 2"');
    expect(written).toContain('4 memories checked: 2 left as they were, 1 brought up to date, 1 over');
  });

  it('is not opened for a dry run, or while the check is off', async () => {
    const { deps } = setUp(vault(), provider({}));
    expect(await MemoryNight.open(deps, { dryRun: true, trigger: 'cli' })).toBeNull();
    expect(await MemoryNight.open({ ...deps, config: { ...deps.config, memoryCheckEnabled: false } }, { dryRun: false, trigger: 'cli' })).toBeNull();
  });

  it('says in the journal that it is off and what waits, once and again a month later', async () => {
    vi.useFakeTimers({ now: new Date('2026-07-01T05:00:00Z') });
    const store = vault({ line: [1, 2] });
    const { deps, db } = setUp(store, provider({}), { memoryCheckEnabled: false } as Partial<Config>);
    const opened = async (over: Partial<Config> = {}, dryRun = false) => {
      expect(await MemoryNight.open({ ...deps, config: { ...deps.config, ...over } }, { dryRun, trigger: 'scheduled' })).toBeNull();
      return lines(db).length;
    };
    expect(await opened({}, true)).toBe(0);
    expect(await opened()).toBe(1);
    expect(lines(db)[0]).toMatch(/^memory-check\/action: The memory check is off, .*\(2 never checked\).*check-memories.*memoryCheckEnabled/);
    vi.setSystemTime(new Date('2026-07-30T05:00:00Z'));
    expect(await opened()).toBe(1);
    vi.setSystemTime(new Date('2026-08-01T05:00:00Z'));
    expect(await opened({ memoryCheckOffWhy: 'plain-model has no price' } as Partial<Config>)).toBe(2);
    expect(lines(db)[1]).toContain('The memory check is on but does not run: plain-model has no price.');
    // Nothing remembered, nothing to say.
    const empty = setUp(vault(), provider({}), { memoryCheckEnabled: false } as Partial<Config>);
    await MemoryNight.open(empty.deps, { dryRun: false, trigger: 'scheduled' });
    expect(lines(empty.db)).toEqual([]);
  });

  it('says at once why it does not run when it was turned on since it said it is off (#927)', async () => {
    vi.useFakeTimers({ now: new Date('2026-07-01T05:00:00Z') });
    const { deps, db } = setUp(vault({ line: [1, 2] }), provider({}), { memoryCheckEnabled: false } as Partial<Config>);
    const night = async (day: string, why?: string): Promise<number> => {
      vi.setSystemTime(new Date(`${day}T05:00:00Z`));
      await MemoryNight.open({ ...deps, config: { ...deps.config, ...(why === undefined ? {} : { memoryCheckOffWhy: why }) } }, { dryRun: false, trigger: 'scheduled' });
      return lines(db).length;
    };
    expect([await night('2026-07-01'), await night('2026-07-02')]).toEqual([1, 1]);
    expect([await night('2026-07-03', 'plain-model has no price'), await night('2026-07-04', 'plain-model has no price')]).toEqual([2, 2]);
    expect(lines(db)[1]).toMatch(/on but does not run: plain-model has no price\. .*\(2 never checked\)\.$/);
    expect(await night('2026-07-05', 'no key for its provider')).toBe(3);
    expect(await night('2026-07-06')).toBe(4);
    // And again a month after it last said so.
    expect([await night('2026-08-04'), await night('2026-08-06')]).toEqual([4, 5]);
  });

  it('leaves the closed question out of its line: it can be the words of a memory erased since (#935)', () => {
    const line = changeLine({ memory_id: 4, outcome: 'answered', category: 'fact', before: 'Dana runs the pilot', ask: 'Lee runs the pilot' });
    expect(line).toBe('memory 4 is no longer open, the notes answer it: "Dana runs the pilot"');
  });

  it('sends nothing before the chats are read, and is alone', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({});
    const { deps, db } = setUp(store, model);
    const [one, two] = await Promise.all([1, 2].map(() => MemoryNight.open(deps, { dryRun: false, trigger: 'scheduled' }, async () => {})));
    expect(model.requests).toEqual([]);
    // Nothing is merged as it is saved from here on.
    expect(store.calls).toEqual(['night:began']);
    expect(two).toBe('under way');
    await (one as MemoryNight).ask();
    expect(model.requests).toHaveLength(1);
    await (one as MemoryNight).finish();
    expect(await MemoryNight.open(deps, { dryRun: false, trigger: 'scheduled' })).toBeInstanceOf(MemoryNight);
    // One whose process is gone holds nobody up.
    orphan(db, 'memory_check_runs');
    expect(await MemoryNight.open(deps, { dryRun: false, trigger: 'scheduled' })).toBeInstanceOf(MemoryNight);
  });

  it('tells the Engine it ran only when it checked something or nothing was left to check', async () => {
    const ran = async (line: number[], says: Says) => {
      const store = vault({ line });
      await (await night(setUp(store, provider(says)).deps)).finish();
      return store.calls.includes('night:ran');
    };
    expect(await ran([1], {})).toBe(true);
    expect(await ran([], {})).toBe(true);
    expect(await ran([1], { check: () => new Error('refused') })).toBe(false);
  });

  it('loses no answers when the Engine is away or the server stops before they are used', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({ read: () => ({ facts: [FACT] }) });
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    const late = async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); };
    await (await night(deps, late)).finish();
    model.state.ready = () => true;
    const queue = store.engine.checkQueue;
    Object.assign(store.engine, { checkQueue: async () => { throw new Error('connection refused'); } });
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(memoryBatchesOut(db)).toHaveLength(1);
    Object.assign(store.engine, { checkQueue: queue });

    // The lane is busy: until it is free the batch stays on the list, and nobody else takes it.
    let free = (): void => {};
    void deps.queue.enqueue('a build', () => new Promise<void>(resolve => { free = resolve; }));
    const using = pickUpMemoryAnswers(deps, 'scheduled');
    await vi.advanceTimersByTimeAsync(10);
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(memoryBatchesOut(db)).toHaveLength(1);
    expect(store.created).toEqual([]);
    free();
    await using;
    expect(store.created).toEqual([FACT.content]);
    expect(memoryBatchesOut(db)).toEqual([]);
  });

  it('adds what late answers cost to the night they were asked in, and gives a dead batch\'s money back', async () => {
    const store = vault({ line: [1, 2] });
    const model = provider({});
    model.state.ready = () => false;
    const { deps, db, day } = setUp(store, model);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T05:00:00Z'));
    const late = async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); };
    await (await night(deps, late)).finish();
    expect(recentCheckRuns(db, 1)[0]).toMatchObject({ spent_usd: 0, note: 'the night\'s two hours were over; 1 answers were still out, and are used once they are in' });
    expect(day.reservedUsd).toBeGreaterThan(0);
    model.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(recentCheckRuns(db, 1)[0]).toMatchObject({ stood: 2, spent_usd: (USAGE.input * 0.05 + USAGE.output * 0.25) / 1e6 });
    expect(day.reservedUsd).toBeCloseTo(0, 9);

    const lost = setUp(vault({ line: [3] }), provider({}));
    vi.spyOn(lost.deps.llm, 'batchesFor').mockImplementation(model_ => { const batches = withDailyBudget(model.llm, lost.day, dailyBudgetPolicy(lost.deps.config)).batchesFor!(model_)!; return { ...batches, collect: async () => null }; });
    await (await night(lost.deps, late)).finish();
    expect(lost.day.reservedUsd).toBeGreaterThan(0);
    vi.setSystemTime(Date.now() + 4 * 86_400_000);
    await pickUpMemoryAnswers(lost.deps, 'scheduled');
    expect(memoryBatchesOut(lost.db)).toEqual([]);
    expect(lost.day.reservedUsd).toBeCloseTo(0, 9);
  });

  it('takes over from a process that still runs but has not used its batch in a day, and from none sooner', async () => {
    const model = provider({});
    model.state.ready = () => false;
    const { deps, db } = setUp(vault({ line: [1] }), model);
    vi.useFakeTimers();
    await (await night(deps, async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); })).finish();
    db.prepare("UPDATE memory_batches SET pid = ?, process_ref = 'another'").run(process.ppid);
    expect(memoryBatchesOut(db)[0]).toMatchObject({ ours: false, left: false });
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    expect(memoryBatchesOut(db)[0]).toMatchObject({ ours: false, left: true });
  });

  it('keeps what notes said but changes no memory once the check is switched off', async () => {
    const store = vault({ notes: [NOTE], line: [1], known: { n1: [] } });
    const model = provider({ read: () => ({ facts: [FACT] }), check: () => ({ checked: [stand(1, { verdict: 'ended', rests_on: 'p2' })] }) });
    model.state.ready = id => id === 'batch-1' && store.calls.includes('go on');
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    const opened = await night(deps, async () => { store.calls.push('go on'); vi.setSystemTime(Date.now() + 50 * 60_000); });
    await opened.finish();
    expect(memoryBatchesOut(db)).toHaveLength(1);
    model.state.ready = () => true;
    await pickUpMemoryAnswers({ ...deps, config: { ...deps.config, memoryCheckEnabled: false } }, 'scheduled');
    expect(memoryBatchesOut(db)).toEqual([]);
    expect(store.created).toEqual([FACT.content]);
    expect(store.applied).toEqual([]);
  });

  it('asks no more once its two hours are over, and says so', async () => {
    const store = vault({ line: [1, 2, 3, 4, 5] });
    vi.useFakeTimers();
    const { deps, db } = setUp(store, provider({ check: request => { vi.setSystemTime(Date.now() + 61 * 60_000); return { checked: askedIds(request).map(id => stand(id)) }; } }, false));
    // The sweep's other work in between takes none of it.
    const opened = await night(deps);
    vi.setSystemTime(Date.now() + 5 * 60 * 60_000);
    await opened.finish();
    expect(recentCheckRuns(db, 1)[0]).toMatchObject({ stood: 5, note: null });
    const longer = setUp(vault({ line: Array.from({ length: 40 }, (_, i) => i + 1) }), provider({ check: request => { vi.setSystemTime(Date.now() + 61 * 60_000); return { checked: askedIds(request).map(id => stand(id)) }; } }, false));
    await (await night(longer.deps)).finish();
    expect(recentCheckRuns(longer.db, 1)[0]).toMatchObject({ stood: 10, note: 'the night\'s two hours were over' });
  });

  it('counts only a night\'s own batches against the night, not those of a check someone asked for', async () => {
    const model = provider({});
    model.state.ready = id => id !== 'batch-1';
    const asked = setUp(vault({ line: Array.from({ length: 200 }, (_, i) => i + 1) }), model);
    startMemoryCheck(asked.deps, { mode: 'preview', limitUsd: 0.3, changes: 200 }, () => new Promise(() => {}));
    await vi.waitFor(() => expect(memoryBatchesOut(asked.db)).toHaveLength(1));
    asked.db.prepare("UPDATE memory_batches SET ticket = json_set(ticket, '$.usage', json('{\"project\":\"memory-check\",\"runRef\":\"x\",\"purpose\":\"memory-check-run\"}'))").run();
    const store = vault({ line: [901] });
    await (await night(setUp(store, model, {}, asked.db).deps)).finish();
    expect(store.line()).toEqual([]);
  });

  it('still names what a note puts in doubt, and checks, on a model that costs much more', async () => {
    const store = vault({ notes: [NOTE], line: [1], known: { n1: [1] } });
    const model = provider({}, false);
    const small = { input: 2_000, output: 300, cacheRead: 0, cacheWrite: 0 };
    vi.spyOn(model.llm, 'structuredCall').mockImplementation(async request => { model.requests.push(request); return { usage: small, output: kindOf(request) === 'read' ? { facts: [] } : kindOf(request) === 'look' ? { look_again: [] } : { checked: [stand(1)] } } as never; });
    await (await night(setUp(store, model, DEAR).deps)).finish();
    expect(model.of('look')[0]!.maxTokens).toBeLessThan(24_000);
    expect(store.line()).toEqual([]);
    const note = { node_id: 'n', content_hash: 'h', text: 'NOTE', known: [1] };
    expect(lookQuestion(CONFIG, HAIKU, note, 'h', 0.3, true)!.request.maxTokens).toBe(24_000);
    expect(lookQuestion({ ...CONFIG, ...DEAR } as Config, HAIKU, note, 'h', 0.15, false)!.request.maxTokens).toBe(4_000);
    expect(lookQuestion({ ...CONFIG, ...DEAR } as Config, HAIKU, note, 'h', 0.01, false)).toBeNull();
  });

  it('reads no note in part: one that could cost more than the whole night is left unread and named, and holds up no other', async () => {
    const long: Note = { id: 'n0', title: 'Long', hash: 'h0', body: `Lee runs the pilot now. ${'and so on, and so on. '.repeat(20_000)}The very end.` };
    const store = vault({ notes: [long, NOTE], line: [1], known: { n0: [1], n1: [1] } });
    const known = store.engine.knownForNotes;
    Object.assign(store.engine, { knownForNotes: async (ids: string[]) => (await known(ids)).map(note => (note.node_id === 'n0' ? { ...note, text: 'x'.repeat(400_000) } : note)) });
    const small = { input: 2_000, output: 300, cacheRead: 0, cacheWrite: 0 };
    const model = provider({}, false);
    vi.spyOn(model.llm, 'structuredCall').mockImplementation(async request => { model.requests.push(request); return { usage: small, output: kindOf(request) === 'read' ? { facts: [FACT] } : kindOf(request) === 'look' ? { look_again: [] } : { checked: [stand(1)] } } as never; });
    const { deps, db } = setUp(store, model, { ...DEAR, memorySweepCap: 10 });
    await (await night(deps)).finish();
    expect(model.of('read').map(({ user }) => user.includes('The very end'))).toEqual([false]);
    expect(store.created).toEqual([FACT.content]);
    expect(ledgerHash(db, 'n0')).toBeUndefined();
    expect(ledgerHash(db, 'n1')).toBe('h1');
    expect(recentCheckRuns(db, 1)[0]!.note).toBe('not read, since each could cost more than memoryDailyBudgetCents allows: "Long"');
    expect(model.of('look')).toHaveLength(1);
    expect(notesToCompare(db)).toEqual([]);
    expect(store.line()).toEqual([]);
  });

  it('passes over a question there is no room for tonight, and asks the shorter ones after it', async () => {
    for (const batched of [true, false]) {
      const long: Note = { ...NOTE, id: 'n0', title: 'Long', hash: 'h0', body: `Lee runs the pilot now. ${'and so on, and so on. '.repeat(batched ? 7_000 : 2_500)}` };
      const store = vault({ notes: [long, NOTE], spent: 0.14 });
      const model = provider({}, batched);
      const { deps, db } = setUp(store, model, { ...DEAR, memorySweepCap: 10 });
      const opened = await night(deps);
      expect(model.of('read').map(({ user }) => user.length < 10_000)).toEqual([true]);
      await opened.finish();
      expect([ledgerHash(db, 'n0'), ledgerHash(db, 'n1')]).toEqual([undefined, 'h1']);
    }
  });

  it('checks as many memories without batches when a note finds no room, as without that note', async () => {
    const line = Array.from({ length: 60 }, (_, i) => i + 1);
    const checked: number[] = [];
    for (const notes of [[], [{ ...NOTE, id: 'n0', title: 'Long', hash: 'h0', body: 'and so on, and so on. '.repeat(3_300) }]]) {
      const store = vault({ notes, line, spent: 0.09 });
      const model = provider({}, false);
      vi.spyOn(model.llm, 'structuredCall').mockImplementation(async request => {
        model.requests.push(request);
        const ids = [...request.user.matchAll(/### ENTRY (\d+)/g)].map(match => Number(match[1]));
        return { usage: { input: 2_000 * ids.length, output: 300 * ids.length, cacheRead: 0, cacheWrite: 0 }, output: { checked: ids.map(id => stand(id)) } } as never;
      });
      const { deps, db } = setUp(store, model, DEAR);
      await (await night(deps)).finish();
      expect(model.of('read')).toEqual([]);
      expect(ledgerHash(db, 'n0')).toBeUndefined();
      checked.push(line.length - store.line().length);
    }
    expect(checked[0]).toBeGreaterThan(5);
    expect(checked[1]).toBe(checked[0]);
  });

  it('gives the place of a note too long to read to another', async () => {
    const long = (id: string): Note => ({ id, title: id, hash: id, body: 'and so on, and so on. '.repeat(20_000) });
    const store = vault({ notes: [long('a'), long('b'), NOTE] });
    const { deps, db } = setUp(store, provider({}, false), { ...DEAR, memorySweepExtractionCap: 2 });
    await (await night(deps)).finish();
    expect(ledgerHash(db, 'n1')).toBe('h1');
  });

  it('compares a note once at each version, though its reading fails', async () => {
    const store = vault({ notes: [NOTE], known: { n1: [1] } });
    const model = provider({ read: () => new Error('refused') });
    const { deps, db } = setUp(store, model);
    for (let i = 0; i < 2; i += 1) await (await night(deps)).finish();
    expect([model.of('read').length, model.of('look').length, ledgerHash(db, 'n1')]).toEqual([2, 1, undefined]);
    store.notes.set('n1', { ...NOTE, hash: 'h2' });
    await (await night(deps)).finish();
    expect(model.of('look')).toHaveLength(2);
    // Edited while its comparison is out: that one says nothing about the new text.
    compareNote(db, 'n1', 'h3');
    noteCompared(db, 'n1', 'h2');
    expect(notesToCompare(db)).toEqual([{ node_id: 'n1', hash: 'h3' }]);
  });

  it('does not use what a note said before it was read at a later version', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({ read: () => ({ facts: [FACT] }) });
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    await (await night(deps, async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); })).finish();
    upsertLedger(db, 'n1', 'h2', new Date().toISOString());
    model.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(store.created).toEqual([]);
    expect(ledgerHash(db, 'n1')).toBe('h2');
    expect(memoryBatchesOut(db)).toEqual([]);
  });

  it('nor when that reading came while this one was being asked for, one at a time (Codex, #925)', async () => {
    const store = vault({ notes: [NOTE] });
    const { deps, db } = setUp(store, provider({
      read: () => { vi.setSystemTime(Date.now() + 1000); upsertLedger(db, 'n1', 'h2', new Date().toISOString()); vi.setSystemTime(Date.now() + 1000); return { facts: [FACT] }; },
    }, false));
    vi.useFakeTimers();
    await (await night(deps, async () => {})).finish();
    expect(store.created).toEqual([]);
    expect(ledgerHash(db, 'n1')).toBe('h2');
  });

  it('keeps a batch the provider could not be asked about, until its answers are gone', async () => {
    const store = vault({ line: [1] });
    const model = provider({});
    let error: Error | null = null;
    const batchesFor = model.llm.batchesFor!;
    model.llm.batchesFor = name => { const batches = batchesFor(name); return batches && { ...batches, collect: async ticket => { if (error) throw error; return batches.collect(ticket); } }; };
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    const send = async () => { await (await night(deps, async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); })).finish(); };
    await send();
    vi.setSystemTime(Date.now() + 4 * 86_400_000);
    error = new Error('getaddrinfo EAI_AGAIN');
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(memoryBatchesOut(db)).toHaveLength(1);
    error = null;
    model.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(store.line()).toEqual([]);

    for (const [status, days] of [[404, 4], [500, 30]] as const) {
      store.engine.checkQueue = vault({ line: [1] }).engine.checkQueue;
      model.state.ready = () => false;
      error = null;
      await send();
      vi.setSystemTime(Date.now() + days * 86_400_000);
      error = Object.assign(new Error('no'), { status });
      await pickUpMemoryAnswers(deps, 'scheduled');
      expect(memoryBatchesOut(db)).toEqual([]);
    }
  });

  it('uses an answer again when a call to the Engine was lost on the way, and lists each change once', async () => {
    const store = vault({ line: [1, 2] });
    const model = provider({ check: request => ({ checked: askedIds(request).map(id => stand(id, { verdict: 'ended', day: '2026-02-01', rests_on: 'p2' })) }) });
    const { deps, db } = setUp(store, model);
    const { applyMemoryChecks } = store.engine;
    let lost = 0;
    // The Engine made the changes; only its answer did not arrive.
    Object.assign(store.engine, { applyMemoryChecks: async (...args: Parameters<Engine['applyMemoryChecks']>) => { const made = await applyMemoryChecks(...args); if (++lost === 1) { addToCheckRun(db, args[0], 0, [{ state: 'done', result: made[0]! }]); throw new Error('socket hang up'); } return made; } });
    await (await night(deps)).finish();
    expect(lost).toBe(2);
    expect(recentCheckRuns(db, 1)[0]!.items.map(({ result }) => result.memory_id)).toEqual([1, 2]);
    expect(lines(db).filter(line => line.includes('is over'))).toHaveLength(1);

    // Lost again and again, it is a failure like any other.
    const never = setUp(vault({ line: [1] }), provider({}));
    let tried = 0;
    Object.assign(never.deps.engine, { applyMemoryChecks: async () => { tried += 1; throw new Error('socket hang up'); } });
    await (await night(never.deps)).finish();
    expect(tried).toBe(2);
    expect(memoryBatchesOut(never.db)).toEqual([]);
  });

  it('sends nothing again at once that ran out of time, and gives up after a later try (Codex, #925)', async () => {
    const store = vault({ line: [1] });
    const { deps, db } = setUp(store, provider({ check: request => ({ checked: askedIds(request).map(id => stand(id, { verdict: 'ended', day: '2026-02-01', rests_on: 'p2' })) }) }));
    const { applyMemoryChecks } = store.engine;
    let sent = 0;
    let slow = 1;
    Object.assign(store.engine, { applyMemoryChecks: async (...args: Parameters<Engine['applyMemoryChecks']>) => {
      sent += 1;
      if (sent <= slow) throw new McpError(ErrorCode.RequestTimeout, 'Request timed out');
      return applyMemoryChecks(...args);
    } });
    const tries: number[] = [];
    await (await night(deps, async () => { tries.push(sent); })).finish();
    expect(sent).toBe(2);
    expect(tries).toContain(1); // it waited before the second
    expect(recentCheckRuns(db, 1)[0]!.items).toHaveLength(1);
    expect(memoryBatchesOut(db)).toEqual([]);

    const never = setUp(vault({ line: [1] }), provider({}));
    slow = Infinity;
    sent = 0;
    Object.assign(never.deps.engine, { applyMemoryChecks: store.engine.applyMemoryChecks });
    await (await night(never.deps)).finish();
    expect(sent).toBe(2);
    expect(memoryBatchesOut(never.db)).toEqual([]);
  });

  it('keeps answers that are paid for until the Engine is back, and uses each once', async () => {
    const line = Array.from({ length: 24 }, (_, i) => i + 1);
    const store = vault({ line });
    const model = provider({});
    const { deps, db } = setUp(store, model);
    const engine = away(store);
    // It goes after the first of four answers, and comes back after the night.
    const apply = store.engine.applyMemoryChecks;
    let answered = 0;
    Object.assign(store.engine, { applyMemoryChecks: async (...args: Parameters<Engine['applyMemoryChecks']>) => { if (++answered === 2) engine.gone = true; if (engine.gone) throw new Error('fetch failed'); return apply(...args); } });
    await (await night(deps)).finish();
    expect(store.line()).toHaveLength(16);
    expect(Object.keys(memoryBatchesOut<Ask>(db)[0]!.asks)).toEqual(['q1', 'q2', 'q3']);

    // However late: an Engine that is away is no reason to give them up.
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 5 * 86_400_000);
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(memoryBatchesOut(db)).toHaveLength(1);
    engine.gone = false;
    const spent = recentCheckRuns(db, 1)[0]!.spent_usd;
    await Promise.all([pickUpMemoryAnswers(deps, 'scheduled'), pickUpMemoryAnswers(deps, 'scheduled')]);
    expect(store.line()).toEqual([]);
    expect(memoryBatchesOut(db)).toEqual([]);
    expect(store.applied.map(({ verdicts }) => verdicts.length)).toEqual([8, 8, 4, 4]);
    expect(model.requests).toHaveLength(4);
    expect(model.collected).toEqual(['batch-1']); // paid for once
    expect(recentCheckRuns(db, 1)[0]!.spent_usd).toBe(spent);
  });

  it('gives a batch up after three days only when the provider has nothing', async () => {
    const store = vault({ line: [1] });
    const model = provider({});
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    await (await night(deps, async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); })).finish();
    vi.setSystemTime(Date.now() + 5 * 86_400_000);
    const engine = away(store);
    engine.gone = true;
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(memoryBatchesOut(db)).toHaveLength(1);
    engine.gone = false;
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(memoryBatchesOut(db)).toEqual([]);
  });

  it('pays for no note twice when the Engine is away for a moment, or for more answers than it can use', async () => {
    const notes = Array.from({ length: 6 }, (_, i) => ({ ...NOTE, id: `n${i}`, title: `Note ${i}`, hash: `h${i}` }));
    const store = vault({ notes });
    const model = provider({ read: () => ({ facts: [FACT] }) }, false);
    const { deps, db } = setUp(store, model, { memorySweepCap: 20 });
    const engine = away(store);
    const create = store.engine.createMemory;
    let saves = 0;
    Object.assign(store.engine, { createMemory: async (...args: Parameters<Engine['createMemory']>) => { if (++saves === 3) engine.gone = true; if (engine.gone) throw new Error('fetch failed'); return create(...args); } });
    const opened = await night(deps);
    expect(model.of('read')).toHaveLength(3); // the third could not be used, so no fourth was asked
    engine.gone = false;
    await opened.finish();
    expect(model.of('read')).toHaveLength(6);
    expect(store.created).toHaveLength(6);
    for (const { id, hash } of notes) expect(ledgerHash(db, id)).toBe(hash);
  });

  it('has one limit for the night, midnight or not', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({});
    const { deps, db } = setUp(store, model);
    const from: string[] = [];
    // What the ledger holds for the day the night began in.
    let ledger = 0.02;
    Object.assign(store.engine, { usageReport: async ({ since }: { since: string }) => { from.push(since); return { data: { groups: [{ purpose: 'memory-sweep', cost_usd: since < '2026-12-21' ? ledger : 0 }], group_count: 1, totals: { cost_usd: ledger } }, warnings: [] }; } });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T23:50:00Z'));
    const opened = await night(deps);
    ledger = 0.05;
    vi.setSystemTime(new Date('2026-12-21T00:20:00Z'));
    await opened.finish();
    expect(new Set(from)).toEqual(new Set(['2026-12-20T00:00:00.000Z']));
    expect(recentCheckRuns(db, 1)[0]!.spent_usd).toBeGreaterThan(0);
  });

  it('counts a call that may have been billed toward its own limit only when it was the memory work\'s', async () => {
    const { db } = setUp(vault(), provider({}));
    const now = new Date().toISOString();
    budgetChargeStore(db).record(now, 0.4);
    budgetChargeStore(db, 'memory').record(now, 0.1);
    expect(budgetChargeStore(db).totalSince('2000')).toBe(0.4);
    expect(budgetChargeStore(db, 'memory').totalSince('2000')).toBe(0.1);
  });

  it('does not stop at a spent Engine key, which merges nothing at night, and tells of unread notes only when there are some', async () => {
    const store = vault({ notes: [NOTE, { ...NOTE, id: 'n2', title: 'Second', hash: 'h2' }], line: Array.from({ length: 2000 }, (_, i) => i + 1), spent: 0.2 });
    Object.assign(store.engine, { createMemory: async ({ content }: { content: string }) => { store.created.push(content); return { operation: 'add', id: 1, superseded: [], consolidationFailure: 'key limit exceeded' }; } });
    const { deps, db } = setUp(store, provider({ read: () => ({ facts: [FACT] }) }));
    await (await night(deps)).finish();
    expect(store.created).toHaveLength(2);
    expect(recentCheckRuns(db, 1)[0]!.note).toContain('the memory limit');
    const read = lines(db).find(line => line.startsWith('memory-sweep/summary'))!;
    expect(read).toContain('2 scanned, 2 written');
    expect(read).not.toContain('the memory limit');
  });

  it('follows a note that was only given links', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({ read: () => ({ facts: [FACT] }) });
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    await (await night(deps, async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); })).finish();
    // Another note with the very same text is not this one (Codex, #925).
    expect(moveBatchHash(db, 'n2', 'h1', 'elsewhere')).toBe(false);
    expect(moveBatchHash(db, 'n1', 'h1', 'linked')).toBe(true);
    expect(moveBatchHash(db, 'n1', 'h1', 'linked')).toBe(false);
    expect(memoryBatchesOut<Ask>(db)[0]!.asks).toMatchObject({ q0: { kind: 'read', hash: 'linked' } });
    model.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(ledgerHash(db, 'n1')).toBe('linked');

    // The same night's link sweep gives them while the night waits.
    const same = setUp(vault({ notes: [NOTE] }), provider({ read: () => ({ facts: [FACT] }) }));
    const opened = await night(same.deps);
    moveBatchHash(same.db, 'n2', 'h1', 'elsewhere');
    moveBatchHash(same.db, 'n1', 'h1', 'linked');
    await opened.finish();
    expect(ledgerHash(same.db, 'n1')).toBe('linked');
  });

  it('leaves answers that come too late to the next look, and the note unread until then', async () => {
    const store = vault({ notes: [NOTE], known: { n1: [2] } });
    const model = provider({ read: () => ({ facts: [FACT] }), look: () => ({ look_again: [{ id: 2, words: 'x' }] }) });
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    await (await night(deps, async () => { vi.setSystemTime(Date.now() + 60 * 60_000); })).finish();
    expect(memoryBatchesOut(db)).toHaveLength(2);
    expect(store.created).toEqual([]);
    expect(Date.parse(lastSweepAt(db)!)).toBeLessThan(Date.now() - 60 * 60_000);

    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(memoryBatchesOut(db)).toHaveLength(2); // still not in

    // The next night asks neither question again.
    const asked = model.requests.length;
    await (await night(deps, async () => { vi.setSystemTime(Date.now() + 60 * 60_000); })).finish();
    expect(model.requests.length).toBe(asked);

    model.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'scheduled');
    expect(store.created).toEqual([FACT.content]);
    expect(store.calls).toContain('due:2');
    expect(ledgerHash(db, 'n1')).toBe('h1');
    expect(memoryBatchesOut(db)).toEqual([]);
    expect(notesToCompare(db)).toEqual([]);
  });

  it('uses the answers a stopped process was waiting for, once', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({ read: () => ({ facts: [FACT] }) });
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    vi.useFakeTimers();
    await (await night(deps, async () => { vi.setSystemTime(Date.now() + 3 * 60 * 60_000); })).finish();
    db.prepare("UPDATE memory_batches SET pid = 999999999, process_ref = 'gone'").run();
    model.state.ready = () => true;
    const later = setUp(store, model, {}, db);
    await Promise.all([pickUpMemoryAnswers(later.deps, 'scheduled'), pickUpMemoryAnswers(later.deps, 'scheduled')]);
    expect(store.created).toEqual([FACT.content]);
  });

  it('does not save what a note said once the note is gone', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({ read: () => ({ facts: [FACT] }) });
    const { deps } = setUp(store, model);
    const opened = await night(deps);
    store.notes.delete('n1');
    await opened.finish();
    expect(store.created).toEqual([]);
  });

  it('stays within the night\'s limit, the reading first', async () => {
    const many = Array.from({ length: 2000 }, (_, i) => i + 1);
    const store = vault({ notes: [NOTE], line: many, spent: 0.1 });
    const model = provider({});
    const { deps, db } = setUp(store, model);
    await (await night(deps)).finish();
    const price = catalogPricing(deps.config)(HAIKU)!;
    const paid = model.requests.length * (USAGE.input * price.input + USAGE.output * price.output) / 1e6 / 2;
    expect(kindOf(model.requests[0]!)).toBe('read');
    expect(store.line().length).toBeGreaterThan(0);
    expect(paid).toBeLessThanOrEqual(0.2);
    expect(paid).toBeGreaterThan(0.15);
    expect(recentCheckRuns(db, 1)[0]!.note).toContain('the memory limit');
    expect(recentCheckRuns(db, 1)[0]!.spent_usd).toBeCloseTo(paid, 6);

    const full = setUp(vault({ notes: [NOTE], line: many, spent: 0.3 }), provider({}));
    await (await night(full.deps)).finish();
    expect(ledgerHash(full.db, 'n1')).toBeUndefined();
    expect(recentCheckRuns(full.db, 1)[0]).toMatchObject({ stood: 0 });
  });

  it('asks one question after another where the model takes no batches, and stops when it keeps failing', async () => {
    const store = vault({ notes: [NOTE], line: [1, 2, 3], known: { n1: [3] } });
    const model = provider({ read: () => ({ facts: [FACT] }) }, false);
    const { deps, db } = setUp(store, model);
    await (await night(deps)).finish();
    expect(store.created).toEqual([FACT.content]);
    expect(store.line()).toEqual([]);

    const line = Array.from({ length: 300 }, (_, i) => i + 1);
    const broken = provider({ check: () => new Error('no key') }, false);
    const failing = setUp(vault({ line }), broken);
    await (await night(failing.deps)).finish();
    expect(broken.requests).toHaveLength(5);
    expect(recentCheckRuns(failing.db, 1)[0]!.note).toContain('the last 5 answers failed (no key)');
    expect(db).toBeDefined();
  });

  it('asks again about each memory alone when their shared answer was cut off, and lets one cut off alone be', async () => {
    const store = vault({ line: [1, 2, 3] });
    const model = provider({ check: request => (askedIds(request).length > 1 || askedIds(request)[0] === 2 ? cutOff() : { checked: [stand(askedIds(request)[0]!)] }) });
    const { deps, db } = setUp(store, model);
    await (await night(deps)).finish();
    expect(model.of('check').map(askedIds)).toEqual([[1, 2, 3], [1], [2], [3]]);
    expect(store.line()).toEqual([]);
    expect(store.applied.flatMap(({ verdicts }) => verdicts).find(({ memory_id }) => memory_id === 2)).toMatchObject({ verdict: 'cannot_tell' });
    expect(recentCheckRuns(db, 1)[0]!.stood).toBe(3);
  });

  it('keeps two memories apart that were found to be different before', async () => {
    // Merged by the older comparison and both live again: someone brought one back.
    for (const [before, now] of [['brought_back', 'stands'], ['distinct', 'stands'], ['duplicate', 'stands'], ['contradiction', 'stands'], ['handed_on', 'same_as']] as const) {
      const store = vault({ line: [1, 5] });
      const model = provider({ check: () => ({ checked: [stand(1, { verdict: 'same_as', same_as: 5 })] }) });
      const { deps, db } = setUp(store, model);
      recordVerdict(db, 1, 5, before);
      await (await night(deps)).finish();
      expect([before, store.applied[0]!.verdicts[0]!.verdict]).toEqual([before, now]);
    }
  });

  it('settles a pair the older comparison left open once it has judged a memory of it, not when it cannot tell or only proposes', async () => {
    for (const [verdict, mode, left] of [['stands', 'night', 'checked'], ['ended', 'night', 'checked'], ['cannot_tell', 'night', 'handed_on'], ['ended', 'preview', 'handed_on']] as const) {
      const store = vault({ line: [1], told: { 1: [5] } });
      takesBackOnce(store);
      const { deps, db, done } = setUp(store, provider({ check: () => ({ checked: [stand(1, { verdict, ...(verdict === 'ended' ? { day: '2026-02-01', rests_on: 'p2' } : {}) })] }) }));
      recordVerdict(db, 1, 5, 'handed_on');
      if (mode === 'night') await (await night(deps)).finish();
      else { startMemoryCheck(deps, { mode, limitUsd: 0.3, changes: 50 }); await done(); }
      expect([verdict, mode, ledgerVerdict(db, 1, 5)!.verdict]).toEqual([verdict, mode, left]);
      if (mode !== 'preview') continue;
      const run = recentCheckRuns(db, 1)[0]!.run_ref;
      await applyMemoryCheck(deps, run, []);
      expect(ledgerVerdict(db, 1, 5)!.verdict).toBe('checked');
      await undoMemoryCheck(deps, { run }, false);
      expect(ledgerVerdict(db, 1, 5)!.verdict).toBe('handed_on');
    }
  });

  it('says so and changes nothing when the Engine can not be reached', async () => {
    const store = vault({ notes: [NOTE], line: [1] });
    Object.assign(store.engine, { endPastMemories: async () => { throw new Error('connection refused'); }, checkQueue: async () => { throw new Error('connection refused'); } });
    const { deps, db } = setUp(store, provider({}));
    await (await night(deps)).finish();
    expect(recentCheckRuns(db, 1)[0]).toMatchObject({ stood: 0, items: [], note: expect.stringContaining('connection refused') });
    expect(recentCheckRuns(db, 1)[0]!.finished_at).not.toBeNull();
    expect(lastSweepAt(db)).toBeNull();
  });

  it('stops waiting when the server stops', async () => {
    const store = vault({ notes: [NOTE] });
    const model = provider({});
    model.state.ready = () => false;
    const { deps, db } = setUp(store, model);
    let stopping = false;
    const wait = vi.fn(async () => { stopping = true; });
    await (await night({ ...deps, stopping: () => stopping }, wait)).finish();
    expect(wait).toHaveBeenCalledTimes(1);
    expect(memoryBatchesOut(db)).toHaveLength(1);
  });
});

describe('a check someone asks for', () => {
  const store = () => vault({ line: [1, 2, 3, 4] });
  const model = () => provider({ check: request => ({ checked: askedIds(request).map(id => (id === 1 ? stand(1) : stand(id, { verdict: 'ended', day: '2026-02-01', rests_on: 'p2' }))) }) });

  it('keeps the changes for a decision, then makes all but the ones left out, and takes them back', async () => {
    const kept = store();
    const { deps, db, done } = setUp(kept, model(), { memoryCheckEnabled: false } as Partial<Config>);
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50 });
    expect(viewMemoryCheck(deps, run)).toMatchObject({ status: 'running' });
    expect(() => startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 50 })).toThrow(/already running/);
    await done();
    expect(viewMemoryCheck(deps, run)).toMatchObject({ status: 'done', checked: 4, stand: 1, proposed: 3, changed: 0, changes: [{ state: 'proposed', memory_id: 2, before: 'memory 2' }, {}, {}] });
    expect(kept.line()).toEqual([2, 3, 4]); // only the one that stands is done with
    expect(lines(db)).toEqual([]); // nothing changed, so the journal has nothing to tell

    // The night leaves them alone until then.
    const again = model();
    await (await night(setUp(kept, again, {}, db).deps)).finish();
    expect(again.requests).toEqual([]);

    await expect(applyMemoryCheck(deps, run, [77])).rejects.toThrow('77');
    const [first, second] = await Promise.allSettled([applyMemoryCheck(deps, run, [3]), applyMemoryCheck(deps, run, [])]);
    expect(second.status).toBe('rejected');
    expect(first).toMatchObject({ status: 'fulfilled', value: { applied: [{ result: { memory_id: 2 } }, { result: { memory_id: 4 } }], declined: [3], skipped: [] } });
    // The one left out goes first, before another change could touch it.
    expect(kept.applied.at(-1)!.verdicts.map(({ memory_id, verdict, turned_down }) => [memory_id, verdict, turned_down])).toEqual([[3, 'cannot_tell', true], [2, 'ended', undefined], [4, 'ended', undefined]]);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 2, declined: 1, proposed: 0 });
    await expect(applyMemoryCheck(deps, run, [])).rejects.toThrow('waits for a decision');

    await undoMemoryCheck(deps, { run }, true);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 2 });
    await undoMemoryCheck(deps, { run }, false);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 1, undone: 1 });
  });

  it('takes up the pairs the older comparison left unsettled, unless memories are named', async () => {
    for (const [ids, verdict] of [[undefined, 'checked'], [[2], 'kept_both']] as const) {
      const kept = store();
      Object.assign(kept.engine, { listMemoriesWithTotal: async () => ({ memories: [1, 4].map(id => ({ id, content: `memory ${id}` })), total: 2 }) });
      const { deps, db, done } = setUp(kept, model());
      recordVerdict(db, 1, 4, 'kept_both');
      startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50, ...(ids ? { ids: [...ids] } : {}) });
      await done();
      expect(ledgerVerdict(db, 1, 4)!.verdict).toBe(verdict);
      expect(kept.calls.filter(call => call.startsWith('due:'))).toEqual(ids ? [] : ['due:1,4']);
    }
  });

  it('changes at once when asked to, for the named memories only', async () => {
    const kept = store();
    const { deps, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 50, ids: [2, 1] });
    await done();
    expect(kept.line()).toEqual([3, 4]);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 1, stand: 1, proposed: 0 });
    expect(await memoryCheckStatus(deps)).toMatchObject({ nightly: true, nightly_limit_usd: 0.3, model: HAIKU, runs: [{ run_id: run, mode: 'run', changed: 1 }] });
  });

  it('makes no more changes than it was allowed, and keeps the rest for a decision', async () => {
    const kept = vault({ line: Array.from({ length: 24 }, (_, i) => i + 2) });
    const { deps, db, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 5 });
    await done();
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 8, proposed: 7, note: 'stopped at 5 changes; 7 more wait for a decision' });
    await applyMemoryCheck(deps, run, [10]);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 14, declined: 1, proposed: 0 });
    expect(lines(db).filter(line => line.includes('is over'))).toHaveLength(14);
  });

  it('is decided on, and taken back, in the lane, after what is under way there (Codex, #925)', async () => {
    const kept = store();
    const { deps, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50 });
    await done();
    const order: string[] = [];
    const { applyMemoryChecks, undoMemoryChecks } = kept.engine;
    Object.assign(kept.engine, {
      applyMemoryChecks: async (...args: Parameters<Engine['applyMemoryChecks']>) => { order.push('changed'); return applyMemoryChecks(...args); },
      undoMemoryChecks: async (...args: Parameters<Engine['undoMemoryChecks']>) => { order.push('undone'); return undoMemoryChecks(...args); },
    });
    const busy = async (then: () => Promise<unknown>) => {
      let free = () => {};
      const other = deps.queue.enqueue('a wiki build', async () => { await new Promise<void>(resolve => { free = resolve; }); order.push('built'); });
      const mine = then();
      await new Promise(resolve => { setTimeout(resolve, 10); });
      free();
      await Promise.all([other, mine]);
    };
    await busy(() => applyMemoryCheck(deps, run, []));
    await busy(() => undoMemoryCheck(deps, { run }, false));
    expect(order).toEqual(['built', 'changed', 'built', 'undone']);
  });

  it('is decided on only once all of it is in', async () => {
    const slow = model();
    slow.state.ready = () => false;
    const { deps, db, done } = setUp(store(), slow);
    let stopping = false;
    const { run_ref: run } = startMemoryCheck({ ...deps, stopping: () => stopping }, { mode: 'preview', limitUsd: 0.3, changes: 50 }, async () => { stopping = true; });
    await expect(applyMemoryCheck(deps, run, [])).rejects.toThrow('still going');
    await done();
    addToCheckRun(db, run, 0, [{ state: 'proposed', result: { memory_id: 50, outcome: 'ended', category: 'fact', before: 'x' }, verdict: { memory_id: 50, read: {}, verdict: 'ended', source_says: 'fully' } }]);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ status: 'done', answers_out: true });
    await expect(applyMemoryCheck(deps, run, [])).rejects.toThrow('waits for answers');
    slow.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'on-demand');
    expect((await applyMemoryCheck(deps, run, [])).applied).toHaveLength(4);
  });

  it('waits with a decision for the last answer, and with taking back for the last change', async () => {
    const slow = model();
    slow.state.ready = () => false;
    const kept = store();
    const { deps, db, done } = setUp(kept, slow);
    let stopping = false;
    const { run_ref: run } = startMemoryCheck({ ...deps, stopping: () => stopping }, { mode: 'preview', limitUsd: 0.3, changes: 50 }, async () => { stopping = true; });
    await done();
    slow.state.ready = () => true;
    const apply = kept.engine.applyMemoryChecks;
    const said: string[] = [];
    let deciding = false;
    const tried = async (what: () => Promise<unknown>) => { said.push(await what().then(() => 'let through', (error: { code?: string }) => error.code ?? 'failed')); };
    Object.assign(kept.engine, { applyMemoryChecks: async (...args: Parameters<Engine['applyMemoryChecks']>) => { await tried(() => (deciding ? undoMemoryCheck(deps, { run }, false) : applyMemoryCheck(deps, run, []))); return apply(...args); } });
    await pickUpMemoryAnswers(deps, 'on-demand');
    expect(said[0]).toBe('IN_PROGRESS');
    said.length = 0;
    deciding = true;
    await applyMemoryCheck(deps, run, []);
    expect(new Set(said)).toEqual(new Set(['IN_PROGRESS']));
    expect(checkRun(db, run)!.undone_at).toBeNull();
  });

  it('counts answers that are still out at their most for the day, and at their price once they are in', async () => {
    const slow = model();
    slow.state.ready = () => false;
    const { deps, db, done } = setUp(store(), slow);
    let stopping = false;
    const { run_ref: run } = startMemoryCheck({ ...deps, stopping: () => stopping }, { mode: 'preview', limitUsd: 0.3, changes: 50 }, async () => { stopping = true; });
    await done();
    const [{ ticket }] = memoryBatchesOut<Ask>(db) as [ReturnType<typeof memoryBatchesOut<Ask>>[number]];
    expect(mostItCosts(ticket)).toBeGreaterThan(0);
    expect(checkRun(db, run)!.spent_usd).toBe(0);
    expect(checksSpentSince(db, '2000')).toBeCloseTo(mostItCosts(ticket), 9);
    slow.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'on-demand');
    expect(checkRun(db, run)!.spent_usd).toBeCloseTo((USAGE.input * 0.05 + USAGE.output * 0.25) / 1e6, 9);
    expect(checksSpentSince(db, '2000')).toBe(checkRun(db, run)!.spent_usd);
  });

  it('asks about no memory another check has asked about meanwhile', async () => {
    const kept = vault({ line: Array.from({ length: 200 }, (_, i) => i + 1) });
    const quick = model();
    const { deps, db, done } = setUp(kept, quick);
    const collect = kept.engine.checkQueue;
    let rounds = 0;
    // The night asks about the last ones once this check has begun.
    Object.assign(kept.engine, { checkQueue: async (...args: Parameters<Engine['checkQueue']>) => {
      if (args[0] > 1 && ++rounds === 1) keepMemoryBatch<Ask>(db, { runRef: 'night', ticket: { batchId: 'theirs', sentAt: new Date().toISOString(), model: HAIKU, requests: [] }, asks: { q0: { kind: 'check', memories: Array.from({ length: 50 }, (_, i) => ({ id: 151 + i, read: {}, refs: {} })) } } });
      return collect(...args);
    } });
    startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 200 });
    await done();
    expect(rounds).toBeGreaterThan(1);
    const ids = quick.of('check').flatMap(askedIds);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.max(...ids)).toBeLessThanOrEqual(150);
  });

  it('stops when it is taken back, uses no later answer, and undoes the one that was being used', async () => {
    const kept = store();
    const slow = model();
    slow.state.ready = () => false;
    const { deps, db, done } = setUp(kept, slow);
    let run = '';
    ({ run_ref: run } = startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 50 }, async () => { await undoMemoryCheck(deps, { run }, false); }));
    await done();
    expect(viewMemoryCheck(deps, run)).toMatchObject({ status: 'done', note: 'it was undone while it ran', undone_at: expect.any(String) });
    slow.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'on-demand');
    expect(kept.applied).toEqual([]);
    expect(kept.line()).toEqual([1, 2, 3, 4]);

    let taken: Promise<UndoneCheck[]> | undefined;
    const vaulted = store();
    const calls = takesBackOnce(vaulted);
    const racing = setUp(vaulted, model());
    const { applyMemoryChecks } = racing.deps.engine;
    Object.assign(racing.deps.engine, {
      applyMemoryChecks: async (...args: Parameters<typeof applyMemoryChecks>) => { const results = await applyMemoryChecks(...args); taken ??= undoMemoryCheck(racing.deps, { run: args[0] }, false); return results; },
    });
    const { run_ref: raced } = startMemoryCheck(racing.deps, { mode: 'run', limitUsd: 0.3, changes: 50 });
    await racing.done();
    // Taken back as the change landed; the user's own undo finds nothing left, and tells what was.
    expect((await taken)!.map(({ memory_id, undone }) => [memory_id, undone])).toEqual([[2, true], [3, true], [4, true]]);
    expect(calls).toHaveLength(2);
    expect(viewMemoryCheck(racing.deps, raced)).toMatchObject({ changed: 0, undone: 3, undone_at: expect.any(String) });
    expect(viewMemoryCheck(racing.deps, raced)).not.toHaveProperty('undo_waiting');
    expect(lines(racing.db).filter(line => /is over|memory check undone/.test(line))).toEqual([expect.stringContaining('3 changes of the memory check undone')]);
    expect(await undoMemoryCheck(racing.deps, { run: raced }, false)).toEqual([]);
    expect(db).toBeDefined();
  });

  it('takes a run back after a restart, or once the Engine answers again', async () => {
    const kept = store();
    takesBackOnce(kept);
    const state = away(kept);
    const { deps, db, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 50 });
    await done();
    state.gone = true;
    await expect(undoMemoryCheck(deps, { run }, false)).rejects.toThrow('fetch failed');
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 3, undone: 0, undo_waiting: true });
    await expect(finishUndos(deps)).rejects.toThrow('fetch failed');
    state.gone = false;
    await finishUndos(deps);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 0, undone: 3 });
    expect(undosToDo(db)).toEqual([]);
  });

  it('shows what an undo took back whose answer was lost, and makes nothing on a check that was taken back', async () => {
    const kept = store();
    takesBackOnce(kept);
    const { deps, db, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 50 });
    await done();
    const { undoMemoryChecks } = kept.engine;
    const answers: UndoneCheck[][] = [];
    const lossy = (lost: boolean) => Object.assign(deps.engine, { undoMemoryChecks: async (...args: Parameters<Engine['undoMemoryChecks']>) => {
      // As the Engine does: asked again it tells what it did the first time.
      const now = [...await undoMemoryChecks(...args), ...answers.flat()];
      if (!lost) return now;
      answers.push(now);
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out');
    } });
    lossy(true);
    await expect(undoMemoryCheck(deps, { ids: [2] }, false)).rejects.toThrow('timed out');
    lossy(false);
    expect(await undoMemoryCheck(deps, { ids: [2] }, false)).toMatchObject([{ memory_id: 2, run }]);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 2, undone: 1 });
    await undoMemoryCheck(deps, { ids: [3] }, false);
    answers.length = 0;
    lossy(true);
    await expect(undoMemoryCheck(deps, { run }, false)).rejects.toThrow('timed out');
    lossy(false);
    await expect(applyMemoryCheck(deps, run, [])).rejects.toThrow('taken back');
    await finishUndos(deps);
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 0, undone: 3 });
    expect(viewMemoryCheck(deps, run)).not.toHaveProperty('undo_waiting');
    expect(await undoMemoryCheck(deps, { run }, false)).toEqual([]);
    expect(lines(db).filter(line => line.includes('undone'))).toHaveLength(3);
  });

  it('leaves what a check proposed that was taken back to the next one', async () => {
    const kept = store();
    takesBackOnce(kept);
    const { deps, db, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50 });
    await done();
    const asks = async () => { const again = model(); await (await night(setUp(kept, again, {}, db).deps)).finish(); return again.requests.length; };
    expect(await asks()).toBe(0); // they wait for a decision
    await undoMemoryCheck(deps, { run }, false);
    expect(await asks()).toBeGreaterThan(0);
  });

  it('takes back a change made by a first try whose answer was lost, when the user now leaves it out', async () => {
    const kept = store();
    takesBackOnce(kept);
    const { deps, db, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50 });
    await done();
    const { applyMemoryChecks } = deps.engine;
    const lost: CheckResult[] = [];
    Object.assign(deps.engine, { applyMemoryChecks: async (...args: Parameters<typeof applyMemoryChecks>) => {
      // As the Engine does, a change of this run is told again whatever is sent for it.
      if (lost.length > 0) return args[1].map(({ memory_id }) => lost.find(result => result.memory_id === memory_id)!);
      lost.push(...await applyMemoryChecks(...args));
      throw new McpError(ErrorCode.RequestTimeout, 'Request timed out');
    } });
    await expect(applyMemoryCheck(deps, run, [])).rejects.toThrow('timed out');
    expect(await applyMemoryCheck(deps, run, [3])).toMatchObject({ applied: [{ result: { memory_id: 2 } }, { result: { memory_id: 4 } }], declined: [3], skipped: [] });
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 2, declined: 1 });
    expect(lines(db).filter(line => line.includes('memory 3'))).toEqual([]);
  });

  it('ends nothing on a night that was taken back before it came to that (Codex, #925)', async () => {
    const kept = store();
    const { deps, db } = setUp(kept, model());
    const ends = vi.fn(async (): Promise<CheckResult[]> => [{ memory_id: 9, outcome: 'ended', category: 'fact', before: 'memory 9' }]);
    Object.assign(deps.engine, {
      endPastMemories: ends,
      noteNight: async (state: string) => { if (state === 'began') await undoMemoryCheck(deps, { run: recentCheckRuns(db, 1)[0]!.run_ref }, false); },
    });
    await (await night(deps)).finish();
    expect(recentCheckRuns(db, 1)[0]!.undone_at).not.toBeNull();
    expect(ends).not.toHaveBeenCalled();
  });

  it('asks nothing more once it is taken back, and has the provider stop on what is out', async () => {
    const line = Array.from({ length: 60 }, (_, i) => i + 1);
    const single = model();
    const plain = setUp(vault({ line }), single, { memoryCheckModel: PLAIN } as Partial<Config>);
    let run = '';
    const call = single.llm.structuredCall.bind(single.llm);
    single.llm.structuredCall = async request => { if (single.requests.length === 1) await undoMemoryCheck(plain.deps, { run }, false); return call(request); };
    ({ run_ref: run } = startMemoryCheck(plain.deps, { mode: 'run', limitUsd: 2, changes: 50 }));
    await plain.done();
    expect(single.requests).toHaveLength(2);
    expect(viewMemoryCheck(plain.deps, run)).toMatchObject({ status: 'done', note: 'it was undone while it ran' });

    const slow = model();
    slow.state.ready = () => false;
    const batched = setUp(store(), slow);
    ({ run_ref: run } = startMemoryCheck(batched.deps, { mode: 'run', limitUsd: 0.3, changes: 50 }, async () => { await undoMemoryCheck(batched.deps, { run }, false); }));
    await batched.done();
    expect(slow.cancelled).toEqual(['batch-1']);
    // Its answers are still asked for: what was done by then is paid for.
    expect(memoryBatchesOut(batched.db)).toHaveLength(1);

    // With the provider's key gone there is no one to tell, and it is taken back all the same.
    batched.deps.llm.batchesFor = () => { throw new MissingProviderKeyError('anthropic', HAIKU); };
    expect(await undoMemoryCheck(batched.deps, { run }, false)).toMatchObject([{ undone: true }]);
  });

  it('looks at no more memories than its number of changes should take', async () => {
    const line = Array.from({ length: 200 }, (_, i) => i + 2);
    const many = model();
    const batched = setUp(vault({ line }), many);
    startMemoryCheck(batched.deps, { mode: 'preview', limitUsd: 5, changes: 3 });
    await batched.done();
    expect(many.requests.flatMap(askedIds)).toHaveLength(9);
    const single = model();
    const plain = setUp(vault({ line }), single, { memoryCheckModel: PLAIN } as Partial<Config>);
    const { run_ref: run } = startMemoryCheck(plain.deps, { mode: 'preview', limitUsd: 5, changes: 3 });
    await plain.done();
    expect(single.requests).toHaveLength(1);
    expect(viewMemoryCheck(plain.deps, run)).toMatchObject({ status: 'done', proposed: 5, note: null });
    // Memories that stand count for nothing: it goes on until it has found its changes or the line is empty.
    const right = provider({});
    const all = setUp(vault({ line: line.slice(0, 30) }), right);
    startMemoryCheck(all.deps, { mode: 'preview', limitUsd: 5, changes: 3 });
    await all.done();
    expect(right.requests.flatMap(askedIds)).toHaveLength(30);
  });

  it('ends when the answers are a day late, and leaves them to be picked up', async () => {
    const slow = model();
    slow.state.ready = () => false;
    const { deps, db, done } = setUp(store(), slow);
    vi.useFakeTimers();
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50 }, async () => { vi.setSystemTime(Date.now() + 9 * 60 * 60_000); });
    await done();
    expect(viewMemoryCheck(deps, run)).toMatchObject({ status: 'done', answers_out: true, note: 'some answers were still out after a day; they are used once they are in' });
    slow.state.ready = () => true;
    await pickUpMemoryAnswers(deps, 'on-demand');
    expect(viewMemoryCheck(deps, run)).toMatchObject({ answers_out: false, proposed: 3 });
    expect(memoryBatchesOut(db)).toEqual([]);
  });

  it('takes off its list a change that is needed no more', async () => {
    const kept = store();
    const { deps, done } = setUp(kept, model());
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50 });
    await done();
    const { applyMemoryChecks } = deps.engine;
    Object.assign(deps.engine, { applyMemoryChecks: async (...args: Parameters<typeof applyMemoryChecks>) => (await applyMemoryChecks(...args)).map(result => (result.memory_id === 2 ? { ...result, outcome: 'unclear' as const } : result)) });
    expect(await applyMemoryCheck(deps, run, [])).toMatchObject({ skipped: [{ memory_id: 2, why: 'it needs no change any more' }], applied: [{}, {}] });
    expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 2, proposed: 0 });
  });

  it('takes a change turned down for the user\'s word, and keeps apart what it would have merged', async () => {
    const kept = vault({ line: [1, 2, 3, 4] });
    const merges = provider({ check: request => ({ checked: askedIds(request).map(id => stand(id, id === 4 ? { verdict: 'ended', day: '2026-02-01', rests_on: 'p2' } : { verdict: 'same_as', same_as: id + 10 })) }) });
    const { applyMemoryChecks } = kept.engine;
    // 1 is asked about, the others are repeats, or over.
    Object.assign(kept.engine, { applyMemoryChecks: async (...args: Parameters<typeof applyMemoryChecks>) => (await applyMemoryChecks(...args)).map(result => (
      result.memory_id === 1 && result.outcome === 'repeat' ? { ...result, outcome: 'asked' as const } : result.outcome === 'repeat' ? { ...result, now_id: result.memory_id + 10 } : result)) });
    const undos: unknown[] = [];
    const { undoMemoryChecks } = kept.engine;
    Object.assign(kept.engine, { undoMemoryChecks: async (...args: Parameters<typeof undoMemoryChecks>) => { undos.push(args[0]); return undoMemoryChecks(...args); } });
    const { deps, db, done } = setUp(kept, merges);
    const { run_ref: run } = startMemoryCheck(deps, { mode: 'preview', limitUsd: 0.3, changes: 50 });
    await done();
    expect(await applyMemoryCheck(deps, run, [1, 2])).toMatchObject({ declined: [1, 2] });
    // That they don't want a question settles nothing.
    expect(kept.applied.at(-1)!.verdicts.map(({ memory_id, turned_down }) => [memory_id, turned_down])).toEqual([[1, undefined], [2, true], [3, undefined], [4, undefined]]);
    expect([ledgerVerdict(db, 1, 11), ledgerVerdict(db, 12, 2)?.verdict, ledgerVerdict(db, 3, 13)]).toEqual([undefined, 'brought_back', undefined]);
    await undoMemoryCheck(deps, { ids: [3, 4] }, true);
    expect(ledgerVerdict(db, 3, 13)).toBeUndefined();
    await undoMemoryCheck(deps, { ids: [3, 4] }, false);
    expect(ledgerVerdict(db, 13, 3)).toMatchObject({ verdict: 'brought_back' });
    await undoMemoryCheck(deps, { run }, false);
    expect(undos).toEqual([{ ids: [3, 4] }, { ids: [3, 4], turned_down: true }, { run }]);
    // The other way round it is the same merge.
    const { checkPackets } = kept.engine;
    Object.assign(kept.engine, { checkPackets: async (ids: number[]) => (await checkPackets(ids)).map(packet => ({ ...packet, refs: { ...packet.refs, '#3': { from: 'other', memory_id: 3, day: null, text: 'memory 3' } } })) });
    const reverse = setUp(kept, provider({ check: request => ({ checked: askedIds(request).map(id => stand(id, { verdict: 'same_as', same_as: 3 })) }) }), {}, db);
    startMemoryCheck(reverse.deps, { mode: 'run', limitUsd: 0.3, changes: 50, ids: [13] });
    await reverse.done();
    expect(kept.applied.at(-1)!.verdicts).toMatchObject([{ memory_id: 13, verdict: 'stands' }]);
  });

  it('shows what single memories were given back in the runs that had changed them, and knows a run that never was', async () => {
    const kept = store();
    const { deps, db, done } = setUp(kept, model());
    const runs = [startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 50, ids: [2] }).run_ref];
    await done();
    runs.push(startMemoryCheck(deps, { mode: 'run', limitUsd: 0.3, changes: 50, ids: [3] }).run_ref);
    await done();
    Object.assign(deps.engine, { undoMemoryChecks: async () => [{ memory_id: 2, run: runs[0], undone: true, content: 'a' }, { memory_id: 3, run: runs[1], undone: true, content: 'b' }, { memory_id: 4, run: null, undone: false, content: 'c', why: 'changed again since' }] });
    await undoMemoryCheck(deps, { ids: [2, 3, 4] }, false);
    for (const run of runs) expect(viewMemoryCheck(deps, run)).toMatchObject({ changed: 0, undone: 1 });
    expect(unjournaledEvents(db).find(({ action }) => action === 'memory-check-undone')).toMatchObject({ target: '2, 3', detail: '2 changes of the memory check undone; 1 left as it is, changed since' });
    Object.assign(deps.engine, { undoMemoryChecks: async () => [] });
    await expect(undoMemoryCheck(deps, { run: 'never' }, false)).rejects.toThrow('No memory check has that run_id');
  });

  it('refuses without a price or past the day\'s ceiling, and tells a run that was cut off', async () => {
    const { deps, db } = setUp(store(), model(), { runDailyBudgetCents: 50 } as Partial<Config>);
    const start = (over: Partial<Config> = {}) => () => startMemoryCheck({ ...deps, config: { ...deps.config, ...over } }, { mode: 'preview', limitUsd: 0.3, changes: 5 });
    expect(start({ memoryCheckModel: 'unknown' })).toThrow(/no price/);
    expect(start({ llmKeys: { keys: { openrouter: 'x' } } } as unknown as Partial<Config>)).toThrow(/no key for anthropic/);
    expect(start({ modelPricing: { [HAIKU]: { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 } } } as unknown as Partial<Config>)).toThrow(/could cost \$/);
    startCheckRun(db, { runRef: 'cut', mode: 'preview', limitUsd: 0.3 });
    expect(viewMemoryCheck(deps, 'cut')).toMatchObject({ status: 'running' });
    // Only the server that started it works on it, whatever runs under its process number since.
    db.prepare("UPDATE memory_check_runs SET process_ref = 'gone'").run();
    expect(viewMemoryCheck(deps, 'cut')).toMatchObject({ status: 'interrupted' });
    orphan(db, 'memory_check_runs');
    expect(start()).toThrow(/at most \$0\.20/); // the cut-off run may have spent all of its limit
    expect(viewMemoryCheck(deps, 'cut')).toMatchObject({ status: 'interrupted', spent_usd: 0, spent_at_most_usd: 0.3 });
    finishCheckRun(db, 'cut', 0, null);
    // Another job that is going may spend all it was given too.
    insertOnDemandRun(db, { id: 'r', job: 'fill-fields', request: {}, counts: {}, limitUsd: 0.25, model: 'm', provider: null, trigger: 'cli', notes: 1, createdAt: new Date().toISOString(), owner: { host: 'elsewhere', pid: 1 } });
    expect(start()).toThrow(/at most \$0\.25/);
    expect(() => viewMemoryCheck(deps, 'none')).toThrow(/No memory check/);
  });
});

describe('the check-memories tool', () => {
  const call = async (deps: CoreDeps, args: Record<string, unknown>, scopes = ['curate:trigger']) => {
    const result = await makeCheckMemoriesHandler(deps)({ action: 'status', ...args } as never, { authInfo: { scopes } });
    return JSON.parse(result.content[0]!.text) as { ok: boolean; error?: { code: string; message: string } } & Record<string, unknown>;
  };

  it('takes a preview from its start to its changes and back', async () => {
    const store = vault({ line: [1, 2] });
    const model = provider({ check: request => ({ checked: askedIds(request).map(id => (id === 2 ? stand(2, { verdict: 'ended', day: '2026-02-01', rests_on: 'p2' }) : stand(id))) }) });
    const { deps, done } = setUp(store, model);
    const started = await call(deps, { action: 'preview' });
    expect(started).toMatchObject({ ok: true, started: true, status: 'running', limit_usd: 0.3 });
    const run_id = started['run_id'];
    await done();
    expect(await call(deps, { run_id })).toMatchObject({ ok: true, status: 'done', proposed: 1, changes: [{ memory_id: 2, state: 'proposed' }] });
    expect(await call(deps, { action: 'apply', run_id })).toMatchObject({ ok: true, changed: 1, declined: [], skipped: [], next: expect.stringContaining('status') });
    expect(await call(deps, { action: 'undo', run_id })).toMatchObject({ ok: true, dry_run: true, undone: 1, memories: [{ memory_id: 2 }], left_alone: [] });
    expect(await call(deps, { action: 'undo', memory_ids: [2], dry_run: false })).toMatchObject({ ok: true, dry_run: false });
    expect(await call(deps, {})).toMatchObject({ ok: true, runs: [{ run_id }] });
  });

  it('names a memory that still stands in the place of one taken back (#1021)', async () => {
    const store = vault();
    const replacement_stays = { memory_id: 9, content: 'Dana reports to Lee' };
    Object.assign(store.engine, { undoMemoryChecks: async (): Promise<UndoneCheck[]> => [{ memory_id: 2, run: null, undone: true, content: 'Dana reports to Sam', replacement_stays }, { memory_id: 3, run: null, undone: true, content: 'c' }] });
    const { deps } = setUp(store, provider({}));
    expect((await call(deps, { action: 'undo', memory_ids: [2, 3] }))['memories']).toEqual([{ memory_id: 2, content: 'Dana reports to Sam', replacement_stays }, { memory_id: 3, content: 'c' }]);
  });

  it('says what an action takes', async () => {
    const { deps } = setUp(vault(), provider({}));
    const refused = async (args: Record<string, unknown>) => (await call(deps, args)).error;
    expect(await refused({ action: 'apply' })).toMatchObject({ code: 'INVALID_PARAMS' });
    expect(await refused({ action: 'undo' })).toMatchObject({ code: 'INVALID_PARAMS' });
    expect(await refused({ action: 'undo', run_id: 'x', memory_ids: [1] })).toMatchObject({ code: 'INVALID_PARAMS' });
    expect((await refused({ action: 'preview', dry_run: false }))!.message).toContain('not dry_run');
    expect(await refused({ run_id: 'x' })).toMatchObject({ code: 'NOT_FOUND' });
    expect((await call(deps, {}, ['curate:read'])).ok).toBe(false);
  });
});

describe('questions and answers', () => {
  const refs = { entry: { from: 'own' as const, day: null, text: 'Dana runs it' }, p1: { from: 'own' as const, day: null, text: 'Dana runs the pilot for Acme' }, p2: { from: 'newer' as const, day: null, text: 'Lee runs it' }, '#214': { from: 'owner' as const, memory_id: 214, day: null, text: 'no' } };
  const ask: Extract<Ask, { kind: 'check' }> = { kind: 'check', memories: [1, 2, 3, 4, 5].map(id => ({ id, read: { id }, refs })) };

  it('reads a verdict with the passage it rests on', () => {
    const said = verdictsFrom({ checked: [
      stand(1, { quote: 'Dana runs the pilot', said_by: 'Dana', reach: 'Acme', now_reads: 'Dana runs the Acme pilot' }),
      stand(2, { now_reads: 'Dana runs it today', day: 'last week' }),
      stand(3, { verdict: 'part_changed', rests_on: '[p2]', day: '2026-02-01', now_reads: 'Lee runs it', ask: 'Who runs it?' }),
      stand(4, { verdict: 'same_as', same_as: 214, rests_on: '214', quote: 'not in the source' }),
      stand(5, { verdict: 'sort of' }), stand(77), stand(1, { verdict: 'ended' }),
    ] }, ask);
    expect(said).toEqual([
      { memory_id: 1, read: { id: 1 }, verdict: 'stands', source_says: 'fully', now_reads: 'Dana runs the Acme pilot', rests_on: refs.p1, details: { quote: 'Dana runs the pilot', said_by: 'Dana', reach: 'Acme', standing: 'settled' } },
      { memory_id: 2, read: { id: 2 }, verdict: 'stands', source_says: 'fully', now_reads: 'Dana runs it today', rests_on: refs.entry },
      { memory_id: 3, read: { id: 3 }, verdict: 'part_changed', source_says: 'fully', now_reads: 'Lee runs it', day: '2026-02-01', ask: 'Who runs it?', rests_on: refs.p2 },
      { memory_id: 4, read: { id: 4 }, verdict: 'same_as', source_says: 'fully', same_as: 214, rests_on: refs['#214'] },
    ]);
    // One it was not shown, or that is not the one it says it goes by, is no repeat (Codex, #925).
    const sameAs = (same_as: number, rests_on = '') => verdictsFrom({ checked: [stand(4, { verdict: 'same_as', same_as, rests_on })] }, ask)[0]!.same_as;
    expect([sameAs(9), sameAs(5, '#214'), sameAs(5), sameAs(214), sameAs(214, 'p1')]).toEqual([undefined, undefined, 5, 214, 214]);
    for (const nothing of [null, 'x', {}, { checked: 'x' }, { checked: [null, 3] }]) expect(verdictsFrom(nothing, ask)).toEqual([]);
  });

  it('reads the memories a note puts in doubt, each once and only ones it was shown', () => {
    expect(looksFrom({ look_again: [{ id: 2, words: ' why ' }, { id: 2, words: 'again' }, { id: 4 }, { id: 8, words: 'x' }] }, { kind: 'look', node_id: 'n', hash: 'h', known: [2, 4] }))
      .toEqual([{ memory_id: 2, why: 'why', note_id: 'n' }, { memory_id: 4, why: 'a new note bears on it', note_id: 'n' }]);
  });

  it('puts as many memories in a request as its size and the limit allow', () => {
    const packets = Array.from({ length: 20 }, (_, i): CheckPacket => ({ memory_id: i, read: {}, refs: {}, near: [], text: `### ENTRY ${i} ${'é'.repeat(i === 0 ? 60_000 : 6_000)}` }));
    const questions = checkQuestions(CONFIG, HAIKU, packets, 8);
    expect(questions.map(({ ask: { ...asked } }) => (asked as typeof ask).memories.length)).toEqual([1, 6, 6, 6, 1]);
    const ordinary = questions[1]!.request;
    expect(ordinary).toMatchObject({ model: HAIKU, effort: 'high', toolName: 'record_checks', maxTokens: 38_000 });
    expect(Buffer.byteLength(JSON.stringify(ordinary))).toBeLessThan(95_000);
    expect(memoriesPerRequest(CONFIG, HAIKU, 0.3, true)).toBe(8);
    const dear = { ...CONFIG, modelPricing: { dear: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 } } } as unknown as Config;
    expect(memoriesPerRequest(dear, 'dear', 0.3, false)).toBe(1);
    expect(worstCaseCallUsd(ordinary, catalogPricing(CONFIG)(HAIKU)!) / 2).toBeLessThan(0.02);
  });
});
