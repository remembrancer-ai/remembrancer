import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { DailyBudget, budgetGate, dailyBudgetPolicy, purposeSpend, withDailyBudget, type DailyBudgetPolicy } from '../budget.js';
import type { CoreDeps } from '../core.js';
import { budgetChargeStore } from '../db/budget-charges.js';
import { handOnUnsettledPairs } from '../db/reconcile.js';
import {
  addToCheckRun, checkRun, compareNote, finishCheckRun, forgetMovedHashes, memoryBatchesOut, mostItCosts, nightUnderWay, noteCompared, notesToCompare, saveCheckSpend, startCheckRun,
  type CheckItem, type CheckRun,
} from '../db/memory-check.js';
import { lastRecorded } from '../db/journal.js';
import type { RunTrigger } from '../db/runs.js';
import { CHECK_OFF } from '../journal/memories.js';
import { jobModel } from '../job-model.js';
import type { LlmClient, StructuredCallRequest } from '../llm/types.js';
import { NoteSweep, emitMemorySummary, noteFactsRequest, sweepsNotes } from '../memory-sweep.js';
import { startOfLocalDay } from '../scheduler.js';
import { costsAtMost, lookQuestion, memoriesPerRequest, type Ask, type Question } from './questions.js';
import { CheckWork, NIGHT_OVER, UNDONE, memoriesWaitedFor, nightRan, pickUpMemoryAnswers, recordChanges, type CheckDeps, type CheckRunRef } from './work.js';

/** How long a night asks and waits for answers, the sweep's other work aside: the journal is written after it. */
const NIGHT_MS = 2 * 60 * 60_000;
const POLL_MS = 60_000;
/** Notes compared with what is remembered in one night, however many wait. */
const NOTES_COMPARED = 200;
const NOTES_PER_CALL = 10;

/** What counts toward `memoryDailyBudgetCents`. */
export const MEMORY_PURPOSES = ['memory-sweep', 'conversation-sweep', 'memory-check', 'memory-consolidation'] as const;

const warn = (what: string, error: unknown): void => console.warn(`[curator] memory check: ${what}`, error instanceof Error ? error.message : error);

/** How long the journal says nothing more of a check that is off for the same reason. */
const REMIND_MS = 30 * 24 * 60 * 60_000;

/**
 * With the check off nothing settles memories at night, and the older checks are gone: the journal says
 * so, with what waits, after an update and once a month from then on. A new reason is said at once (#927):
 * someone who turns the check on with a model it can't run on would think it runs.
 */
async function tellItIsOff({ db, engine, config, recorder }: CoreDeps & { db: Database.Database }): Promise<void> {
  try {
    if (!recorder) return;
    const why = config.memoryCheckOffWhy === undefined
      ? 'The memory check is off, so memories are not checked against your notes'
      : `The memory check is on but does not run: ${config.memoryCheckOffWhy}. Until then memories are not checked against your notes`;
    const last = lastRecorded(db, CHECK_OFF);
    if (last !== undefined && last.detail.startsWith(why) && Date.now() - Date.parse(last.ts) < REMIND_MS) return;
    const { due, unchecked } = await engine.checkQueue(1);
    if (due + unchecked === 0) return;
    const waiting = [...(due > 0 ? [`${due} in line`] : []), ...(unchecked > 0 ? [`${unchecked} never checked`] : [])].join(' and ');
    recorder.record({ fn: 'memory-check', action: CHECK_OFF, target: 'memoryCheckEnabled', detail: `${why} (${waiting}).${config.memoryCheckOffWhy === undefined
      ? ' To see what it would change, ask a chat to preview it (check-memories). To have it done every night, turn on memoryCheckEnabled.' : ''}` });
  } catch (error) {
    warn('what waits was not read', error);
  }
}

/**
 * The night's memory work (memory plan step 4), in place of the memory sweep and the reconcile: read the
 * notes that changed, name what they put in doubt, then check those memories and, in the room that is
 * left, older ones. `open` looks what there is to ask, `ask` sends it once the chats are read, the rest of
 * the sweep uses the waiting time, and `finish` uses the answers and asks on. What is not back by then is
 * used later (`pickUpMemoryAnswers`).
 */
