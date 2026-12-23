import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Engine } from './engine.js';
import type { ChangedNodeRef, EngineNode } from './types.js';
import { vaultOf, type Config } from './config.js';
import type { CurationQueue } from './queue.js';
import type { UsageReporter } from './usage-reporter.js';
import type { ActionRecorder } from './journal/recorder.js';
import type { RunTrigger } from './db/runs.js';
import type { LlmClient, StructuredCallRequest } from './llm/types.js';
import type { Memory, MemoryWriteResult } from './types.js';
import { persistSweepMemories } from './persist-memories.js';
import { ledgerHash, upsertLedger, lastSweepAt, setLastSweepAt } from './db/memory-sweep.js';
import { noteFactsTool, ownerLine, ownerName, parseNoteFacts, withDateLine, type NoteFact } from './memory-extract.js';
import { stripCaptureBlocksForMemory } from './conversation-capture-markers.js';
import { isJournalNoteTitle } from './journal/render.js';
import { RejectionBreaker } from './rejection-breaker.js';
import { SPEND_LIMIT_TEXT } from './llm/diagnostics.js';
import { fieldValue } from './evidence.js';
import { localDate } from './date-line.js';
import { jobModel } from './job-model.js';


// ---------------------------------------------------------------------------
// Extraction prompt + schema (v1.6 memory sweep)
// ---------------------------------------------------------------------------

/**
 * How a note is read (memory plan step 3). The quote comes first and the claim is written from it.
 * On 40 of the owner's notes (2026-12-22), Claude Haiku 5.5 at low effort with this wording kept 65
 * memories, 1 misleading and 1 worthless, where the wording before it on Qwen 3.7 Plus kept 105, 7
 * misleading and 15 worthless; both caught about as many of the facts worth having (38 and 40 of 82).
 */
export const EXTRACT_SYSTEM_PROMPT = `You read ONE note from a personal vault and pick out what an assistant should still know about the owner's world months from now.

Work on each thing worth keeping in this order:

1. quote: copy the exact words of the note that say it, one passage of at most 50 words. No quote, no memory. A title, a list of sources or attendees, a task, or a header line that only labels the note itself ("Internal use only", "Builds on ...") is not a source.
2. said_by: whose statement or decision it is: a person's full name, "the owner", or "the note" when the note states it in its own voice.
3. standing: "settled" when it is done, agreed, signed or in force; "planned" when it is proposed, drafted, expected or depends on something; "view" when it is one person's opinion, claim, guess or impression.
4. reach: what it covers, as the note words it: one meeting, one customer, one project, one document. Write "general" only when the note itself says it holds generally.
5. content: ONE claim, in one sentence that makes sense on its own and says no more than the quote.
   - A view keeps its speaker ("Dana Cole thinks ..."). A plan keeps "plans to", "proposed" or "draft". A condition keeps its "if".
   - Say what it covers. What one person suggested is not what the company does. What was said for one meeting or one customer is not a general rule.
   - Check whom each role, number and decision belongs to. Someone named near a company is not thereby its employee, founder or customer.
   - Two claims are two memories. Give people and companies their full names, and name the company or project when a reader could not tell which is meant.

Keep something only when knowing it would change what an assistant says or does for the owner months from now: a preference, a decision and its reason, who someone is and what they own, a standing obligation, a constraint, a fact about a customer that shapes the work.

category: "rule" when someone gives an instruction on what may or may not be said, shared or claimed; "preference" for a person's likes and habits; "fact" for everything else.
subjects: the people, companies and projects it is about, each by its full name as the note gives it. Never the vault's owner, named at the top when known.
true_since: when the note says when it began, ended or held ("joined in July 2013", "as of 2020"), that time as the note words it; leave it out otherwise.
until: when the note gives the last day it holds ("on leave through January 9"), that day as YYYY-MM-DD; leave it out otherwise.

Do NOT keep:
- Summaries of what the note is about, or what the note's own template repeats
- What will have moved on within weeks: a next step, a deal stage or close date, a schedule, who was sent what
- One-off logistics, past appointments, weather, meals, open questions, to-dos
- Public facts anyone could look up

NOTE DATE, when given, is when the note was written. A note from more than a year ago describes the past: put its year on any fact that may have changed since ("As of 2020, Avery's team tracked its work in Trello").

Expect to keep NOTHING from most notes: an empty facts array is the normal outcome.`;

/** Extraction system prompt + per-run date line: relative dates in notes
 *  ("next Tuesday") must anchor to absolute dates in durable facts. */
