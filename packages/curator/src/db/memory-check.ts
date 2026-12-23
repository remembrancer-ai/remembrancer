import { hostname } from 'node:os';
import type Database from 'better-sqlite3';
import type { CheckResult, CheckVerdict } from '../engine.js';
import type { BatchTicket } from '../llm/types.js';
import { ownerGone, PROCESS_REF } from './dossier-builds.js';

/**
 * What the memory check keeps between a question and its answer (memory plan step 4).
 *
 * - `memory_batches`: a batch the provider took and what each of its requests asks about. Its answers
 *   can take a day, so a later check, or a later process, picks them up. Once they are in they are kept
 *   here too, paid for, and each leaves with its question when it has been used; the row goes with the
 *   last. A question asked by itself, without a batch, is a row of its own as soon as it is answered.
 * - `memory_notes_to_compare`: notes that were read and still have to be held against what is
 *   remembered, so one that found no room tonight is not forgotten. One that was compared is remembered
 *   with the version it was compared at: a note whose reading fails stays unread, and is not compared again.
 * - `memory_check_runs`: each night and each check someone asked for, with what it changed or proposes.
 */
export function createMemoryCheckTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE memory_batches (
      batch_id    TEXT PRIMARY KEY,
      run_ref     TEXT NOT NULL,
      ticket      TEXT NOT NULL,
      asks        TEXT NOT NULL,
      answers     TEXT,
      sent_at     TEXT NOT NULL,
      host        TEXT NOT NULL,
      pid         INTEGER NOT NULL,
      process_ref TEXT NOT NULL
    );
    CREATE TABLE memory_notes_to_compare (
      node_id     TEXT PRIMARY KEY,
      hash        TEXT NOT NULL,
      added_at    TEXT NOT NULL,
      compared_at TEXT
    );
    CREATE TABLE memory_check_runs (
      run_ref     TEXT PRIMARY KEY,
      mode        TEXT NOT NULL,
      limit_usd   REAL NOT NULL,
      spent_usd   REAL NOT NULL DEFAULT 0,
      started_at  TEXT NOT NULL,
      finished_at TEXT,
      undone_at   TEXT,
      undo_done_at TEXT,
      note        TEXT,
      most_changes INTEGER,
      stood       INTEGER NOT NULL DEFAULT 0,
      items       TEXT NOT NULL DEFAULT '[]',
      host        TEXT NOT NULL,
      pid         INTEGER NOT NULL,
      process_ref TEXT NOT NULL
    );
  `);
}

export interface MemoryBatchRow<Ask> {
  readonly runRef: string;
  readonly ticket: BatchTicket;
  /** By request id. */
  readonly asks: Record<string, Ask>;
  /** By request id, once they are in. */
  readonly answers?: Record<string, KeptAnswer>;
}

/** An answer as it is kept until it is used. */
export type KeptAnswer = { readonly output: unknown } | { readonly failure: string; /** It ran out of room. */ readonly cutOff: boolean };

/** The hashes notes had before the link sweep gave them links, by note, for a night's questions that were not sent yet then. */
const movedHashes = new Map<string, string>();
const movedKey = (nodeId: string, hash: string): string => `${nodeId} ${hash}`;
export const forgetMovedHashes = (): void => { movedHashes.clear(); };

export function keepMemoryBatch<Ask>(db: Database.Database, row: MemoryBatchRow<Ask>): void {
  db.prepare(`INSERT INTO memory_batches (batch_id, run_ref, ticket, asks, answers, sent_at, host, pid, process_ref)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.ticket.batchId, row.runRef, JSON.stringify(row.ticket),
    withHashes(JSON.stringify(row.asks), (note, hash) => movedHashes.get(movedKey(note, hash))).asks, row.answers ? JSON.stringify(row.answers) : null, row.ticket.sentAt, hostname(), process.pid, PROCESS_REF);
}

/** The answers to a batch are in, and paid for. */
export function keepAnswers(db: Database.Database, batchId: string, answers: Record<string, KeptAnswer>): void {
  db.prepare('UPDATE memory_batches SET answers = ? WHERE batch_id = ?').run(JSON.stringify(answers), batchId);
}

/** The next answer of a batch to use, with what it was asked about as that stands now (`moveBatchHash`); null when none is left. */
export function nextAnswer<Ask>(db: Database.Database, batchId: string): { id: string; ask: Ask; answer: KeptAnswer } | null {
  const row = db.prepare('SELECT asks, answers FROM memory_batches WHERE batch_id = ?').get(batchId) as { asks: string; answers: string | null } | undefined;
  if (!row?.answers) return null;
  const answers = JSON.parse(row.answers) as Record<string, KeptAnswer>;
  const [first] = Object.entries(JSON.parse(row.asks) as Record<string, Ask>);
  if (!first) return null;
  const [id, ask] = first;
  return { id, ask, answer: answers[id] ?? { failure: 'the provider gave no answer', cutOff: false } };
}