export class MemoryNight {
  /** Spends within the night's limit; a model without a price, which no limit can hold, only within the day's. */
  readonly llm: LlmClient;
  private readonly work: CheckWork;
  private readonly notes: NoteSweep;
  private readonly budget: DailyBudget;
  private readonly policy: DailyBudgetPolicy;
  private until = 0;
  private pausedAt = 0;
  /** Whether it got far enough to ask anything. */
  private begun = false;
  private reads: Question[] = [];
  private looks: Question[] = [];
  private spentBefore = 0;
  private note: string | null = null;
  /** Why the last questions were not all sent, and why the last notes were not all read. */
  private stop: string | null = null;
  private readsStop: string | null = null;
  /** Notes whose reading alone could cost more than the night's limit. */
  private readonly tooLong: string[] = [];
  private readonly unwatch: () => void;

  private constructor(private readonly deps: CheckDeps, private readonly run: CheckRunRef, private readonly wait: (ms: number) => Promise<void>) {
    const { config, engine, db } = deps;
    // One limit and one tally for the night, also when it passes midnight. The day's budget keeps its own row of a charge the ledger never got.
    const startedAt = new Date();
    this.budget = new DailyBudget(purposeSpend(engine, MEMORY_PURPOSES), () => startedAt, budgetChargeStore(db, 'memory'));
    this.unwatch = engine.watchSpend(usd => this.budget.charge(usd));
    this.policy = { ...dailyBudgetPolicy(config), capUsd: this.limitUsd, label: 'the memory limit' };
    const limited = withDailyBudget(deps.llm, this.budget, this.policy);
    const clientOf = (model: string): LlmClient => (this.policy.pricing(model) ? limited : deps.llm);
    this.llm = { structuredCall: req => clientOf(req.model).structuredCall(req), batchesFor: model => clientOf(model).batchesFor?.(model) ?? null };
    this.notes = new NoteSweep(deps, db, false, run.runRef, false);
    this.work = new CheckWork(deps, run, this.llm, this.notes, () => (this.isUndone() ? UNDONE : Date.now() >= this.until ? NIGHT_OVER : null));
  }

