import type Database from 'better-sqlite3';
import { effectiveSettings, type CuratorSettings } from '@vault/settings-registry';
import { getMeta, setMeta } from '../db/meta.js';
import { getStoredSettings } from '../settings/store.js';

/** Why a memory is in line when the merge check failed as it was saved (#346). */
export const NOT_COMPARED = 'it could not be compared with the others when it was saved';

const LAST_CHECK_KEY = 'memory_check.last_run';
const NIGHT_KEY = 'memory_check.night_began';
/** A nightly check that missed more nights than this is not running. */
const CHECK_STILL_RUNS_MS = 3 * 24 * 60 * 60_000;
/** Longer than a night's memory work takes. */
const NIGHT_MS = 4 * 60 * 60_000;

/**
 * The Curator's nightly check says so itself. `began`: it is about to save what the night's notes and
 * chats say, and compares that with the rest. `ran`: it did its work, or had nothing left to look at.
 */
export function noteNight(db: Database.Database, state: 'began' | 'ran', now = new Date().toISOString()): void {
  setMeta(db, state === 'ran' ? LAST_CHECK_KEY : NIGHT_KEY, now);
}

/**
 * Whether the Curator checks memories at night here: its setting is on, and it is doing so or has in
 * the last days. Only then may a new memory be saved without being compared with the others first: an
 * Engine whose Curator is off, older, or out of money compares them as they are saved, as before.
 */
export function nightlyCheckRuns(db: Database.Database, now = Date.now()): boolean {
  if (!effectiveSettings<CuratorSettings>('curator', getStoredSettings(db, 'curator')).memoryCheckEnabled) return false;
  const within = (key: string, ms: number): boolean => { const at = getMeta(db, key); return at !== null && now - Date.parse(at) <= ms; };
  return within(LAST_CHECK_KEY, CHECK_STILL_RUNS_MS) || within(NIGHT_KEY, NIGHT_MS);
}

/**
 * When each memory was last put in front of a chat, when it was last checked against its sources,
 * and whether it is due a check (memory plan steps 2 and 4). No foreign key, like the other tables
 * beside memories: a purge deletes a memory's row. `marks` counts how often a memory was put in line:
 * a check takes it out of line only for the marks it had read, so one made while a model was judging
 * the memory is kept.
 */
