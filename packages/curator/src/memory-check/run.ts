import { randomUUID } from 'node:crypto';
import type { CoreDeps } from '../core.js';
import {
  checkRun, checkRunGoing, finishCheckRun, markCheckRunUndone, markUndoDone, undosToDo, memoryBatchesOut, recentCheckRuns, saveCheckSpend, startCheckRun, updateCheckItems,
  type CheckItem, type CheckMode, type CheckRun,
} from '../db/memory-check.js';
import { handOnUnsettledPairs, keepApart, pairsChecked } from '../db/reconcile.js';
import type { CheckResult, UndoneCheck } from '../engine.js';
import { jobModel } from '../job-model.js';
import { NoteSweep } from '../memory-sweep.js';
import { overCeiling, runCeiling } from '../on-demand/ceiling.js';
import { OnDemandError, missingKey, releaseAbandonedRuns } from '../on-demand/run.js';
import { providerForModel } from '../llm/provider-for-model.js';
import { checkSummary } from './night.js';
import { memoriesPerRequest, mostACheckCosts, type Ask } from './questions.js';
import { catalogPricing } from '../pricing.js';
import { CHANGES, CheckWork, ENOUGH, UNDONE, cancelChecks, memoriesWaitedFor, pickUpMemoryAnswers, recordChanges, showUndone, takeRunBack, type CheckDeps } from './work.js';

export const CHECK_LIMITS = { defaultLimitUsd: 0.3, maxLimitUsd: 5, defaultChanges: 50, maxChanges: 200, maxIds: 200, shown: 50 } as const;
const BUILD_KEY = 'memory-check';
const POLL_MS = 30_000;
/** Memories asked about at a time for each change still to be found. */
const LOOKS_PER_CHANGE = 3;

export interface CheckRequest {
  mode: Exclude<CheckMode, 'night'>;
  limitUsd: number;
  /** Stops asking once it has found this many changes; a `run` makes no more than these, and one answer's worth. */
  changes: number;
  /** Only these memories; the ones next in line without it. */
  ids?: readonly number[];
}

function databaseOf(deps: CoreDeps): CheckDeps {
  if (!deps.db) throw new OnDemandError('NOT_ELIGIBLE', 'Checking memories needs the Curator database.');
  return { ...deps, db: deps.db };
}

/** Starts a check in the background: `preview` keeps the changes it would make for a decision, `run` makes them. */
export function startMemoryCheck(deps: CoreDeps, request: CheckRequest, wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); })): CheckRun {
  const checked = databaseOf(deps);
  const { db } = checked;
  const { builds, runBudget } = deps;
  if (!builds || !runBudget) throw new OnDemandError('NOT_ELIGIBLE', 'Memories are checked on request by the Curator server only.');
  if (builds.get(BUILD_KEY)) throw new OnDemandError('IN_PROGRESS', 'A memory check is already running. Follow it with action "status".');
  releaseAbandonedRuns(db);
  const over = overCeiling(runCeiling(deps), request.limitUsd);
  if (over !== null) throw new OnDemandError('RUN_CEILING', over);
  const model = jobModel(deps.config, 'memoryCheckModel');
  if (catalogPricing(deps.config)(model) === null) {
    throw new OnDemandError('MODEL_UNPRICED', `The model ${model} has no price, so a limit cannot be kept. Add pricing to its Settings/Models note.`);
  }
  const provider = providerForModel(deps.config.modelProviders)(model);
  const noKey = missingKey(deps, model, provider, 'memoryCheckModel');
  if (noKey !== null) throw new OnDemandError('NO_PROVIDER_KEY', `A check cannot start: ${noKey}`);
  const least = mostACheckCosts(deps.config, model, 1, provider === 'anthropic');
  if (least > request.limitUsd) throw new OnDemandError('INVALID_PARAMS', `limit_usd: checking one memory on ${model} could cost $${least.toFixed(2)}.`);
  const runRef = randomUUID();
  startCheckRun(db, { runRef, mode: request.mode, limitUsd: request.limitUsd, changes: request.changes });
  builds.start(BUILD_KEY, 'memory check', null, async () => {
    const budget = runBudget({ limitUsd: request.limitUsd, runRef });
    const run = { runRef, mode: request.mode, trigger: 'on-demand' as const };
    const work = new CheckWork(checked, run, budget.llm, new NoteSweep(checked, db, false, runRef, false), () => {
      const now = checkRun(db, runRef);
      return now?.undone_at != null ? UNDONE : (now?.items.length ?? 0) >= request.changes ? ENOUGH : null;
    });
    let note: string | null = null;
    let heldUsd = 0;
    try {
      await pickUpMemoryAnswers(checked, run.trigger);
      if (!request.ids) await handOnUnsettledPairs(db, deps.engine).catch((error: unknown) => { console.warn('[curator] memory check: the pairs left unsettled before were not put in line', error); });
      note = await goOn(checked, work, request, budget, wait, runRef);
    } catch (error) {
      note = error instanceof Error ? error.message : String(error);
    } finally {
      heldUsd = work.heldUsd;
      work.close();
      const waits = checkRun(db, runRef)?.items.filter(({ state }) => state === 'proposed').length ?? 0;
      if (request.mode === 'run' && waits > 0) note = [`stopped at ${request.changes} changes; ${waits} more ${waits === 1 ? 'waits' : 'wait'} for a decision`, note].filter(one => one !== null).join('; ');
      finishCheckRun(db, runRef, await budget.spentUsd().then(usd => Math.max(0, usd - heldUsd), () => request.limitUsd), note);
      budget.release();
      const done = checkRun(db, runRef);
      if (done) {
        deps.recorder?.summaryWithContext({ ...run, fn: 'memory-check' }, `Asked for: ${checkSummary(done)}${request.mode === 'preview' && waits > 0 ? '; nothing changed yet, it waits for a decision' : ''}`,
          { stood: done.stood, changes: done.items.length, spentUsd: done.spent_usd }, request.mode === 'preview');
      }
    }
  });
  return checkRun(db, runRef)!;
}

