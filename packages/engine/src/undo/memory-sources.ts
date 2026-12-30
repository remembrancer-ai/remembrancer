// src/undo/memory-sources.ts
//
// Memory sources an operation moves (Codex on #923).
//
// A merge points the sources drawn from a merged note at the kept note, and folds two into one
// where a memory has both. Undo restores notes, whose snapshots hold no memory rows, so before it
// changes anything the merge records the rows of both notes as they are, and a restore puts them
// back. As with `memory-subjects.ts`, the memories' own `evidence_node_id` stays on the kept note.
// What a merged note raised about a memory, for the check or for the owner, goes back to it the same
// way (Codex on #924), kept in the same table under a key of its own.

import type Database from 'better-sqlite3';
import { SOURCE_DETAILS, type SourceRow } from '../memories/sources.js';
import type { DueReason } from '../memories/attention.js';
import { openQuestionOf, type OpenQuestion } from '../memories/owner-word.js';

const hasTable = (db: Database.Database): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'undo_memory_sources'").get() !== undefined;

type Row = SourceRow & { memory_id: number; source_key: string };

/** The key of what notes had raised about a memory, beside the keys of its sources. */
const RAISED = 'raised';
/** `merged`: the notes folded into the kept one. Missing on a merge from before #926. */
interface Raised { reasons: DueReason[]; question: OpenQuestion | null; merged?: string[] }
const raisedOn = `SELECT m.id, a.due_json, m.open_question_json FROM memories m LEFT JOIN memory_attention a ON a.memory_id = m.id`;
type RaisedRow = { id: number; due_json: string | null; open_question_json: string | null };
const readRaised = (row: RaisedRow): Raised => ({
  reasons: row.due_json === null ? [] : JSON.parse(row.due_json) as DueReason[],
  question: openQuestionOf(row),
});

/** Record, under an operation, what the memories drawn from `mergedIds` keep of those notes and of `keptId`. */
export function captureMemorySources(db: Database.Database, operationId: string, keptId: string, mergedIds: readonly string[]): void {
  if (!hasTable(db)) return;
  const keys = mergedIds.map((id) => `note:${id}`);
  const marks = keys.map(() => '?').join(', ');
  const rows = db.prepare(
    `SELECT * FROM memory_sources WHERE source_key IN (${[...keys.map(() => '?'), '?'].join(', ')})
        AND memory_id IN (SELECT memory_id FROM memory_sources WHERE source_key IN (${marks}))`,
  ).all(...keys, `note:${keptId}`, ...keys) as Row[];
  const add = db.prepare('INSERT OR IGNORE INTO undo_memory_sources (operation_id, memory_id, source_key, kept_id, row_json) VALUES (?, ?, ?, ?, ?)');
  for (const row of rows) add.run(operationId, row.memory_id, row.source_key, keptId, JSON.stringify(row));
  const merged = new Set(mergedIds);
  for (const row of db.prepare(`${raisedOn} WHERE a.due_json IS NOT NULL OR m.open_question_json IS NOT NULL`).all() as RaisedRow[]) {
    const raised = readRaised(row);
    if (![...raised.reasons.map((reason) => reason.note_id), raised.question?.node_id].some((id) => id !== undefined && merged.has(id))) continue;
    add.run(operationId, row.id, RAISED, keptId, JSON.stringify({ ...raised, merged: [...mergedIds] }));
  }
}