export function sweepSystem(now: Date = new Date(), systemPrompt: string = EXTRACT_SYSTEM_PROMPT, timeZone?: string): string {
  return withDateLine(systemPrompt, EXTRACT_SYSTEM_PROMPT, now, timeZone);
}

const ISO_DAY = /\d{4}-\d{2}-\d{2}/g;

function realDay(day: string): boolean {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** When a note was written: its date field (the vault map's `dateField`; null = none, the title
 *  only), else the last YYYY-MM-DD in its title ("Week in review 2020-10-24 to 2020-10-30" →
 *  2020-10-30). Never the file's mtime: old notes are often written up, or edited, long after the fact. */
export function noteDate(fields: Record<string, unknown> | undefined, title: string, dateField: string | null): string | null {
  const raw = dateField === null ? undefined : fieldValue(fields?.[dateField]);
  const fromField = typeof raw === 'string' ? raw.trim().slice(0, 10) : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromField) && realDay(fromField)) return fromField;
  const fromTitle = (title.match(ISO_DAY) ?? []).filter(realDay);
  return fromTitle.at(-1) ?? null;
}

/** "NOTE DATE: 2020-10-30 (about 6 years before today)" — the age is spelled out so
 *  the model need not do date arithmetic to tell an old note from a recent one. */
export function noteDateLine(date: string, now: Date = new Date(), timeZone?: string): string {
  const today = localDate(now, timeZone); // as in the date line
  const years = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / (365.25 * 86_400_000));
  return years >= 1
    ? `NOTE DATE: ${date} (about ${years} year${years === 1 ? '' : 's'} before today)`
    : `NOTE DATE: ${date}`;
}

/** The part of a note's text the model is shown (`bodyCharCap`, null = all of it). */
const shownBody = (body: string, bodyCharCap: number | null): string => bodyCharCap === null ? body : body.slice(0, bodyCharCap);

/** The variable user block. What is already known is not listed: the Engine meets repeats when a memory is saved. */
export function buildExtractionUser(
  note: { title: string; file_path: string; body: string; date?: string | null },
  noteCap: number,
  bodyCharCap: number | null,
  now: Date = new Date(),
  timeZone?: string,
  /** The vault owner's name (the vault map's `ownerNote`), never a subject (#554). */
  owner: string | null = null,
): string {
  const shown = shownBody(note.body, bodyCharCap);
  const body = shown.length < note.body.length ? `${shown}\n…[truncated]` : shown;
  const dateLine = note.date ? `${noteDateLine(note.date, now, timeZone)}\n` : '';
  return `${ownerLine(owner)}NOTE: ${note.title}\nPATH: ${note.file_path}\n${dateLine}PER-NOTE CAP: at most ${noteCap} facts.\n\n${body}`;
}

export interface NoteReadInput {
  model: string;
  note: { title: string; file_path: string; body: string; date: string | null };
  noteCap: number;
  now?: Date;
  /** The eval's own owner; otherwise the vault map's. */
  owner?: string | null;
}

/** The request that reads one note: the same for the nightly sweep, the nightly check's batch, an on-demand run (#659) and the eval; only `noteCap` may differ. */
export function noteFactsRequest(config: Config, input: NoteReadInput): StructuredCallRequest {
  const now = input.now ?? new Date();
  const system = config.curatorMemorySweepPrompt ?? EXTRACT_SYSTEM_PROMPT;
  const tool = noteFactsTool(system.trim() !== '' && system !== EXTRACT_SYSTEM_PROMPT);
  return {
    model: input.model,
    maxTokens: config.memorySweepMaxTokens,
    system: sweepSystem(now, system, config.curatorTz),
    user: buildExtractionUser(input.note, input.noteCap, config.bodyCharCap, now, config.curatorTz,
      input.owner !== undefined ? input.owner : ownerName(vaultOf(config).ownerNote)),
    toolName: tool.name,
    toolDescription: tool.description,
    schema: tool.schema,
    effort: 'low',
  };
}

/** Its answer. A fact whose quote is not in the text the model was shown is dropped and counted (`unquoted`). */
export function noteFactsFrom(output: unknown, config: Config, body: string, noteCap: number): { facts: NoteFact[]; unquoted: number } {
  return parseNoteFacts(output, shownBody(body, config.bodyCharCap), noteCap);
}