async function goOn(deps: CheckDeps, work: CheckWork, { limitUsd, changes, ids }: CheckRequest, budget: { llm: CheckDeps['llm']; spentUsd: () => Promise<number> },
  wait: (ms: number) => Promise<void>, runRef: string): Promise<string | null> {
  const model = jobModel(deps.config, 'memoryCheckModel');
  const perRequest = memoriesPerRequest(deps.config, model, limitUsd, (budget.llm.batchesFor?.(model) ?? null) !== null);
  const next = async (limit: number, asked: number[]): Promise<number[]> => (ids
    ? ids.filter(id => !asked.includes(id)).slice(0, limit)
    : (await deps.engine.checkQueue(limit, [...new Set([...memoriesWaitedFor(deps.db), ...asked])])).next.map(({ id }) => id));
  let stop: string | null = null;
  while (!deps.stopping?.()) {
    const run = checkRun(deps.db, runRef);
    if (run?.undone_at != null) return UNDONE;
    if (work.allOverdue) return 'some answers were still out after a day; they are used once they are in';
    let sent = 0;
    const spentUsd = await budget.spentUsd();
    // Answers still out are added when they are in.
    saveCheckSpend(deps.db, runRef, spentUsd - work.heldUsd);
    // No more at a time than those changes should take: someone who wants a small sample does not pay for a large one.
    const most = (changes - (run?.items.length ?? 0)) * LOOKS_PER_CHANGE - work.asks.flatMap(ask => (ask.kind === 'check' ? ask.memories : [])).length;
    if (most > 0) ({ sent, stop } = await work.checkNext(model, perRequest, limitUsd - spentUsd, next, Math.min(most, 200)));
    if (stop === ENOUGH) stop = null;
    const { used, out } = await work.collect();
    if (out > 0) await wait(POLL_MS); else if (used === 0 && (sent === 0 || stop !== null)) return stop;
  }
  return 'the server stopped; answers that were still out are used once they are in';
}

export interface Decided { applied: CheckItem[]; declined: number[]; skipped: Array<{ memory_id: number; why: string }> }

/** Whether turning this down says that the memory is right as it reads. Turning a question down, or the answer to one, does not. */
const changesIt = ({ outcome }: CheckResult): boolean => CHANGES.has(outcome) && outcome !== 'asked' && outcome !== 'answered';

/** The user turned these changes down, so two memories one of them would have merged stay two. */
const keepTurnedDownApart = (db: CheckDeps['db'], results: readonly CheckResult[]): void => {
  for (const { memory_id, outcome, now_id } of results) if (outcome === 'repeat' && now_id !== undefined) keepApart(db, memory_id, now_id);
};

/**
 * Makes the changes a preview proposed, all but `except`: those memories stay as they are, and what they
 * say is the user's word from then on (owner, 2026-12-27), so no later check changes them: at most it asks.
 * One that changed since the preview is skipped.
 */
