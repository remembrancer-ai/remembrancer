import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { batchCostUsd, budgetRefusalDetail, isBudgetRefusal, isTooDear } from '../budget.js';
import type { CoreDeps } from '../core.js';
import {
  ENDED_MS, addCheckSpend, addToCheckRun, adoptMemoryBatch, answerUsed, checkRun, dropMemoryBatch, keepAnswers, keepMemoryBatch, memoryBatchesOut, mostItCosts,
  nextAnswer, noteCompared, undecidedMemories, updateCheckItems, type CheckItem, type CheckMode, type KeptAnswer, type MemoryBatchRow,
} from '../db/memory-check.js';
import { ledgerHash, readSince } from '../db/memory-sweep.js';
import { BROUGHT_BACK, ledgerVerdict, pairsChecked, pairsUnchecked } from '../db/reconcile.js';
import type { JournalFunction } from '../db/journal.js';
import type { RunTrigger } from '../db/runs.js';
import { EngineError, isRequestTimeout, type CheckResult, type CheckVerdict, type UndoneCheck } from '../engine.js';
import { StructuredCallFailure, type BatchAnswer, type LlmBatches, type LlmClient } from '../llm/types.js';
import { jobModel } from '../job-model.js';
import { NoteSweep, noteFactsFrom } from '../memory-sweep.js';
import { catalogPricing } from '../pricing.js';
import { checkQuestions, looksFrom, mostACheckCosts, verdictsFrom, type Ask, type Question } from './questions.js';

export type CheckDeps = Pick<CoreDeps, 'engine' | 'llm' | 'config' | 'queue' | 'usage' | 'recorder' | 'runBudget' | 'stopping'> & { db: Database.Database };

export interface CheckRunRef { readonly runRef: string; readonly mode: CheckMode; readonly trigger: RunTrigger }

/** Memories read by the Engine in one call: each takes it about half a second. */
const PACKETS_PER_CALL = 20;
/** A batch the provider has no answers to is given up after this. */
const GIVE_UP_MS = 3 * 86_400_000;
/** One it could not be asked about waits longer: it keeps answers for 29 days. */
const ANSWERS_KEPT_MS = 29 * 86_400_000;

/** This many answers in a row that failed end a check's asking: the rest would fail the same way. */
const FAILURES_IN_A_ROW = 5;

/** Why a night asks no more. */
export const NIGHT_OVER = 'the night\'s two hours were over';
export const UNDONE = 'it was undone while it ran';
/** Why a check someone asked for asks no more: it found the changes it was to find. */
export const ENOUGH = 'enough';

/** What came of asking: how many went out, those that did not, and why. */
interface Asked { sent: number; left: Question[]; stop: string | null }

/** Batches some check in this process is already waiting for, or using the answers of. */
const waitedFor = new Set<string>();

const warn = (what: string, error: unknown): void => console.warn(`[curator] memory check: ${what}`, error instanceof Error ? error.message : error);

/**
 * One check's questions and answers. Questions go out together where the provider takes batches, at half
 * the price, else one by one. What is asked is kept in the database, and so is its answer until it is
 * used: one that comes too late for this check, or while the Engine is away, is used by a later one
 * (`pickUpMemoryAnswers`) and not paid for again. (Stopped in the second between the provider taking a
 * batch and its row being written, the batch is paid for and lost: accepted, since sending it again at the
 * next start would cost more than it saves.)
 */
export class CheckWork {
  private readonly out = new Map<string, { batches: LlmBatches | null; row: MemoryBatchRow<Ask> }>();
  /** Memories this check has asked about. */
  private readonly asked = new Set<number>();
  private waiting: Question[] = [];
  private failures = 0;
  /** Why nothing more is asked, whatever room is left. */
  private halted: string | null = null;
  /** There was nothing to check. */
  lineEmpty = false;

  constructor(private readonly deps: CheckDeps, private readonly run: CheckRunRef, private readonly llm: LlmClient, private readonly notes: NoteSweep,
    /** Why not one more may be asked, looked at before each. */
    private readonly over: () => string | null = () => null) {}

  /** What is asked and not used yet. */
  get asks(): Ask[] {
    return [...this.out.values()].flatMap(({ row }) => Object.values(row.asks));
  }