/** Give what the merged notes had raised back to them, as far as it still stands. */
function restoreRaised(db: Database.Database, memoryId: number, keptId: string, was: Raised): void {
  const row = db.prepare(`${raisedOn} WHERE m.id = ?`).get(memoryId) as RaisedRow | undefined;
  if (!row) return;
  const { reasons, question } = readRaised(row);
  // What a third note had raised was never moved.
  const moved = (id: string | undefined): id is string => id !== undefined && id !== keptId && (was.merged === undefined || was.merged.includes(id));
  for (const then of was.reasons) {
    if (!moved(then.note_id)) continue;
    const same = reasons.filter((one) => one.why === then.why && one.note_id === keptId);
    // The kept note may have said so itself.
    if (same.length > was.reasons.filter((one) => one.why === then.why && one.note_id === keptId).length) same[0]!.note_id = then.note_id;
  }
  db.prepare('UPDATE memory_attention SET due_json = ? WHERE memory_id = ? AND due_json IS NOT NULL').run(JSON.stringify(reasons), memoryId);
  if (question && was.question && moved(was.question.node_id) && question.node_id === keptId && question.since === was.question.since) {
    db.prepare('UPDATE memories SET open_question_json = ? WHERE id = ?').run(JSON.stringify({ ...question, node_id: was.question.node_id }), memoryId);
  }
}

/**
 * Put the recorded rows back: the merged notes' as they were, and the kept note's without what the
 * merge added to it. What a reading has written there since stays, also when it says the same: the
 * version it was read in is another one then. A purged memory is left out.
 */
export function restoreMemorySources(db: Database.Database, operationId: string): void {
  if (!hasTable(db)) return;
  for (const { memory_id, kept_id, row_json } of db.prepare('SELECT memory_id, kept_id, row_json FROM undo_memory_sources WHERE operation_id = ? AND source_key = ?').all(operationId, RAISED) as Array<{ memory_id: number; kept_id: string; row_json: string }>) {
    restoreRaised(db, memory_id, kept_id, JSON.parse(row_json) as Raised);
  }
  const recorded = db.prepare('SELECT memory_id, kept_id, row_json FROM undo_memory_sources WHERE operation_id = ? AND source_key <> ?').all(operationId, RAISED) as Array<{ memory_id: number; kept_id: string; row_json: string }>;
  const byMemory = new Map<number, { keptKey: string; rows: Row[] }>();
  for (const { memory_id, kept_id, row_json } of recorded) {
    const entry = byMemory.get(memory_id) ?? { keptKey: `note:${kept_id}`, rows: [] };
    entry.rows.push(JSON.parse(row_json) as Row);
    byMemory.set(memory_id, entry);
  }
  const exists = db.prepare('SELECT 1 FROM memories WHERE id = ?');
  const read = db.prepare('SELECT * FROM memory_sources WHERE memory_id = ? AND source_key = ?');
  const insert = db.prepare(
    `INSERT OR IGNORE INTO memory_sources (memory_id, source_key, kind, node_id, ref, hash, quote, said_by, standing, reach, added_at)
     VALUES (@memory_id, @source_key, @kind, @node_id, @ref, @hash, @quote, @said_by, @standing, @reach, @added_at)`,
  );
  for (const [memoryId, { keptKey, rows }] of byMemory) {
    if (exists.get(memoryId) === undefined) continue;
    const kept = rows.find((row) => row.source_key === keptKey);
    const merged = rows.filter((row) => row.source_key !== keptKey);
    const now = read.get(memoryId, keptKey) as Row | undefined;
    // The kept note's own row keeps its version through a merge, and a moved one brings a merged note's.
    const asMerged = now !== undefined && (kept ? [kept] : merged).some((row) => row.hash === now.hash);
    if (now && asMerged) {
      const added = SOURCE_DETAILS.filter((detail) => (kept?.[detail] ?? null) === null && merged.some((row) => row[detail] === now[detail]));
      if (kept) {
        for (const detail of added) db.prepare(`UPDATE memory_sources SET ${detail} = NULL WHERE memory_id = ? AND source_key = ?`).run(memoryId, keptKey);
      } else if (added.length === SOURCE_DETAILS.length) {
        db.prepare('DELETE FROM memory_sources WHERE memory_id = ? AND source_key = ?').run(memoryId, keptKey);
      }
    }
    for (const row of merged) insert.run(row);
  }
}