export async function applyMemoryCheck(deps: CoreDeps, runRef: string, except: readonly number[]): Promise<Decided> {
  const checked = databaseOf(deps);
  const { db, engine, recorder } = checked;
  if (deciding.has(runRef)) throw new OnDemandError('IN_PROGRESS', 'The changes of this run are being made already.');
  const open = (): CheckItem[] => {
    const run = runNamed(db, runRef);
    // Its undo may still be waiting, and would take back what is made now.
    if (run.undone_at !== null) throw new OnDemandError('NOTHING_TO_DO', 'This check was taken back. Start another preview.');
    // What it still finds would be proposed after the user has seen the list and decided.
    if (checkRunGoing(run) || answersOut(db, runRef)) throw new OnDemandError('IN_PROGRESS', 'This check is still going, or waits for answers. Decide once its status is done and answers_out is false.');
    const proposed = run.items.filter(({ state }) => state === 'proposed');
    const unknown = except.filter(id => !proposed.some(({ result }) => result.memory_id === id));
    if (unknown.length > 0) throw new OnDemandError('INVALID_PARAMS', `No change is proposed for ${unknown.join(', ')} in this run.`);
    if (proposed.length === 0) throw new OnDemandError('NOTHING_TO_DO', 'No change of this run waits for a decision.');
    return proposed;
  };
  // Refused at once, not after a wait for the lane; what waits is read again there.
  open();
  deciding.add(runRef);
  try {
    return await deps.queue.enqueue('memory check decision', async () => {
      // Those left out first: a change made before could touch one of them, which would then read as changed since.
      const proposed = open().sort((a, b) => Number(except.includes(b.result.memory_id)) - Number(except.includes(a.result.memory_id)));
      const decided: Decided = { applied: [], declined: [], skipped: [] };
      for (let at = 0; at < proposed.length; at += 100) {
        const verdicts = proposed.slice(at, at + 100).map(({ result, verdict }) => (except.includes(result.memory_id)
          // Of a question no more is said: that the memory stands would answer it for them.
          ? { memory_id: result.memory_id, read: verdict!.read, verdict: 'cannot_tell' as const, source_says: 'fully' as const, ...(changesIt(result) ? { turned_down: true as const } : {}) } : verdict!));
        const now = new Map<number, CheckItem | null>();
        const proposal = (id: number): CheckResult => proposed.find(item => item.result.memory_id === id)!.result;
        // Left out now, but made by an earlier try whose answer was lost.
        const madeBefore: CheckResult[] = [];
        for (const result of await engine.applyMemoryChecks(runRef, verdicts, false)) {
          const id = result.memory_id;
          if (except.includes(id) && CHANGES.has(result.outcome)) madeBefore.push(result);
          else if (result.outcome === 'skipped' || (!except.includes(id) && !CHANGES.has(result.outcome))) { decided.skipped.push({ memory_id: id, why: result.why ?? 'it needs no change any more' }); now.set(id, null); }
          else if (except.includes(id)) { decided.declined.push(id); now.set(id, { state: 'declined', result: proposal(id) }); }
          else { const item: CheckItem = { state: 'done', result }; decided.applied.push(item); now.set(id, item); }
        }
        const back = madeBefore.length === 0 ? [] : await engine.undoMemoryChecks({ run: runRef, ids: madeBefore.map(({ memory_id }) => memory_id), turned_down: true }, false);
        for (const result of madeBefore) {
          const id = result.memory_id;
          if (back.some(one => one.undone && one.memory_id === id)) { decided.declined.push(id); now.set(id, { state: 'declined', result: proposal(id) }); }
          else { decided.skipped.push({ memory_id: id, why: 'it was changed before you left it out, and could not be taken back' }); now.set(id, { state: 'done', result }); }
        }
        updateCheckItems(db, runRef, now);
        keepTurnedDownApart(db, [...now.values()].flatMap(item => (item?.state === 'declined' ? [item.result] : [])));
        const made = [...now.values()].flatMap(item => (item?.state === 'done' ? [item.result] : []));
        pairsChecked(db, made);
        const record = async (): Promise<void> => { recordChanges(checked, made); };
        await (recorder ? recorder.withContext({ runRef, trigger: 'on-demand', fn: 'memory-check' }, record) : record());
      }
      return decided;
    });
  } finally {
    deciding.delete(runRef);
  }
}
const deciding = new Set<string>();