  /** Whether all that is out should have been answered by now: the provider ends every batch within a day. */
  get allOverdue(): boolean {
    return this.out.size > 0 && [...this.out.values()].every(({ row }) => !row.answers && Date.now() - Date.parse(row.ticket.sentAt) > ENDED_MS);
  }

  /** The most the answers still out can cost: what is held for them. */
  get heldUsd(): number {
    return [...this.out.values()].reduce((sum, { row }) => sum + (row.answers ? 0 : mostItCosts(row.ticket)), 0);
  }

  /** Asks the questions, all to one model, the first ones first. One the money left does not allow is passed over: a shorter one can still fit. */
  async ask(questions: readonly Question[]): Promise<Asked> {
    const none = (stop: string | null): Asked => ({ sent: 0, left: [...questions], stop });
    const over = (): string | null => (this.deps.stopping?.() ? 'the server is shutting down' : this.over());
    const [first] = questions;
    if (!first || this.halted !== null) return none(this.halted);
    // An answer that could not be used comes first: the Engine was away, and what is asked now would wait too.
    if ([...this.out.values()].some(({ row }) => row.answers)) return none(null);
    const tooLate = over();
    if (tooLate !== null) return none(tooLate);
    const { model } = first.request;
    const usage = usageOf(this.run, first.ask.kind);
    const attributed = <T>(work: () => Promise<T>): Promise<T> => (this.deps.usage ? this.deps.usage.withContext(usage, work) : work());
    const batches = this.llm.batchesFor?.(model) ?? null;
    if (batches) {
      const named = questions.map((question, i) => ({ id: `q${i}`, ...question }));
      try {
        const ticket = await attributed(() => batches.send(named.map(({ id, request }) => ({ id, request }))));
        const sent = new Set(ticket.requests.map(({ id }) => id));
        const row = { runRef: this.run.runRef, ticket, asks: Object.fromEntries(named.filter(({ id }) => sent.has(id)).map(({ id, ask }) => [id, ask])) };
        waitedFor.add(ticket.batchId);
        this.out.set(ticket.batchId, { batches, row });
        keepMemoryBatch(this.deps.db, row);
        return { sent: sent.size, left: questions.filter((_, i) => !sent.has(`q${i}`)), stop: null };
      } catch (error) {
        if (isBudgetRefusal(error)) return none(budgetRefusalDetail(error));
        warn('could not send', error);
        this.halted = `the questions could not be sent (${error instanceof Error ? error.message : String(error)})`;
        return none(this.halted);
      }
    }
    const passed: Question[] = [];
    let sent = 0;
    let refusal: string | null = null;
    for (const [i, question] of questions.entries()) {
      const { ask, request } = question;
      const ends = (stop: string | null, next = i + 1): Asked => ({ sent, left: [...passed, ...questions.slice(next)], stop });
      const why = over();
      if (why !== null) return ends(why, i);
      let answer: KeptAnswer;
      try {
        answer = { output: (await attributed(() => this.llm.structuredCall(request))).output };
      } catch (error) {
        if (isBudgetRefusal(error)) {
          refusal ??= budgetRefusalDetail(error);
          if (!isTooDear(error)) return ends(refusal, i);
          passed.push(question);
          continue;
        }
        answer = failed(error);
      }
      sent += 1;
      const row = { runRef: this.run.runRef, ticket: { batchId: `one-${randomUUID()}`, sentAt: new Date().toISOString(), model, requests: [] }, asks: { q: ask }, answers: { q: answer } };
      waitedFor.add(row.ticket.batchId);
      keepMemoryBatch(this.deps.db, row);
      this.out.set(row.ticket.batchId, { batches: null, row });
      this.count([answer]);
      try {
        await this.collectOne(row.ticket.batchId);
      } catch (error) {
        warn('could not use an answer yet', error);
        return ends(null);
      }
      if (this.halted !== null) return ends(this.halted);
    }
    return { sent, left: passed, stop: refusal };
  }