export function createMemoryAttention(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_attention (
      memory_id INTEGER PRIMARY KEY,
      shown_at TEXT,
      shown_count INTEGER NOT NULL DEFAULT 0,
      checked_at TEXT,
      check_outcome TEXT,
      due_at TEXT,
      due_json TEXT,
      marks INTEGER NOT NULL DEFAULT 0
    );
  `);
}

/** Why a memory is due: a note's words, or what happened to the memory. */
export interface DueReason {
  why: string;
  /** The note that raised it: the check reads its lines too. */
  note_id?: string | undefined;
  /** The memory that raised it: the check is shown that one too. */
  other_id?: number | undefined;
}
export interface DueMark extends DueReason { memory_id: number }

/** The reasons kept for one memory, the latest first. */
const MOST_REASONS = 5;
const reasonsIn = (json: string | null | undefined): DueReason[] => (json ? JSON.parse(json) as DueReason[] : []);

/** Put memories in line for the next check. The first mark keeps its place. Returns how many are in line. */
export function markDue(db: Database.Database, marks: readonly DueMark[], now = new Date().toISOString()): number {
  const read = db.prepare('SELECT a.due_json FROM memories m LEFT JOIN memory_attention a ON a.memory_id = m.id WHERE m.id = ? AND m.expired_at IS NULL AND m.invalid_at IS NULL');
  const mark = db.prepare(
    `INSERT INTO memory_attention (memory_id, due_at, due_json, marks) VALUES (@id, @now, @reasons, 1)
     ON CONFLICT(memory_id) DO UPDATE SET due_at = COALESCE(due_at, excluded.due_at), due_json = excluded.due_json, marks = marks + 1`,
  );
  return db.transaction(() => marks.filter(({ memory_id: id, why, note_id, other_id }) => {
    const row = read.get(id) as { due_json: string | null } | undefined;
    if (!row) return false;
    const reason: DueReason = { why: why.slice(0, 300), ...(note_id !== undefined ? { note_id } : {}), ...(other_id !== undefined ? { other_id } : {}) };
    const others = reasonsIn(row.due_json).filter((one) => one.why !== reason.why || one.note_id !== reason.note_id);
    mark.run({ id, now, reasons: JSON.stringify([reason, ...others].slice(0, MOST_REASONS)) });
    return true;
  }).length)();
}

/**
 * The memories a note gave, as their main source or a further one, when it was last read to say them
 * in another version than now: a note edited since may no longer do so. One the owner settled is left
 * alone.
 */
export function markFromChangedNote(db: Database.Database, nodeId: string, now = new Date().toISOString()): number {
  const ids = db.prepare(
    `SELECT m.id FROM memories m JOIN nodes n ON n.id = @note
       LEFT JOIN memory_sources s ON s.memory_id = m.id AND s.kind = 'note' AND s.node_id = @note
      WHERE m.expired_at IS NULL AND m.invalid_at IS NULL AND m.owner_word_json IS NULL
        AND ((m.evidence_kind = 'note' AND m.evidence_node_id = @note AND COALESCE(s.hash, m.evidence_hash) IS NOT n.content_hash)
          OR (s.hash IS NOT NULL AND s.hash <> n.content_hash))`,
  ).pluck().all({ note: nodeId }) as number[];
  return markDue(db, ids.map((memory_id) => ({ memory_id, why: 'its note was edited' })), now);
}

/** Why a memory is due, the latest reason first, and how often it was marked so far. */
export function dueOf(db: Database.Database, memoryId: number): { reasons: DueReason[]; marks: number } {
  const row = db.prepare('SELECT due_at, due_json, marks FROM memory_attention WHERE memory_id = ?').get(memoryId) as { due_at: string | null; due_json: string | null; marks: number } | undefined;
  return { reasons: row?.due_at ? reasonsIn(row.due_json) : [], marks: row?.marks ?? 0 };
}

/** A check is done: the memory leaves the line, unless it was marked again since `readMarks` marks. */
export function markChecked(db: Database.Database, memoryId: number, outcome: string, now: string, readMarks = Number.MAX_SAFE_INTEGER): void {
  db.prepare(
    `INSERT INTO memory_attention (memory_id, checked_at, check_outcome) VALUES (@id, @now, @outcome)
     ON CONFLICT(memory_id) DO UPDATE SET checked_at = excluded.checked_at, check_outcome = excluded.check_outcome,
       due_at = CASE WHEN marks > @read THEN due_at END, due_json = CASE WHEN marks > @read THEN due_json END`,
  ).run({ id: memoryId, now, outcome, read: readMarks });
}

/** A new version of a memory is as often shown, and as due a check, as the one it replaces. */
export function carryAttention(db: Database.Database, fromId: number, toId: number): void {
  db.prepare(
    `INSERT OR REPLACE INTO memory_attention (memory_id, shown_at, shown_count, due_at, due_json, marks)
     SELECT ?, shown_at, shown_count, due_at, due_json, marks FROM memory_attention WHERE memory_id = ?`,
  ).run(toId, fromId);
}

/** Notes were merged: what a merged one put in line, the kept one did. */
export function moveDueNote(db: Database.Database, keptId: string, mergedId: string): void {
  const rows = db.prepare('SELECT memory_id, due_json FROM memory_attention WHERE due_json IS NOT NULL AND instr(due_json, ?) > 0').all(mergedId) as Array<{ memory_id: number; due_json: string }>;
  const write = db.prepare('UPDATE memory_attention SET due_json = ? WHERE memory_id = ?');
  for (const row of rows) write.run(JSON.stringify(reasonsIn(row.due_json).map((reason) => (reason.note_id === mergedId ? { ...reason, note_id: keptId } : reason))), row.memory_id);
}

/** Days before a memory that nothing marked due is checked again; sooner when chats still show it. */
const AGAIN_AFTER = { usually: 90, shown: 30 } as const;
const daysBefore = (now: string, days: number): string => new Date(Date.parse(now) - days * 86_400_000).toISOString();

export interface CheckQueue {
  /** What to check next, first things first. */
  next: Array<{ id: number; due: boolean }>;
  /** How many are due, and how many more were never checked. */
  due: number;
  unchecked: number;
}

/**
 * What the check reads next: what is due, oldest mark first, then the memories never checked, then
 * those checked longest ago; among each, those chats show come first. What the owner settled, or has been asked about, is checked only when something newer
 * marks it.
 */
export function checkQueue(db: Database.Database, opts: { limit: number; exclude?: readonly number[] | undefined; now?: string }): CheckQueue {
  const now = opts.now ?? new Date().toISOString();
  const from = 'FROM memories m LEFT JOIN memory_attention a ON a.memory_id = m.id WHERE m.expired_at IS NULL AND m.invalid_at IS NULL';
  const untouched = 'm.owner_word_json IS NULL AND m.open_question_json IS NULL';
  const next = db.prepare(
    `SELECT m.id, a.due_at IS NOT NULL AS due ${from} AND m.id NOT IN (SELECT value FROM json_each(@exclude))
        AND (a.due_at IS NOT NULL OR (${untouched} AND (a.checked_at IS NULL OR a.checked_at < @long
          OR (a.checked_at < @lately AND a.shown_at > a.checked_at))))
      ORDER BY a.due_at IS NULL, a.due_at, a.checked_at IS NOT NULL, m.always_show DESC,
        (a.shown_at IS NOT NULL AND (a.checked_at IS NULL OR a.shown_at > a.checked_at)) DESC, a.checked_at, a.shown_count DESC, m.id DESC LIMIT @limit`,
  ).all({
    exclude: JSON.stringify(opts.exclude ?? []), limit: opts.limit, long: daysBefore(now, AGAIN_AFTER.usually), lately: daysBefore(now, AGAIN_AFTER.shown),
  }) as Array<{ id: number; due: number }>;
  const count = (where: string): number => db.prepare(`SELECT count(*) ${from} AND ${where}`).pluck().get() as number;
  return {
    next: next.map((row) => ({ id: row.id, due: row.due === 1 })),
    due: count('a.due_at IS NOT NULL'),
    unchecked: count(`a.due_at IS NULL AND a.checked_at IS NULL AND ${untouched}`),
  };
}