/** An answer has been used, or can't be: its question goes, and the row with the last one. */
export function answerUsed(db: Database.Database, batchId: string, id: string): void {
  db.transaction(() => {
    db.prepare("UPDATE memory_batches SET asks = json_remove(asks, '$.' || @id), answers = json_remove(answers, '$.' || @id) WHERE batch_id = @batchId").run({ id, batchId });
    db.prepare("DELETE FROM memory_batches WHERE batch_id = ? AND asks = '{}'").run(batchId);
  })();
}

export function dropMemoryBatch(db: Database.Database, batchId: string): void {
  db.prepare('DELETE FROM memory_batches WHERE batch_id = ?').run(batchId);
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};
/** By now a batch has ended at the provider, and the process that sent it, a CLI perhaps, has had its chance. */
export const ENDED_MS = 25 * 60 * 60_000;

/**
 * The batches still out, oldest first. `ours`: this process sent it and still counts its cost among
 * the calls in flight. `left`: the process that sent it is gone, or has not used it in a day. One of a
 * live other process is neither.
 */
export function memoryBatchesOut<Ask>(db: Database.Database, now: number = Date.now()): Array<MemoryBatchRow<Ask> & { readonly ours: boolean; readonly left: boolean }> {
  return (db.prepare('SELECT * FROM memory_batches ORDER BY sent_at, batch_id').all() as Array<{
    run_ref: string; ticket: string; asks: string; answers: string | null; sent_at: string; host: string; pid: number; process_ref: string;
  }>).map(row => ({
    runRef: row.run_ref, ticket: JSON.parse(row.ticket) as BatchTicket, asks: JSON.parse(row.asks) as Record<string, Ask>,
    ...(row.answers === null ? {} : { answers: JSON.parse(row.answers) as Record<string, KeptAnswer> }),
    ours: row.process_ref === PROCESS_REF,
    left: ownerGone({ hostName: row.host, pid: row.pid, processRef: row.process_ref }, alive) || (row.process_ref !== PROCESS_REF && now - Date.parse(row.sent_at) > ENDED_MS),
  }));
}

/** Makes a batch that a gone process left this process's own. */
export function adoptMemoryBatch(db: Database.Database, batchId: string): void {
  db.prepare('UPDATE memory_batches SET host = ?, pid = ?, process_ref = ? WHERE batch_id = ?').run(hostname(), process.pid, PROCESS_REF, batchId);
}

/** What is asked, with the hash each note was read at looked up in `now`. Not the `hash` of a memory's source: that is the version the memory was taken from. */
function withHashes(asks: string, now: (nodeId: string, hash: string) => string | undefined): { asks: string; any: boolean } {
  let any = false;
  const moved = JSON.stringify(JSON.parse(asks, function (this: { key?: unknown; node_id?: unknown; ref?: { id?: unknown } }, key, value: unknown) {
    // A source that was read names its note in its key; a note to read or to look at, and a passage, name theirs beside the hash.
    const note = key === 'note_hash' ? (typeof this.key === 'string' && this.key.startsWith('note:') ? this.key.slice(5) : undefined)
      : key === 'hash' ? this.node_id ?? this.ref?.id : undefined;
    if (typeof value !== 'string' || typeof note !== 'string') return value;
    const next = now(note, value);
    if (next === undefined) return value;
    any = true;
    return next;
  }));
  return { asks: moved, any };
}

/** A note was given links and nothing else: what is still being asked about it, or will be, is about the note as it is now. */
export function moveBatchHash(db: Database.Database, nodeId: string, readHash: string, newHash: string): boolean {
  for (const [before, now] of movedHashes) if (now === readHash && before.startsWith(movedKey(nodeId, ''))) movedHashes.set(before, newHash);
  movedHashes.set(movedKey(nodeId, readHash), newHash);
  db.prepare('UPDATE memory_notes_to_compare SET hash = ? WHERE node_id = ? AND hash = ?').run(newHash, nodeId, readHash);
  let any = false;
  for (const { batch_id, asks } of db.prepare('SELECT batch_id, asks FROM memory_batches WHERE instr(asks, ?) > 0').all(readHash) as Array<{ batch_id: string; asks: string }>) {
    const moved = withHashes(asks, (note, hash) => (note === nodeId && hash === readHash ? newHash : undefined));
    if (!moved.any) continue;
    any = true;
    db.prepare('UPDATE memory_batches SET asks = ? WHERE batch_id = ?').run(moved.asks, batch_id);
  }
  return any;
}