/** Takes back what a run changed, or what the check last did to some memories: what those say is the user's word from then on. */
export async function undoMemoryCheck(deps: CoreDeps, what: { run: string } | { ids: readonly number[] }, dryRun: boolean): Promise<UndoneCheck[]> {
  const { db } = databaseOf(deps);
  if (!dryRun && ('run' in what ? deciding.has(what.run) : deciding.size > 0)) throw new OnDemandError('IN_PROGRESS', 'The changes of a run are being made. Take them back once that has answered.');
  const before = 'run' in what ? (checkRun(db, what.run)?.items ?? []).flatMap(({ state, result }) => (state === 'undone' ? [result.memory_id] : [])) : [];
  if (!dryRun && 'run' in what) { markCheckRunUndone(db, what.run); await cancelChecks(databaseOf(deps), what.run); }
  if (!('run' in what)) {
    if (dryRun) return deps.engine.undoMemoryChecks(what, true);
    const all = await deps.queue.enqueue('memory check undo', () => deps.engine.undoMemoryChecks({ ...what, turned_down: true }, false));
    showUndone(databaseOf(deps), all, `undo-${randomUUID()}`);
    keepTurnedDownApart(db, all.flatMap(({ memory_id, run, undone }) => (!undone || run === null ? [] : (checkRun(db, run)?.items ?? []).filter(({ result }) => result.memory_id === memory_id).map(({ result }) => result))));
    return all;
  }
  if (dryRun) return deps.engine.undoMemoryChecks(what, true);
  const all = (await deps.queue.enqueue('memory check undo', () => finishUndo(databaseOf(deps), what.run))).filter(({ memory_id, undone }) => !undone || !before.includes(memory_id));
  // The runs the Engine knows and this Curator does not are those whose list here is gone.
  if (all.length === 0) runNamed(db, what.run);
  // An answer that was being used as they asked has been taken back by then, and the rest of the run with it.
  const told = new Set([...before, ...all.map(({ memory_id }) => memory_id)]);
  return [...all, ...(checkRun(db, what.run)?.items ?? []).filter(({ state, result }) => state === 'undone' && !told.has(result.memory_id)).map(({ result }) => ({ memory_id: result.memory_id, run: what.run, undone: true, content: result.before }))];
}

async function finishUndo(deps: CheckDeps, runRef: string): Promise<UndoneCheck[]> {
  const all = await takeRunBack(deps, runRef);
  markUndoDone(deps.db, runRef);
  return all;
}

/** Does the undos that a stopped server, or an Engine that did not answer, left to do. */
export async function finishUndos(deps: CoreDeps): Promise<void> {
  const checked = databaseOf(deps);
  for (const runRef of undosToDo(checked.db)) {
    await deps.queue.enqueue('memory check undo', async () => { if (undosToDo(checked.db).includes(runRef)) await finishUndo(checked, runRef); });
  }
}

const answersOut = (db: CheckDeps['db'], runRef: string): boolean => memoryBatchesOut<Ask>(db).some(row => row.runRef === runRef);

function runNamed(db: CheckDeps['db'], runRef: string): CheckRun {
  const run = checkRun(db, runRef);
  if (!run) throw new OnDemandError('NOT_FOUND', 'No memory check has that run_id.');
  return run;
}

/** A run as the tool shows it, with `CHECK_LIMITS.shown` of its changes from `offset`. */
export function viewMemoryCheck(deps: CoreDeps, runRef: string, offset = 0): Record<string, unknown> {
  const { db } = databaseOf(deps);
  const run = runNamed(db, runRef);
  const count = (state: CheckItem['state']): number => run.items.filter(item => item.state === state).length;
  const status = run.finished_at !== null ? 'done' : checkRunGoing(run) ? 'running' : 'interrupted';
  return {
    run_id: run.run_ref, mode: run.mode, status, started_at: run.started_at, finished_at: run.finished_at, ...(run.undone_at === null ? {} : { undone_at: run.undone_at, ...(run.undo_done_at === null ? { undo_waiting: true } : {}) }),
    limit_usd: run.limit_usd, spent_usd: run.spent_usd,
    // The last figure saved: what was being asked when it was cut off is not in it.
    ...(status === 'interrupted' ? { spent_at_most_usd: Math.max(run.limit_usd, run.spent_usd) } : {}),
    note: run.note, answers_out: answersOut(db, runRef),
    checked: run.stood + run.items.length, stand: run.stood, changed: count('done'), proposed: count('proposed'), declined: count('declined'), undone: count('undone'),
    changes: run.items.slice(offset, offset + CHECK_LIMITS.shown).map(({ state, result }) => ({ state, ...result })),
    ...(run.items.length > offset + CHECK_LIMITS.shown ? { next_offset: offset + CHECK_LIMITS.shown } : {}),
  };
}

export async function memoryCheckStatus(deps: CoreDeps): Promise<Record<string, unknown>> {
  const { db, engine, config } = databaseOf(deps);
  const { due, unchecked } = await engine.checkQueue(1);
  return {
    nightly: config.memoryCheckEnabled === true, ...(config.memoryCheckOffWhy === undefined ? {} : { nightly_off_because: config.memoryCheckOffWhy }), nightly_limit_usd: (config.memoryDailyBudgetCents ?? 30) / 100, model: jobModel(config, 'memoryCheckModel'),
    in_line: due, never_checked: unchecked,
    runs: recentCheckRuns(db, 10).map(run => { const { changes: _changes, next_offset: _next, ...view } = viewMemoryCheck(deps, run.run_ref); return view; }),
  };
}