/** Reads one note now. Throws when the call fails. */
export async function extractNoteFacts(llm: LlmClient, config: Config, input: NoteReadInput): Promise<{ facts: NoteFact[]; unquoted: number; output: unknown }> {
  const { output } = await llm.structuredCall(noteFactsRequest(config, input));
  return { ...noteFactsFrom(output, config, input.note.body, input.noteCap), output };
}

// ---------------------------------------------------------------------------
// Sweep orchestration (v1.6)
// ---------------------------------------------------------------------------

/** Structural subset of CoreDeps — declared here (not imported) to avoid a
 *  module cycle with core.ts, which imports runMemorySweep. */
export interface MemorySweepDeps {
  engine: Engine;
  llm: LlmClient;
  config: Config;
  queue: CurationQueue;
  db?: Database.Database;
  usage?: UsageReporter;
  recorder?: ActionRecorder;
}

export interface SweepNoteOutcome {
  note: string;
  results: MemoryWriteResult[];
}

export interface MemorySweepResult {
  /** false = gated off before doing anything (disabled / no allowlist / no db). */
  ran: boolean;
  detail?: string;
  dryRun: boolean;
  scanned: number;
  skippedLedger: number;
  /** Notes with no content_hash — unledgerable, warn-once skip (never an error: an
   *  error would pin the watermark and re-warn nightly until the note ages out). */
  skippedNoHash: number;
  /** Notes with malformed capture markers are skipped without exposing generated content to the model. */
  skippedMalformedCaptureMarkers: number;
  deferred: number;
  errors: number;
  /** Set when the stage stopped early because its model kept rejecting the request (#254). */
  stopped?: string;
  written: number;
  /** Facts dropped because their quote is not in the note word for word. */
  unquoted: number;
  /** Facts the Engine's consolidation model judged already known: nothing written (#298). */
  alreadyKnown: number;
  /** Memories the Engine added without merging because its consolidation call failed; it
   *  puts them in line for the memory check (#346). */
  unmerged: number;
  duplicates: number;
  previews: number;
  /** Live vault-scoped curator memory count (stock observability), when known. */
  liveMemoryTotal: number | null;
  notes: SweepNoteOutcome[];
}

const SWEEP_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The order the sweep reads its candidates in: newest note first, by when the Engine first saw
 * it (`created_at`), then by file time. The caps leave the tail for a later run, so the order is
 * which notes wait. By file time alone, an old note that a small edit just touched (the link sweep
 * adds links to older notes every night) went ahead of recent meetings still waiting. A note the
 * Engine gives no `created_at` (an older Engine) counts by its file time. A full tie keeps the
 * listing's order (the sort is stable).
 */
export function newestNotesFirst(a: ChangedNodeRef, b: ChangedNodeRef): number {
  const firstSeen = (ref: ChangedNodeRef): number => ref.created_at ?? ref.file_mtime ?? 0;
  return firstSeen(b) - firstSeen(a) || (b.file_mtime ?? 0) - (a.file_mtime ?? 0);
}

/** No provider text: only the match on it leaves the failure (#342, #346). */
export const ENGINE_KEY_SPENT_STOP = "memory sweep stopped: the Engine's consolidation key is out of budget, so new memories "
  + 'would not be merged; the rest is retried next run, and memories already added unmerged wait for the memory check (check-memories)';

/** Default per-run cap on extraction calls (the memorySweepExtractionCap setting),
 *  one per changed note. Candidates arrive newest first, so new notes go first
 *  and a backlog drains over several runs instead of spending the day's budget in one. */
export const SWEEP_EXTRACTION_CAP = 50;

function emptyResult(dryRun: boolean, detail?: string): MemorySweepResult {
  return {
    ran: false, dryRun, scanned: 0, skippedLedger: 0, skippedNoHash: 0, skippedMalformedCaptureMarkers: 0, deferred: 0, errors: 0,
    written: 0, unquoted: 0, alreadyKnown: 0, unmerged: 0, duplicates: 0, previews: 0, liveMemoryTotal: null, notes: [],
    ...(detail !== undefined ? { detail } : {}),
  };
}

function warnSweep(msg: string, err: unknown): void {
  console.warn(`[curator] memory sweep: ${msg}${err ? `: ${err instanceof Error ? err.message : String(err)}` : ''}`);
}

/**
 * The v1.6 automatic memory collection sweep. Final phase of the nightly run:
 * enumerates allowlisted nodes changed since the watermark, skips ledger-matched
 * content, LLM-extracts durable facts per note, and persists them as vault-scoped
 * curator memories with provenance. Serialized through the curation queue and
 * NEVER rejects — every failure is captured in the result and logged.
 */
