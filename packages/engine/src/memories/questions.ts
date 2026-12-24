import type Database from 'better-sqlite3';
import { linkKey } from '../resolver/near-miss.js';
import { noteStillSays } from './check-packets.js';
import { markDue } from './attention.js';
import { isRuledOut, markOpen, openQuestionOf, ownerWordOf, type OpenQuestion } from './owner-word.js';
import { evidenceNoteDate, getMemoryRow, memoryRecencySql } from './service.js';
import { SubjectGuard } from './subject-guard.js';
import { subjectsOf } from './subjects.js';
import type { MemoryRow } from './types.js';

/** What only the owner can settle, as the Curator's journal puts it to them. */
export interface QuestionForOwner {
  memory_id: number;
  /** When it was raised: tells it from a later one about the same memory (`markAsked`). */
  since: string;
  content: string;
  /** The memory is what they said themselves. */
  owner_said: boolean;
  /** They said it is over. */
  over?: true;
  /** The question, when the check worded one. */
  ask?: string;
  /** What the other source says, with its note, or the memory it is, and the day that is from. */
  says: string;
  title?: string;
  other_id?: number;
  /** They have ruled that other memory out. */
  ruled_out?: true;
  day?: string;
}

/** Whether what a question rests on still stands against the memory: the other one is held true, or was ruled out; the note still says so. */
function questionHolds(db: Database.Database, question: OpenQuestion): boolean {
  if (question.memory_id === undefined) return question.node_id === undefined || noteStillSays(db, question.node_id, question.says);
  const other = getMemoryRow(db, question.memory_id);
  return other !== undefined && ((other.expired_at === null && other.invalid_at === null) || isRuledOut(other));
}

/** The question a memory carries, if what it rests on still stands. */
export function standingQuestion(db: Database.Database, row: Pick<MemoryRow, 'open_question_json'>): OpenQuestion | null {
  const question = openQuestionOf(row);
  return question && questionHolds(db, question) ? question : null;
}

/** Marks a memory open (`markOpen`), in place of a question that nothing stands behind any more. */
export function askOwner(db: Database.Database, memoryId: number, question: OpenQuestion): boolean {
  const row = getMemoryRow(db, memoryId);
  if (row?.open_question_json && !standingQuestion(db, row)) db.prepare('UPDATE memories SET open_question_json = NULL WHERE id = ?').run(memoryId);
  return markOpen(db, memoryId, question);
}

/** Closes the questions nothing stands behind any more, and has those memories checked again. Returns how many. */
export function closeDeadQuestions(db: Database.Database): number {
  const rows = db.prepare('SELECT * FROM memories WHERE open_question_json IS NOT NULL AND expired_at IS NULL').all() as MemoryRow[];
  const dead = rows.filter((row) => !standingQuestion(db, row));
  db.transaction(() => {
    const close = db.prepare('UPDATE memories SET open_question_json = NULL WHERE id = ?');
    for (const row of dead) close.run(row.id);
    markDue(db, dead.filter((row) => row.invalid_at === null).map((row) => ({ memory_id: row.id, why: 'what raised a question about it has changed' })));
  })();
  return dead.length;
}

const RECENT_DAYS = { shown: 30, noted: 90 } as const;
const MATTERS_ALWAYS = ['rule', 'preference', 'correction'];

/**
 * The open questions worth a line in the journal, those that matter most first: a newer source disagrees
 * with the owner's own word; a chat has shown the memory lately; it is a rule, a preference or a
 * correction; it is from the last months. One that is none of these waits until a chat needs it. Each is
 * put to them once, and no two at a time are about the same person, company or project, the owner's own
 * company aside. One whose other source is gone, or no longer says so, isn't put to them, nor is the other
 * side of one that was, or that they have answered. What they said is over is asked about like their own word.
 */