  /**
   * Asks about the next memories in line, as many as `room` dollars allow and no more than `most`: how many
   * questions went out, and why no more did.
   */
  async checkNext(model: string, perRequest: number, room: number, next: (limit: number, exclude: number[]) => Promise<number[]>, most = 200): Promise<{ sent: number; stop: string | null }> {
    const cost = mostACheckCosts(this.deps.config, model, perRequest, (this.llm.batchesFor?.(model) ?? null) !== null);
    const fit = Math.max(1, Math.min(Math.floor(room / cost), Math.ceil(most / perRequest)));
    if (this.waiting.length < fit) {
      const ids = await next(Math.min((fit - this.waiting.length) * perRequest, Math.max(most, perRequest)), [...this.asked]);
      this.lineEmpty = ids.length === 0 && this.asked.size === 0;
      for (let at = 0; at < ids.length && !this.deps.stopping?.(); at += PACKETS_PER_CALL) {
        const some = ids.slice(at, at + PACKETS_PER_CALL);
        for (const id of some) this.asked.add(id);
        this.waiting.push(...checkQuestions(this.deps.config, model, await this.deps.engine.checkPackets(some), perRequest));
      }
    }
    // Those cut off are put back in line while the others are asked.
    const now = this.waiting.splice(0, fit);
    const { sent, left, stop } = await this.ask(now);
    this.waiting.unshift(...left);
    return { sent, stop };
  }

  /** Uses the answers that are in: how many, and whether some are still out. */
  async collect(): Promise<{ used: number; out: number }> {
    let used = 0;
    for (const id of [...this.out.keys()]) {
      try {
        used += await this.collectOne(id);
      } catch (error) {
        warn('could not use the answers yet', error);
      }
    }
    return { used, out: this.out.size };
  }

  private async collectOne(id: string): Promise<number> {
    const { batches, row } = this.out.get(id)!;
    if (!row.answers) {
      const answers = await answersTo(this.deps, batches, row);
      if (answers === null) return 0;
      this.out.set(id, { batches, row: { ...row, answers } });
      this.count(Object.values(answers));
    }
    const used = await useAnswers(this.deps, this.run, id, this.notes, again => { this.waiting.push(...again); });
    this.out.delete(id);
    waitedFor.delete(id);
    return used;
  }

  /** Leaves what is still out to `pickUpMemoryAnswers`. */
  close(): void {
    for (const id of this.out.keys()) waitedFor.delete(id);
    this.out.clear();
  }

  private count(answers: readonly KeptAnswer[]): void {
    for (const answer of answers) {
      const broke = 'failure' in answer && !answer.cutOff;
      this.failures = broke ? this.failures + 1 : 0;
      if (broke && this.failures >= FAILURES_IN_A_ROW) this.halted ??= `the last ${this.failures} answers failed (${answer.failure})`;
    }
  }
}

/** The provider answered with a failure: nothing to use, however often it is tried. */
class AnswerFailed extends Error {}

const failed = (error: unknown): KeptAnswer => ({ failure: error instanceof Error ? error.message : String(error), cutOff: error instanceof StructuredCallFailure && error.reason === 'truncated' });

/**
 * The answers to a batch, kept with it from now on; null while the provider still works on it. The Engine
 * is asked for something first: the answers' cost is recorded there.
 */
async function answersTo(deps: CheckDeps, batches: LlmBatches | null, { ticket }: MemoryBatchRow<Ask>, charge?: (answers: readonly BatchAnswer[]) => void): Promise<Record<string, KeptAnswer> | null> {
  await deps.engine.checkQueue(1);
  const answers = await batches?.collect(ticket) ?? null;
  if (answers === null) return null;
  charge?.(answers);
  const kept = Object.fromEntries(answers.map((answer): [string, KeptAnswer] => [answer.id, 'result' in answer ? { output: answer.result.output } : failed(answer.failure)]));
  keepAnswers(deps.db, ticket.batchId, kept);
  return kept;
}

const usageOf = (run: CheckRunRef, kind: Ask['kind']) => (kind === 'read'
  ? { project: 'memory-sweep', runRef: run.runRef, purpose: 'memory-sweep' as const }
  : { project: 'memory-check', runRef: run.runRef, purpose: run.mode === 'night' ? 'memory-check' as const : 'memory-check-run' as const });

/**
 * Uses a batch's answers in the lane, one after another, so nothing else writes memories meanwhile; how
 * many. Each leaves the database once it was used. Throws while the Engine can't be reached: the rest stay
 * for a later try. One the Engine refuses leaves its note or memories in line for the next check.
 * `askAgain` gets the questions worth asking again: memories whose shared answer ran out of room, each on
 * its own. With `only`, the other answers are dropped unused.
 */