/** Whether notes are read for memories: turned on, and with something named to read. */
export function sweepsNotes(config: Config): boolean {
  return config.memorySweepEnabled && config.memorySweepTypes.length + config.memorySweepPaths.length > 0;
}

export async function runMemorySweep(deps: MemorySweepDeps, opts: { dryRun: boolean; trigger: RunTrigger }): Promise<MemorySweepResult> {
  const { config, db } = deps;
  if (!config.memorySweepEnabled) return emptyResult(opts.dryRun);
  if (config.memorySweepTypes.length === 0 && config.memorySweepPaths.length === 0) {
    return emptyResult(opts.dryRun, 'no allowlist configured');
  }
  if (!db) return emptyResult(opts.dryRun, 'no curator db');

  return deps.queue.enqueue('memory-sweep', async () => {
    const runRef = randomUUID();
    deps.usage?.setContext({ project: 'memory-sweep', runRef, purpose: 'memory-sweep' });
    deps.recorder?.setContext({ runRef, trigger: opts.trigger, fn: 'memory-sweep' });
    try {
      const r = await sweep(deps, db, opts.dryRun, runRef);
      emitMemorySummary(deps, r);
      return r;
    } catch (err) {
      warnSweep('failed', err);
      const r = { ...emptyResult(opts.dryRun, err instanceof Error ? err.message : String(err)), ran: true, errors: 1 };
      emitMemorySummary(deps, r);
      return r;
    } finally {
      deps.usage?.setContext(null);
      deps.recorder?.setContext(null);
    }
  });
}

/** A changed note, read from the Engine and ready to be read by the model. */
export interface NoteToRead {
  ref: ChangedNodeRef;
  hash: string;
  body: string;
  date: string | null;
}

/**
 * One run over the changed notes: which are to be read, what was saved from each, and how far the
 * watermark may move. The sweep reads them one by one; the nightly check sends them together and
 * saves each answer as it comes.
 */
export class NoteSweep {
  readonly result: MemorySweepResult;
  /** Fact cap or a budget hit: every later note that needs reading waits whole. */
  halted = false;
  private readonly startedAt = new Date().toISOString();
  private since = '';
  /** Whether changed notes may be missing from the listing; so until there is one. */
  private truncated = true;
  private capLeft: number;
  private extractionsLeft: number;
  /** The notes this run leaves unread, by file time: the watermark may move up to the oldest, never past it. */
  private readonly unfinished = new Map<string, number | undefined>();

  constructor(private readonly deps: Pick<MemorySweepDeps, 'engine' | 'config'>, private readonly db: Database.Database, private readonly dryRun: boolean, readonly runRef: string,
    /** Whether `memorySweepCap` holds. Not when the notes are read together: their answers are paid for before
     *  the first is counted, and nothing is merged when it is saved, so a spent Engine key stops nothing either. */
    private readonly capped = true) {
    this.result = { ...emptyResult(dryRun), ran: true };
    this.capLeft = capped ? deps.config.memorySweepCap : Infinity;
    this.extractionsLeft = deps.config.memorySweepExtractionCap ?? SWEEP_EXTRACTION_CAP;
  }

  /** The notes changed since the last run, newest first. */
  async candidates(): Promise<ChangedNodeRef[]> {
    const { engine, config } = this.deps;
    this.since = config.memorySweepSince
      ?? lastSweepAt(this.db)
      ?? new Date(Date.now() - SWEEP_LOOKBACK_MS).toISOString();
    const { nodes: changed, truncated } = await engine.listChangedNodes({
      types: config.memorySweepTypes,
      pathPrefixes: config.memorySweepPaths,
      modifiedSince: this.since,
    });
    this.truncated = truncated;
    // The curator's own journal is a log of its runs, not a source of facts, and
    // it changes every night.
    const candidates = changed.filter(ref => !isJournalNoteTitle(ref.title)).sort(newestNotesFirst);
    this.result.scanned = candidates.length;
    // For the report only.
    try {
      this.result.liveMemoryTotal = (await engine.listMemoriesWithTotal({ source: 'curator', scope: 'vault', limit: 1 })).total;
    } catch (err) {
      warnSweep('live memory count unavailable', err);
    }
    return candidates;
  }

  leave(ref: ChangedNodeRef): void {
    this.unfinished.set(ref.id, ref.file_mtime);
  }