/** Puts a note in line to be compared, unless it was at this version. */
export function compareNote(db: Database.Database, nodeId: string, hash: string): void {
  db.prepare(`INSERT INTO memory_notes_to_compare (node_id, hash, added_at) VALUES (?, ?, ?)
    ON CONFLICT(node_id) DO UPDATE SET hash = excluded.hash, added_at = excluded.added_at, compared_at = NULL WHERE hash <> excluded.hash`).run(nodeId, hash, new Date().toISOString());
}

export function notesToCompare(db: Database.Database): Array<{ node_id: string; hash: string }> {
  return db.prepare('SELECT node_id, hash FROM memory_notes_to_compare WHERE compared_at IS NULL ORDER BY added_at, rowid').all() as Array<{ node_id: string; hash: string }>;
}

/** A note was compared at this version; one that was edited meanwhile stays in line. */
export function noteCompared(db: Database.Database, nodeId: string, hash: string): void {
  db.prepare('UPDATE memory_notes_to_compare SET compared_at = ? WHERE node_id = ? AND hash = ?').run(new Date().toISOString(), nodeId, hash);
}

/** `night`: the nightly check. `preview`: asked for, changes nothing until decided. `run`: asked for, changes at once. */
export type CheckMode = 'night' | 'preview' | 'run';

/** One change a check made or proposes. The verdict is kept while the change is only proposed. */
export interface CheckItem {
  state: 'done' | 'proposed' | 'declined' | 'undone';
  result: CheckResult;
  verdict?: CheckVerdict;
}

export interface CheckRun {
  run_ref: string;
  mode: CheckMode;
  limit_usd: number;
  spent_usd: number;
  started_at: string;
  finished_at: string | null;
  /** When someone took it back: answers that come after are not used. */
  undone_at: string | null;
  /** When the Engine had done so. Until then it is still to do, also after a restart. */
  undo_done_at: string | null;
  /** Why it stopped, when it did not reach the end. */
  note: string | null;
  /** A `run` makes this many changes itself; what it finds beyond them waits for a decision. */
  most_changes: number | null;
  /** Memories it read again and left as they were. */
  stood: number;
  items: CheckItem[];
  host: string;
  pid: number;
  process_ref: string;
}

const DAY_MS = 86_400_000;
/** Runs are kept as long as a change of theirs keeps the memory from being checked again. */
const KEEP_RUNS_MS = 90 * DAY_MS;
/** A proposal nobody decided on keeps its memory out of other checks this long. */
const PROPOSAL_WAITS_MS = 30 * DAY_MS;

const runOf = (row: Omit<CheckRun, 'items'> & { items: string }): CheckRun => ({ ...row, items: JSON.parse(row.items) as CheckItem[] });