async function useAnswers(deps: CheckDeps, run: CheckRunRef, batchId: string, notes: NoteSweep, askAgain: (questions: Question[]) => void, only?: Ask['kind']): Promise<number> {
  const as = <T>(fn: JournalFunction, work: () => Promise<T>): Promise<T> =>
    (deps.recorder ? deps.recorder.withContext({ runRef: run.runRef, trigger: run.trigger, fn }, work) : work());
  return deps.queue.enqueue('memory-check', async () => {
    let used = 0;
    let checked = false;
    let triedOnce: string | null = null;
    // What a night's note says is compared with the rest by the night, not as it is saved.
    if (run.mode === 'night') await deps.engine.noteNight('began');
    for (let next = nextAnswer<Ask>(deps.db, batchId); next !== null; next = nextAnswer<Ask>(deps.db, batchId)) {
      const { id, ask, answer } = next;
      try {
        if (only !== undefined && ask.kind !== only) { /* dropped */ }
        else if (ask.kind === 'read') await as('memory-sweep', () => useReading(deps, ask, answer, notes));
        else if (ask.kind === 'look') await useNaming(deps, ask, answer);
        else { askAgain(await as('memory-check', () => useCheck(deps, run, ask, answer))); checked ||= 'output' in answer; }
      } catch (error) {
        if (!(error instanceof EngineError) && !(error instanceof AnswerFailed)) {
          // It has the request and may still finish it: not sent again now, but at a later try, once.
          if (isRequestTimeout(error)) {
            if (!timedOut.has(`${batchId}/${id}`)) { timedOut.add(`${batchId}/${id}`); throw error; }
          } else {
            if (await isAway(deps)) throw error;
            // The Engine is there, so a call was lost on the way: once more before the answer is given up.
            if (triedOnce !== id) { triedOnce = id; continue; }
          }
        }
        if (ask.kind === 'read') { notes.result.errors += 1; notes.leave(ask.ref); }
        warn(`the answer about ${ask.kind === 'read' ? `"${ask.ref.title}"` : ask.kind === 'look' ? `note ${ask.node_id}` : `memories ${ask.memories.map(({ id: memory }) => memory).join(', ')}`} was not used`, error);
      }
      answerUsed(deps.db, batchId, id);
      timedOut.delete(`${batchId}/${id}`);
      used += 1;
    }
    if (checked && run.mode === 'night') await nightRan(deps);
    return used;
  });
}

/** Answers whose use ran out of time once. */
const timedOut = new Set<string>();

/** Whether the Engine can't be reached at all. */
async function isAway({ engine }: Pick<CheckDeps, 'engine'>): Promise<boolean> {
  try { await engine.checkQueue(1); return false; } catch (error) { return !(error instanceof EngineError); }
}

/** From now on the Engine leaves the comparing of new memories to the nights, for some days. */
export async function nightRan({ engine }: Pick<CheckDeps, 'engine'>): Promise<void> {
  await engine.noteNight('ran').catch((error: unknown) => { warn('the Engine was not told that the night\'s check ran', error); });
}

async function useReading(deps: CheckDeps, ask: Extract<Ask, { kind: 'read' }>, answer: KeptAnswer, notes: NoteSweep): Promise<void> {
  if ('failure' in answer) throw new AnswerFailed(answer.failure);
  // Read since at another version, this one is what the note said before.
  if (ledgerHash(deps.db, ask.ref.id) === ask.hash || readSince(deps.db, ask.ref.id, ask.at) || !await isThere(deps, ask.ref.id)) return;
  const { facts, unquoted } = noteFactsFrom(answer.output, deps.config, ask.body, deps.config.memorySweepNoteCap);
  notes.result.unquoted += unquoted;
  await deps.engine.noteReadAgain(ask.ref.id);
  const { errors } = notes.result;
  await notes.save(ask.ref, ask.hash, facts);
  // Saved again, later or at once: the ones the Engine has by then are repeats.
  if (notes.result.errors > errors) { notes.result.errors = errors; throw new Error('not all that the note says could be saved'); }
}

async function isThere(deps: CheckDeps, nodeId: string): Promise<boolean> {
  try {
    await deps.engine.getNode(nodeId);
    return true;
  } catch (error) {
    if (error instanceof EngineError && error.code === 'NOT_FOUND') return false;
    throw error;
  }
}