export function questionsForOwner(db: Database.Database, limit: number, now = new Date().toISOString()): QuestionForOwner[] {
  const since = (days: number): string => new Date(Date.parse(now) - days * 86_400_000).toISOString();
  const rows = db.prepare(
    `SELECT m.*, CASE WHEN m.owner_word_json IS NOT NULL THEN 0 WHEN a.shown_at >= @shown THEN 1
         WHEN m.category IN (${MATTERS_ALWAYS.map((category) => `'${category}'`).join(', ')}) THEN 2
         WHEN ${memoryRecencySql('m')} >= @noted THEN 3 END AS place
     FROM memories m LEFT JOIN memory_attention a ON a.memory_id = m.id
     WHERE m.open_question_json IS NOT NULL AND m.expired_at IS NULL AND (m.invalid_at IS NULL OR m.owner_word_json IS NOT NULL) AND place IS NOT NULL
     ORDER BY place, json_extract(m.open_question_json, '$.since') DESC, m.id DESC`,
  ).all({ shown: since(RECENT_DAYS.shown), noted: since(RECENT_DAYS.noted) }) as MemoryRow[];
  // As they read now: one saved by name before its note was there is about that note too (#934).
  const subjects = subjectsOf(db, rows.map((row) => row.id));
  const found: QuestionForOwner[] = [];
  const own = SubjectGuard.build(db).ownCompanies;
  const taken = new Set<string>();
  const put = new Set<number>();
  for (const row of rows) {
    if (found.length >= limit) break;
    const question = standingQuestion(db, row);
    const word = ownerWordOf(row);
    if (row.invalid_at !== null && word?.act !== 'ended') continue;
    const about = (subjects.get(row.id) ?? []).map((subject) => subject.node_id ?? linkKey(subject.name)).filter((subject) => !own.has(subject));
    if (!question || question.asked_at !== undefined || about.some((subject) => taken.has(subject))) continue;
    const other = question.memory_id === undefined ? undefined : getMemoryRow(db, question.memory_id);
    if (other) {
      const back = openQuestionOf(other);
      const sameOne = back?.memory_id === row.id && (back.asked_at !== undefined || put.has(other.id));
      const answered = !isRuledOut(other) && (ownerWordOf(other)?.at ?? '') > question.since;
      if (sameOne || answered) continue;
    }
    for (const subject of about) taken.add(subject);
    put.add(row.id);
    const title = question.node_id === undefined ? undefined
      : db.prepare('SELECT title FROM nodes WHERE id = ?').pluck().get(question.node_id) as string | null | undefined;
    const day = title ? evidenceNoteDate(db, question.node_id) : (other?.valid_at ?? other?.created_at)?.slice(0, 10) ?? null;
    found.push({
      memory_id: row.id, since: question.since, content: row.content, owner_said: word !== null, ...(row.invalid_at !== null ? { over: true as const } : {}), says: question.says,
      ...(question.ask !== undefined ? { ask: question.ask } : {}), ...(title ? { title } : {}),
      ...(other ? { other_id: other.id, ...(isRuledOut(other) ? { ruled_out: true as const } : {}) } : {}), ...(day !== null ? { day } : {}),
    });
  }
  return found;
}

/**
 * The journal has put these to the owner: it does so once. A new question about the same memory is asked
 * again, also one that came while the entry was being written (#932): `since` says when the one in the
 * entry was raised, by memory id. A Curator from before that sends none.
 */
export function markAsked(db: Database.Database, memoryIds: readonly number[], since: Readonly<Record<string, string>> = {}, now = new Date().toISOString()): number {
  const mark = db.prepare(`UPDATE memories SET open_question_json = json_set(open_question_json, '$.asked_at', @now)
    WHERE id = @id AND json_valid(open_question_json) AND (@since IS NULL OR json_extract(open_question_json, '$.since') = @since)`);
  return db.transaction(() => memoryIds.reduce((sum, id) => sum + mark.run({ now, id, since: since[String(id)] ?? null }).changes, 0))();
}