export function startCheckRun(db: Database.Database, run: { runRef: string; mode: CheckMode; limitUsd: number; changes?: number }, now: Date = new Date()): void {
  const old = new Date(now.getTime() - KEEP_RUNS_MS).toISOString();
  db.prepare('DELETE FROM memory_check_runs WHERE started_at < ?').run(old);
  db.prepare('DELETE FROM memory_notes_to_compare WHERE compared_at < ?').run(old);
  db.prepare('INSERT INTO memory_check_runs (run_ref, mode, limit_usd, started_at, most_changes, host, pid, process_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(run.runRef, run.mode, run.limitUsd, now.toISOString(), run.mode === 'run' ? run.changes ?? null : null, hostname(), process.pid, PROCESS_REF);
}

/** Whether the process that started a run still works on it. One that never finished otherwise was cut off.
 *  Only the server runs a check someone asked for, so another process's is over; a night's is by its time too,
 *  since another program can have the old process's number, or this computer another name. */
export function checkRunGoing(run: Pick<CheckRun, 'mode' | 'finished_at' | 'started_at' | 'host' | 'pid' | 'process_ref'>, now: number = Date.now()): boolean {
  if (run.finished_at !== null) return false;
  if (run.mode !== 'night') return run.process_ref === PROCESS_REF;
  return now - Date.parse(run.started_at) < NIGHT_HANGS_MS && !ownerGone({ hostName: run.host, pid: run.pid, processRef: run.process_ref }, alive);
}

/** Longer than a night takes: one that hangs does not hold up the next. */
const NIGHT_HANGS_MS = 12 * 60 * 60_000;

/** Whether a night's check is under way, in this process or another. */
export function nightUnderWay(db: Database.Database, now: number = Date.now()): boolean {
  const rows = db.prepare("SELECT * FROM memory_check_runs WHERE mode = 'night' AND finished_at IS NULL").all() as CheckRun[];
  return rows.some(run => checkRunGoing(run, now));
}

export function checkRun(db: Database.Database, runRef: string): CheckRun | null {
  const row = db.prepare('SELECT * FROM memory_check_runs WHERE run_ref = ?').get(runRef) as Parameters<typeof runOf>[0] | undefined;
  return row ? runOf(row) : null;
}

export function recentCheckRuns(db: Database.Database, limit: number): CheckRun[] {
  return (db.prepare('SELECT * FROM memory_check_runs ORDER BY started_at DESC, rowid DESC LIMIT ?').all(limit) as Array<Parameters<typeof runOf>[0]>).map(runOf);
}

/** Adds what became of some memories to a run; nothing when the run is no longer kept. */
export function addToCheckRun(db: Database.Database, runRef: string, stood: number, items: readonly CheckItem[]): void {
  const run = checkRun(db, runRef);
  if (run) db.prepare('UPDATE memory_check_runs SET stood = ?, items = ? WHERE run_ref = ?').run(run.stood + stood, JSON.stringify([...run.items, ...items]), runRef);
}

/** Sets what became of some of a run's changes, by memory; null takes one off it. */
export function updateCheckItems(db: Database.Database, runRef: string, now: ReadonlyMap<number, CheckItem | null>): void {
  const items = (checkRun(db, runRef)?.items ?? []).flatMap(item => {
    const next = now.get(item.result.memory_id);
    return next === undefined ? [item] : next === null ? [] : [next];
  });
  db.prepare('UPDATE memory_check_runs SET items = ? WHERE run_ref = ?').run(JSON.stringify(items), runRef);
}

/** Someone takes the run back: said first, so an answer that is being used meanwhile is not left standing. */
export function markCheckRunUndone(db: Database.Database, runRef: string): void {
  db.prepare('UPDATE memory_check_runs SET undone_at = ?, undo_done_at = NULL WHERE run_ref = ?').run(new Date().toISOString(), runRef);
}

export function markUndoDone(db: Database.Database, runRef: string): void {
  db.prepare('UPDATE memory_check_runs SET undo_done_at = ? WHERE run_ref = ?').run(new Date().toISOString(), runRef);
}

/** The runs someone took back that the Engine has not taken back yet. */
export function undosToDo(db: Database.Database): string[] {
  return db.prepare('SELECT run_ref FROM memory_check_runs WHERE undone_at IS NOT NULL AND undo_done_at IS NULL').pluck().all() as string[];
}

/** What the run has cost so far. */
export function saveCheckSpend(db: Database.Database, runRef: string, spentUsd: number): void {
  db.prepare('UPDATE memory_check_runs SET spent_usd = ? WHERE run_ref = ?').run(spentUsd, runRef);
}

/** What answers cost that came after the run had ended. */
export function addCheckSpend(db: Database.Database, runRef: string, usd: number): void {
  db.prepare('UPDATE memory_check_runs SET spent_usd = spent_usd + ? WHERE run_ref = ?').run(usd, runRef);
}

export function finishCheckRun(db: Database.Database, runRef: string, spentUsd: number, note: string | null): void {
  db.prepare('UPDATE memory_check_runs SET finished_at = ?, spent_usd = ?, note = ? WHERE run_ref = ?').run(new Date().toISOString(), spentUsd, note, runRef);
}

/** What the checks someone asked for cost since a time; one that has not ended counts with its limit, and answers still out with the most they can cost. */
export function checksSpentSince(db: Database.Database, sinceIso: string): number {
  const { spent } = db.prepare("SELECT COALESCE(SUM(CASE WHEN finished_at IS NULL THEN limit_usd ELSE spent_usd END), 0) AS spent FROM memory_check_runs WHERE mode != 'night' AND started_at >= ?")
    .get(sinceIso) as { spent: number };
  const out = db.prepare(`SELECT b.ticket FROM memory_batches b JOIN memory_check_runs r ON r.run_ref = b.run_ref
    WHERE b.answers IS NULL AND r.finished_at IS NOT NULL AND r.mode != 'night' AND r.started_at >= ?`).pluck().all(sinceIso) as string[];
  return spent + out.reduce((sum, ticket) => sum + mostItCosts(JSON.parse(ticket) as BatchTicket), 0);
}

/** The worst case of a batch: what is held for it until its answers are in. */
export const mostItCosts = (ticket: BatchTicket): number => ticket.requests.reduce((sum, { worstUsd }) => sum + worstUsd, 0);

/** Memories with a change that still waits for a decision. */
export function undecidedMemories(db: Database.Database, now: Date = new Date()): number[] {
  const rows = db.prepare('SELECT * FROM memory_check_runs WHERE started_at >= ? AND undone_at IS NULL')
    .all(new Date(now.getTime() - PROPOSAL_WAITS_MS).toISOString()) as Array<Parameters<typeof runOf>[0]>;
  return rows.flatMap(row => runOf(row).items.filter(item => item.state === 'proposed').map(item => item.result.memory_id));
}