async function useNaming(deps: CheckDeps, ask: Extract<Ask, { kind: 'look' }>, answer: KeptAnswer): Promise<void> {
  // One cut off at its limit would be again: the note is not asked about twice.
  if ('failure' in answer && !answer.cutOff) throw new AnswerFailed(answer.failure);
  if ('output' in answer) await deps.engine.markMemoriesDue(looksFrom(answer.output, ask));
  noteCompared(deps.db, ask.node_id, ask.hash);
}

/** What counts as a change; the rest leaves the memory as it is. */
export const CHANGES: ReadonlySet<CheckResult['outcome']> = new Set(['answered', 'reworded', 'corrected', 'changed', 'ended', 'repeat', 'removed', 'asked']);

async function useCheck(deps: CheckDeps, run: CheckRunRef, ask: Extract<Ask, { kind: 'check' }>, answer: KeptAnswer): Promise<Question[]> {
  const isUndone = (): boolean => checkRun(deps.db, run.runRef)?.undone_at != null;
  // Taken back while this was still being asked: the memories stay in line for another check.
  if (isUndone()) return [];
  if ('failure' in answer) {
    if (!answer.cutOff) throw new AnswerFailed(answer.failure);
    const [only, other] = ask.memories;
    if (other) return checkQuestions(deps.config, jobModel(deps.config, 'memoryCheckModel'), await deps.engine.checkPackets(ask.memories.map(({ id }) => id)), 1);
    if (only) {
      await deps.engine.applyMemoryChecks(run.runRef, [{ memory_id: only.id, read: only.read, verdict: 'cannot_tell', source_says: 'fully' }], false);
      addToCheckRun(deps.db, run.runRef, 1, []);
    }
    return [];
  }
  const verdicts = verdictsFrom(answer.output, ask).map(verdict => (keptApart(deps.db, verdict) ? { ...verdict, verdict: 'stands' as const } : verdict));
  // What a run finds beyond the changes it was allowed waits for a decision, like a preview's.
  const kept = run.mode === 'run' ? checkRun(deps.db, run.runRef) : null;
  const proposes = run.mode === 'preview' || (kept?.most_changes != null && kept.items.length >= kept.most_changes);
  const results = await deps.engine.applyMemoryChecks(run.runRef, verdicts, proposes);
  if (isUndone()) {
    // On its list first, so that the list shows them taken back.
    if (!proposes) addToCheckRun(deps.db, run.runRef, 0, results.filter(({ outcome }) => CHANGES.has(outcome)).map((result): CheckItem => ({ state: 'done', result })));
    await takeRunBack(deps, run.runRef);
    return [];
  }
  // An answer used twice, since the Engine's reply was lost, is told again what it changed the first time.
  const listed = new Set(checkRun(deps.db, run.runRef)?.items.map(({ result }) => result.memory_id));
  const changes = results.filter(({ outcome, memory_id }) => CHANGES.has(outcome) && !listed.has(memory_id));
  const stood = results.filter(({ outcome }) => outcome === 'stands' || outcome === 'unclear');
  if (proposes) {
    // Nothing to decide on those: they are checked, and not read again for the next one.
    const ids = new Set(stood.map(({ memory_id }) => memory_id));
    await deps.engine.applyMemoryChecks(run.runRef, verdicts.filter(({ memory_id }) => ids.has(memory_id)), false);
  }
  const byId = new Map(verdicts.map(verdict => [verdict.memory_id, verdict]));
  addToCheckRun(deps.db, run.runRef, stood.length, changes.map((result): CheckItem => (proposes
    ? { state: 'proposed', result, verdict: byId.get(result.memory_id)! } : { state: 'done', result })));
  if (!proposes) recordChanges(deps, changes);
  pairsChecked(deps.db, results.filter(({ outcome }) => outcome === 'stands' || (!proposes && CHANGES.has(outcome))));
  return [];
}

/** The comparison there was before, or a person, has already said these two are not the same: that
 *  comparison found them different, or it merged them and, both being live, someone brought one back. */