  /** A prepared note that no model will read tonight: it waits, and leaves its place among the night's readings to another. */
  notRead(): void {
    this.result.deferred += 1;
    this.extractionsLeft += 1;
  }

  /** The note as the model is to read it; null when it needs no reading, or waits for a later run. */
  async prepare(ref: ChangedNodeRef): Promise<NoteToRead | null> {
    const { engine, config } = this.deps;
    const { result } = this;
    let node: EngineNode;
    try {
      node = await engine.getNode(ref.id);
    } catch (err) {
      result.errors += 1;
      this.leave(ref);
      warnSweep(`read failed for "${ref.title}"`, err);
      return null;
    }
    const hash = node.metadata?.content_hash;
    if (!hash) {
      result.skippedNoHash += 1;
      warnSweep(`no content_hash for "${ref.title}" — skipped`, null);
      return null;
    }
    if (ledgerHash(this.db, ref.id) === hash) {
      result.skippedLedger += 1;
      return null;
    }

    const stripped = stripCaptureBlocksForMemory(node.body ?? '');
    if (!stripped.ok) {
      result.skippedMalformedCaptureMarkers += 1;
      warnSweep(`malformed capture markers for "${ref.title}" (${ref.file_path}) — skipped`, stripped.diagnostic);
      return null;
    }

    // Past either run cap, a note that needs extraction stays unledgered for a later run.
    if (this.halted || this.extractionsLeft <= 0) {
      result.deferred += 1;
      this.leave(ref);
      return null;
    }

    this.extractionsLeft -= 1; // the extraction call is the capped unit, whether it succeeds or fails
    return { ref, hash, body: stripped.body, date: noteDate(node.fields, ref.title, vaultOf(config).dateField) };
  }

  /** Writes what a note said and marks it read at that version; `errors` are failures it had before this. */
  async save(ref: ChangedNodeRef, hash: string, facts: readonly NoteFact[], errors = 0): Promise<void> {
    const { result } = this;
    result.errors += errors;

    // Note-granular run cap: a note whose facts don't all fit is deferred WHOLE
    // (stays unledgered, retries next run), and no further notes are extracted.
    if (facts.length > this.capLeft) {
      result.deferred += 1;
      this.halted = true;
      this.leave(ref);
      return;
    }

    const writes = await persistSweepMemories(this.deps.engine, facts, {
      dryRun: this.dryRun,
      evidence: { node_id: ref.id, hash },
      runRef: this.runRef,
    });
    this.capLeft -= facts.length;
    result.written += writes.filter(w => w.action === 'created').length;
    result.alreadyKnown += writes.filter(w => w.action === 'noop').length;
    result.duplicates += writes.filter(w => w.action === 'duplicate').length;
    result.previews += writes.filter(w => w.action === 'preview').length;
    const writeErrors = writes.filter(w => w.action === 'error').length;
    result.errors += writeErrors;
    if (writes.length > 0) result.notes.push({ note: ref.title, results: writes });

    // A spent Engine key fails every later merge too, and the Engine would keep adding memories
    // unmerged, so stop here as for the Curator's own key (#346). This note's facts are written,
    // so it is ledgered below; its unmerged memories wait for the memory check.
    const unmerged = writes.filter(w => w.consolidationFailure !== undefined);
    result.unmerged += unmerged.length;
    if (this.capped && !this.halted && unmerged.some(w => SPEND_LIMIT_TEXT.test(w.consolidationFailure ?? ''))) {
      this.halted = true;
      result.stopped = ENGINE_KEY_SPENT_STOP;
      console.warn(`[curator] ${ENGINE_KEY_SPENT_STOP}`);
    }

    // Ledger only a fully-processed note in a live run. An error
    // leaves it unledgered so it retries; a zero-fact note IS processed (ledgered).
    if (writeErrors > 0 || errors > 0) this.leave(ref);
    else {
      this.unfinished.delete(ref.id);
      if (!this.dryRun) upsertLedger(this.db, ref.id, hash, new Date().toISOString());
    }
  }

  /**
   * Watermark advances to sweep-START on a complete pass, otherwise only up to
   * the oldest unprocessed note: deferred or errored notes are unledgered, so
   * they must stay inside the next run's (inclusive) modified_since window. An
   * unprocessed note with no known mtime, or a truncated candidate scan (unseen
   * nodes exist), keeps the watermark where it is.
   */
  finish(): MemorySweepResult {
    const left = [...this.unfinished.values()];
    if (!this.dryRun && !this.truncated && !left.includes(undefined)) {
      setLastSweepAt(this.db, new Date(Math.min(Date.parse(this.startedAt), ...left as number[])).toISOString());
    }
    logSummary(this.result, this.since);
    return this.result;
  }
}