  /** Null when the night's memory work is the older one: the check is off, or nothing is to be changed.
   *  Two at once would each spend the night's limit on the same notes, so a second sweep is told of the first. */
  static async open(deps: CoreDeps, opts: { dryRun: boolean; trigger: RunTrigger }, wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); })): Promise<MemoryNight | 'under way' | null> {
    const { db } = deps;
    if (opts.dryRun || !db) return null;
    if (deps.config.memoryCheckEnabled !== true) { await tellItIsOff({ ...deps, db }); return null; }
    if (nightUnderWay(db)) return 'under way';
    const night = new MemoryNight({ ...deps, db }, { runRef: randomUUID(), mode: 'night', trigger: opts.trigger }, wait);
    startCheckRun(db, { ...night.run, limitUsd: night.limitUsd });
    try {
      await night.start();
    } catch (error) {
      night.note = error instanceof Error ? error.message : String(error);
      warn('could not start', error);
    }
    return night;
  }

  /** Whether a chat could be read on a night that spends nothing else. Chats are never read in a batch. */
  fits(request: StructuredCallRequest): boolean {
    return costsAtMost(this.deps.config, request, false) <= this.limitUsd;
  }

  private isUndone(): boolean {
    return checkRun(this.deps.db, this.run.runRef)?.undone_at != null;
  }

  private get limitUsd(): number {
    return (this.deps.config.memoryDailyBudgetCents ?? 30) / 100;
  }

  private async start(): Promise<void> {
    const { deps, run } = this;
    forgetMovedHashes();
    await deps.engine.noteNight('began');
    await pickUpMemoryAnswers(deps, run.trigger);
    await deps.usage?.flush();
    // Asked today and still out: no room is left for them otherwise. A check someone asked for has a limit of its own.
    const today = startOfLocalDay(new Date(), deps.config.curatorTz).toISOString();
    const out = memoryBatchesOut<Ask>(deps.db);
    for (const { ticket, answers } of out) {
      const purpose = ticket.usage?.purpose;
      const counts = purpose === undefined || (MEMORY_PURPOSES as readonly string[]).includes(purpose);
      if (counts && !answers && ticket.sentAt >= today) this.budget.holdBatch(ticket.batchId, mostItCosts(ticket));
    }
    this.spentBefore = (await this.budget.spent(this.policy.tz)).spentUsd;
    this.begun = true;

    await deps.queue.enqueue('memory-check', async () => {
      // It may have been taken back while it waited its turn, and that undo is done (Codex, #925).
      if (this.isUndone()) return;
      const ended = await deps.engine.endPastMemories(run.runRef);
      addToCheckRun(deps.db, run.runRef, 0, ended.map((result): CheckItem => ({ state: 'done', result })));
      await this.as('memory-check', async () => recordChanges(deps, ended));
    });
    try { await handOnUnsettledPairs(deps.db, deps.engine); } catch (error) { warn('the pairs left unsettled before were not put in line', error); }
    const waiting = out.flatMap(({ asks }) => Object.values(asks));
    if (sweepsNotes(deps.config)) await this.prepareReads(new Set(waiting.flatMap(ask => (ask.kind === 'read' ? [ask.ref.id] : []))));
    await this.prepareLooks(new Set(waiting.flatMap(ask => (ask.kind === 'look' ? [ask.node_id] : []))));
  }

  /** Sends what there is to ask about the notes. */
  async ask(): Promise<void> {
    this.until = Date.now() + NIGHT_MS;
    try {
      if (this.begun) await this.askAboutNotes();
    } catch (error) {
      warn('could not ask', error);
    }
    this.pausedAt = Date.now();
  }

  private async prepareReads(out: ReadonlySet<string>): Promise<void> {
    const { config, db } = this.deps;
    const model = jobModel(config, 'memorySweepModel');
    const batched = (this.llm.batchesFor?.(model) ?? null) !== null;
    for (const ref of await this.notes.candidates()) {
      if (out.has(ref.id)) { this.notes.leave(ref); this.notes.result.deferred += 1; continue; }
      const at = new Date().toISOString();
      const note = await this.notes.prepare(ref);
      if (note === null) continue;
      // Until its answer is used the note counts as unread.
      this.notes.leave(ref);
      compareNote(db, ref.id, note.hash);
      const request = noteFactsRequest(config, { model, note: { title: ref.title, file_path: ref.file_path, body: note.body, date: note.date }, noteCap: config.memorySweepNoteCap });
      // Not read in part: what it leaves out would count as read.
      if (costsAtMost(config, request, batched) > this.limitUsd) { this.tooLong.push(ref.title); this.notes.notRead(); continue; }
      this.reads.push({ ask: { kind: 'read', ref, hash: note.hash, body: note.body, at }, request });
    }
  }

  private async prepareLooks(out: ReadonlySet<string>): Promise<void> {
    const { config, db, engine } = this.deps;
    const model = jobModel(config, 'memoryCheckModel');
    const batched = (this.llm.batchesFor?.(model) ?? null) !== null;
    const waiting = notesToCompare(db).filter(({ node_id }) => !out.has(node_id)).slice(0, NOTES_COMPARED);
    for (let at = 0; at < waiting.length; at += NOTES_PER_CALL) {
      const some = waiting.slice(at, at + NOTES_PER_CALL);
      const notes = new Map((await engine.knownForNotes(some.map(({ node_id }) => node_id))).map(note => [note.node_id, note]));
      for (const { node_id: id, hash } of some) {
        const note = notes.get(id);
        // Gone since, or about nothing that is remembered.
        const question = note && note.known.length > 0 ? lookQuestion(config, model, note, hash, this.limitUsd, batched) : null;
        if (question) { this.looks.push(question); continue; }
        if (note && note.known.length > 0) console.warn(`[curator] memory check: note ${id} is too long to compare on ${model} within the night's limit`);
        noteCompared(db, id, hash);
      }
    }
  }

  /** Reading comes first, then the naming; how many questions went out. */
  private async askAboutNotes(): Promise<number> {
    let sent = 0;
    for (const kind of ['reads', 'looks'] as const) {
      const result = await this.work.ask(this[kind]);
      this[kind] = result.left;
      sent += result.sent;
      // A short question can still fit where a long one does not.
      if (kind === 'reads') this.stop = this.readsStop = result.stop; else this.stop ??= result.stop;
    }
    return sent;
  }

  /** Uses the answers and asks on until nothing is left, the limit is reached or the night is over. */
  async finish(): Promise<void> {
    const { deps, run, work } = this;
    // The sweep's other work took none of the night's time.
    this.until = this.pausedAt === 0 ? Date.now() + NIGHT_MS : this.until + Date.now() - this.pausedAt;
    try {
      if (this.begun) await this.goOn();
    } catch (error) {
      this.note ??= error instanceof Error ? error.message : String(error);
      warn('stopped', error);
    }
    const { asks } = work;
    if (asks.length > 0) this.note = [this.note ?? this.stop, `${asks.length} answers were still out, and are used once they are in`].filter(one => one !== null).join('; ');
    this.notes.result.deferred += this.reads.length + asks.filter(({ kind }) => kind === 'read').length;
    work.close();
    if (this.tooLong.length > 0) {
      const named = this.tooLong.slice(0, 3).map(title => `"${title}"`).join(', ');
      this.note = [this.note ?? this.stop, `not read, since each could cost more than memoryDailyBudgetCents allows: ${named}${this.tooLong.length > 3 ? ` and ${this.tooLong.length - 3} more` : ''}`].filter(one => one !== null).join('; ');
    }
    if (sweepsNotes(deps.config)) {
      const result = this.notes.finish();
      if (this.reads.length > 0 && this.readsStop !== null) result.stopped ??= this.readsStop;
      await this.as('memory-sweep', async () => emitMemorySummary(deps, result));
    }
    this.unwatch();
    finishCheckRun(deps.db, run.runRef, await this.spent(), this.note ?? this.stop);
    const done = checkRun(deps.db, run.runRef);
    if (done) deps.recorder?.summaryWithContext({ runRef: run.runRef, trigger: run.trigger, fn: 'memory-check' }, checkSummary(done), checkStats(done), false);
  }

  /** What tonight has cost, without what is still being asked. */
  private async spent(): Promise<number> {
    return this.begun ? await this.budget.spent(this.policy.tz).then(({ spentUsd }) => Math.max(0, spentUsd - this.spentBefore), () => checkRun(this.deps.db, this.run.runRef)?.spent_usd ?? 0) : 0;
  }

  private async goOn(): Promise<void> {
    const { deps, run, work } = this;
    const model = jobModel(deps.config, 'memoryCheckModel');
    const perRequest = memoriesPerRequest(deps.config, model, this.limitUsd, (this.llm.batchesFor?.(model) ?? null) !== null);
    while (Date.now() < this.until && !deps.stopping?.()) {
      if (this.isUndone()) { this.note = UNDONE; return; }
      let sent = await this.askAboutNotes();
      // What the notes put in doubt comes before older memories, so those wait until every note is compared,
      // or as many as tonight's money allows: a check can still fit where a longer question does not.
      if (work.asks.every(({ kind }) => kind === 'check') && (this.reads.length + this.looks.length === 0 || this.stop !== null)) {
        const room = await budgetGate(this.budget, this.policy).remainingUsd() ?? 0;
        const result = await work.checkNext(model, perRequest, room, async (limit, asked) => (await deps.engine.checkQueue(limit, [...new Set([...memoriesWaitedFor(deps.db), ...asked])])).next.map(({ id }) => id));
        sent += result.sent;
        this.stop = result.stop ?? this.stop;
      }
      const { used, out } = await work.collect();
      saveCheckSpend(deps.db, run.runRef, await this.spent());
      if (out > 0) await this.wait(POLL_MS);
      // Nothing is out, so no money is held that could come free. Asked one by one, answers are used as they
      // are asked for, so what was sent is the only sign that more may fit.
      else if (used === 0 && sent === 0) break;
    }
    if (Date.now() >= this.until) this.note ??= NIGHT_OVER;
    if (work.lineEmpty && this.stop === null) await nightRan(deps);
  }

  private as<T>(fn: 'memory-sweep' | 'memory-check', work: () => Promise<T>): Promise<T> {
    const { recorder } = this.deps;
    return recorder ? recorder.withContext({ runRef: this.run.runRef, trigger: this.run.trigger, fn }, work) : work();
  }
}

const WORDS = { answered: 'no longer open', reworded: 'reworded', corrected: 'corrected', changed: 'brought up to date', ended: 'over', repeat: 'retired as a repeat', removed: 'retired as never said', asked: 'marked open' } as const;

function countsOf(run: CheckRun): Array<[string, number]> {
  return Object.entries(WORDS).map(([outcome, word]): [string, number] => [word, run.items.filter(({ result }) => result.outcome === outcome).length]).filter(([, count]) => count > 0);
}

/** What a run did, in one line. */
export function checkSummary(run: CheckRun): string {
  const counts = countsOf(run).map(([word, count]) => `${count} ${word}`);
  return `${run.stood + run.items.length} memories checked: ${[`${run.stood} left as they were`, ...counts].join(', ')}${run.note === null ? '' : `; ${run.note}`}`;
}

function checkStats(run: CheckRun): Record<string, unknown> {
  return { stood: run.stood, spentUsd: run.spent_usd, ...Object.fromEntries(Object.keys(WORDS).map(outcome => [outcome, run.items.filter(({ result }) => result.outcome === outcome).length])) };
}