function keptApart(db: Database.Database, { memory_id, verdict, same_as }: CheckVerdict): boolean {
  return verdict === 'same_as' && same_as !== undefined && ['distinct', 'kept_apart', 'duplicate', 'contradiction', BROUGHT_BACK].includes(ledgerVerdict(db, memory_id, same_as)?.verdict ?? '');
}

/** The Engine takes back what a run changed, and the run's list and the journal say so. */
export async function takeRunBack(deps: Pick<CheckDeps, 'db' | 'engine' | 'recorder'>, runRef: string): Promise<UndoneCheck[]> {
  const all = await deps.engine.undoMemoryChecks({ run: runRef }, false);
  showUndone(deps, all, runRef);
  return all;
}

/** Shows changes as taken back on the runs that made them, single ones perhaps by several, and in the journal. */
export function showUndone({ db, recorder }: Pick<CheckDeps, 'db' | 'recorder'>, all: readonly UndoneCheck[], runRef: string): void {
  const shown = (one: UndoneCheck): boolean => one.run !== null && checkRun(db, one.run)?.items.some(({ state, result }) => state === 'undone' && result.memory_id === one.memory_id) === true;
  // An undo sent again tells what it did the first time, which may be on the list already.
  const undone = all.filter(one => one.undone && !shown(one));
  if (undone.length === 0) return;
  pairsUnchecked(db, undone.map(({ memory_id, run }) => ({ memory_id, since: run === null ? undefined : checkRun(db, run)?.started_at })));
  for (const ref of new Set(undone.flatMap(({ run }) => run ?? []))) {
    const items = new Map((checkRun(db, ref)?.items ?? []).map(item => [item.result.memory_id, item]));
    updateCheckItems(db, ref, new Map(undone.flatMap(({ memory_id, run }): Array<[number, CheckItem]> => {
      const item = run === ref ? items.get(memory_id) : undefined;
      return item ? [[memory_id, { ...item, state: 'undone' }]] : [];
    })));
  }
  const left = all.filter(one => !one.undone).length;
  recorder?.recordWithContext({ runRef, trigger: 'on-demand', fn: 'memory-check' },
    { action: 'memory-check-undone', target: undone.map(({ memory_id }) => memory_id).join(', '),
      detail: `${undone.length} ${undone.length === 1 ? 'change' : 'changes'} of the memory check undone${left > 0 ? `; ${left} left as ${left === 1 ? 'it is' : 'they are'}, changed since` : ''}` });
}

/** One journal line for each change, in the current context. */
export function recordChanges(deps: Pick<CheckDeps, 'recorder'>, results: readonly CheckResult[]): void {
  for (const result of results) {
    deps.recorder?.record({ action: `memory-${result.outcome}`, target: String(result.memory_id), detail: changeLine(result),
      ...(result.because?.node_id === undefined ? {} : { nodeId: result.because.node_id }) });
  }
}

export function changeLine({ memory_id, outcome, before, after, now_id, until, ask, because }: CheckResult): string {
  const said = {
    reworded: `now reads "${after}"; it read "${before}"`,
    corrected: `corrected to "${after}"; it read "${before}"`,
    changed: `now "${after}"; before${until === undefined ? '' : `, until ${until},`} "${before}"`,
    ended: `is over${until === undefined ? '' : ` since ${until}`}: "${before}"${after === undefined ? '' : `; now "${after}"`}`,
    repeat: after === undefined ? `retired, another one says it: "${before}"` : `retired, memory ${now_id} says it: "${after}"; it read "${before}"`,
    removed: after === undefined ? `retired, its source never said it: "${before}"` : `retired, you have said otherwise in memory ${now_id}: "${after}"; it read "${before}"`,
    // Not the question: it can be the words of the memory this one was held against, which may be erased by the time this is read (#935).
    answered: `is no longer open, the notes answer it: "${before}"`,
    asked: `left as it is, and marked open: "${before}"${ask === undefined ? '' : ` (${ask})`}`,
    stands: 'stands', unclear: 'left as it is', skipped: 'left as it is',
  }[outcome];
  const from = because?.title === undefined ? '' : `; from "${because.title}"${because.day === null ? '' : `, ${because.day}`}`;
  return `memory ${memory_id} ${said}${from}`;
}