async function sweep(deps: MemorySweepDeps, db: Database.Database, dryRun: boolean, runRef: string): Promise<MemorySweepResult> {
  const { engine, llm, config } = deps;
  const model = jobModel(config, 'memorySweepModel');
  const breaker = new RejectionBreaker('memory sweep', model);
  const notes = new NoteSweep(deps, db, dryRun, runRef);
  const { result } = notes;
  for (const ref of await notes.candidates()) {
    const note = await notes.prepare(ref);
    if (note === null) continue;

    let extracted;
    try {
      extracted = await extractNoteFacts(llm, config, {
        model, note: { title: ref.title, file_path: ref.file_path, body: note.body, date: note.date },
        noteCap: config.memorySweepNoteCap,
      });
      breaker.succeeded();
      result.unquoted += extracted.unquoted;
    } catch (err) {
      notes.leave(ref);
      const budgetStop = breaker.budgetStop(err);
      if (budgetStop) {
        notes.halted = true; result.deferred += 1; result.stopped = budgetStop; console.warn(`[curator] ${budgetStop}`);
        continue;
      }
      result.errors += 1;
      warnSweep(`extraction failed for "${ref.title}"`, err);
      const stop = breaker.failed(err);
      if (stop) { notes.halted = true; result.stopped = stop; console.warn(`[curator] ${stop}`); }
      continue;
    }

    // The memories it gave before go in line for the memory check, which reads them against the note as it is now.
    let errors = 0;
    if (!dryRun) {
      try {
        await engine.noteReadAgain(ref.id);
      } catch (err) {
        errors = 1;
        warnSweep(`the earlier memories of "${ref.title}" were not put in line for the memory check`, err);
      }
    }
    await notes.save(ref, note.hash, extracted.facts, errors);
  }
  return notes.finish();
}

function logSummary(r: MemorySweepResult, since: string): void {
  console.log(
    `[curator] memory sweep${r.dryRun ? ' (dry-run)' : ''}: ${r.scanned} scanned since ${since}, ` +
    `${r.skippedLedger} unchanged, ${r.written} written, ${r.alreadyKnown} already known, ${r.previews} would-write, ` +
    `${r.duplicates} duplicate, ${r.deferred} deferred, ${r.errors} errors` +
    (r.unquoted > 0 ? `, ${r.unquoted} dropped (quote not in the note)` : '') +
    (r.unmerged > 0 ? `, ${r.unmerged} added without merging` : '') +
    (r.skippedNoHash > 0 ? `, ${r.skippedNoHash} skipped (no content_hash)` : '') +
    (r.skippedMalformedCaptureMarkers > 0 ? `, ${r.skippedMalformedCaptureMarkers} skipped (malformed capture markers)` : '') +
    (r.liveMemoryTotal !== null ? `; live curator vault memories: ${r.liveMemoryTotal}` : ''),
  );
  if (r.dryRun) {
    for (const n of r.notes) {
      for (const w of n.results) console.log(`[curator]   would persist (${n.note}): ${w.content}`);
    }
  }
}

export function emitMemorySummary(deps: Pick<MemorySweepDeps, 'recorder'>, r: MemorySweepResult): void {
  if (!r.ran) return;
  const line =
    `${r.scanned} scanned, ${r.written} written, ${r.alreadyKnown} already known, ${r.duplicates} duplicate, ` +
    `${r.deferred} deferred, ${r.errors} errors` +
    (r.unquoted > 0 ? `, ${r.unquoted} dropped because the note does not say it in those words` : '') +
    (r.unmerged > 0 ? `, ${r.unmerged} added without merging` : '') +
    (r.liveMemoryTotal !== null ? `; live curator memories: ${r.liveMemoryTotal}` : '') +
    (r.stopped ? `; ${r.stopped}` : '');
  deps.recorder?.summary('memory-sweep', line, {
    written: r.written,
    unquoted: r.unquoted,
    alreadyKnown: r.alreadyKnown,
    unmerged: r.unmerged,
    duplicates: r.duplicates,
    deferred: r.deferred,
    errors: r.errors,
    skippedMalformedCaptureMarkers: r.skippedMalformedCaptureMarkers,
  }, r.dryRun);
}