/** Memories a check has asked about, or proposed a change to that nobody decided on. */
export function memoriesWaitedFor(db: Database.Database): number[] {
  return [...undecidedMemories(db), ...memoryBatchesOut<Ask>(db).flatMap(({ asks }) => Object.values(asks)).flatMap(ask => (ask.kind === 'check' ? ask.memories.map(({ id }) => id) : []))];
}

/** Asks the provider to stop on the checks a run still has out, once it is taken back: what it has answered by then is paid for. */
export async function cancelChecks(deps: CheckDeps, runRef: string): Promise<void> {
  for (const { runRef: of, ticket, asks, answers } of memoryBatchesOut<Ask>(deps.db)) {
    if (of !== runRef || answers || !Object.values(asks).some(({ kind }) => kind === 'check')) continue;
    // With the provider's key gone even asking for its batches fails: that must not hold up the undo.
    try { await deps.llm.batchesFor?.(ticket.model)?.cancel(ticket); } catch (error) { warn('the provider was not told to stop', error); }
  }
}

/** The money a run may spend: its own limit for one that was asked for, else the day's. */
function clientFor(deps: CheckDeps, runRef: string): { llm: LlmClient; own: boolean; release: () => void } {
  const run = checkRun(deps.db, runRef);
  if (!run || run.mode === 'night' || !deps.runBudget) return { llm: deps.llm, own: false, release: () => {} };
  const budget = deps.runBudget({ limitUsd: run.limit_usd, runRef });
  return { llm: budget.llm, own: true, release: () => budget.release() };
}

/**
 * Uses the answers no check in this process is waiting for: those that came after their check had
 * closed, and those of a process that stopped.
 */
export async function pickUpMemoryAnswers(deps: CheckDeps, trigger: RunTrigger): Promise<void> {
  for (const { ticket: { batchId } } of memoryBatchesOut<Ask>(deps.db)) {
    if (waitedFor.has(batchId) || deps.stopping?.()) continue;
    waitedFor.add(batchId);
    try {
      await pickUp(deps, batchId, trigger);
    } catch (error) {
      warn(`batch ${batchId} could not be read`, error);
    } finally {
      waitedFor.delete(batchId);
    }
  }
}

async function pickUp(deps: CheckDeps, batchId: string, trigger: RunTrigger): Promise<void> {
  // Nothing can be used without the Engine, and nothing is given up for its sake.
  await deps.engine.checkQueue(1);
  // As it stands now: while an earlier one was read, its check or another pick-up may have had it.
  const row = memoryBatchesOut<Ask>(deps.db).find(({ ticket }) => ticket.batchId === batchId);
  if (!row || (!row.ours && !row.left)) return;
  if (row.left) adoptMemoryBatch(deps.db, batchId);
  const { ticket, runRef } = row;
  const kept = checkRun(deps.db, runRef);
  const mode = kept?.mode ?? 'night';
  if (!row.answers) {
    const client = clientFor(deps, runRef);
    let batches: LlmBatches | null = null;
    let answers: Record<string, KeptAnswer> | null = null;
    let patience = GIVE_UP_MS;
    // The run's own figure was taken when it ended, without what was still out.
    const charge = (said: readonly BatchAnswer[]): void => { addCheckSpend(deps.db, runRef, batchCostUsd(catalogPricing(deps.config)(ticket.model), ticket, said)); };
    try {
      batches = client.llm.batchesFor?.(ticket.model) ?? null;
      if (row.left || client.own) batches?.resume(ticket);
      answers = await answersTo(deps, batches, row, charge);
    } catch (error) {
      warn(`batch ${batchId} gave no answers`, error);
      // Not that there are none: the provider could not be asked, or did not know. Only one it does not have any more is as good as empty.
      if ((error as { status?: unknown }).status !== 404) patience = ANSWERS_KEPT_MS;
    } finally {
      client.release();
    }
    if (answers === null) {
      if (Date.now() - Date.parse(ticket.sentAt) >= patience && !await isAway(deps)) { dropMemoryBatch(deps.db, batchId); batches?.drop(ticket); }
      return;
    }
  }
  // Switched off since, the check changes nothing more; what the notes said is paid for and kept.
  const only = mode === 'night' && deps.config.memoryCheckEnabled !== true ? 'read' as const : undefined;
  await useAnswers(deps, { runRef, mode, trigger }, batchId, new NoteSweep(deps, deps.db, false, runRef, false), () => {}, only);
}
