import type Database from 'better-sqlite3';
import { evidenceNoteDate, markChangedBy, recordMemoryHistory } from './service.js';
import { endedPlans, type EndedPlan } from './ended-plans.js';
import { subjectMatcher } from './subject-match.js';
import { addSubjects, type ResolvedSubject } from './subjects.js';
import { noteDateOf, statedDateOf } from './tidy-dates.js';

/**
 * Everything that can be improved in the memories with no model, checked at once and written as one
 * run that can be taken back (the web app's "Tidy up"; owner, 2026-12-23). It replaced three jobs,
 * one for each group, and the rules are theirs:
 *
 * - **subjects:** the notes a memory's text names (`subject-match.ts`), for the memories that are
 *   live after the run and have none.
 * - **dates:** the source note's day, then the time the text states over that (`tidy-dates.ts`).
 *   A memory the owner settled keeps its date.
 * - **ended:** facts retired as contradicted before a contradiction ended them (`ended-plans.ts`).
 *   A memory it brings back also gets its subjects and its date, when those groups are chosen, and
 *   still counts in this one only. Its end rests on the date the memory that replaced it should
 *   have, chosen or not: nothing works the end out again later.
 *
 * A memory changes once in a run, whatever groups it is in: one `memory_history` row (reason
 * `TIDIED`) keeps what every one of them replaced, and the run is that row's time, shared by all its
 * rows. `undoTidy` puts a run back on each memory nothing has changed since (`UNTOUCHED`). The runs
 * of the older jobs are listed and undone the same way (`EARLIER_JOBS`), except the subjects', which
 * left no history rows.
 */

export const TIDY_GROUPS = ['subjects', 'dates', 'ended'] as const;
export type TidyGroup = (typeof TIDY_GROUPS)[number];

/** The reason on the history row of each memory a run changes. */
export const TIDIED = 'tidied';
/** The reason on the history row of each memory put back; its `previous.run` names the run. */
export const TIDIED_UNDONE = 'tidied-undone';
/** The reasons on the rows of the jobs this replaced (dates by note, dates by text, ended facts):
 *  each kept what it replaced as a run does here, one time for all its rows. */
const EARLIER_JOBS = ['dated-by-note', 'dated-by-text', 'retired-as-contradicted-ended'] as const;
const RUN_REASONS = [TIDIED, ...EARLIER_JOBS].map((reason) => `'${reason}'`).join(', ');

/** Whether nothing has changed memory `m` since the run that wrote history row `h`. The owner's word
 *  can be marked without moving `updated_at`; a date or an end they have since settled stays. */
const UNTOUCHED = `(m.updated_at = h.changed_at AND h.id = (SELECT max(n.id) FROM memory_history n WHERE n.memory_id = h.memory_id)
  AND (m.owner_word_json IS NULL OR (json_type(h.previous_json, '$.valid_at') IS NULL AND json_type(h.previous_json, '$.expired_at') IS NULL)))`;
/** Whether that run was taken back on `m`. */
const UNDONE = `EXISTS (SELECT 1 FROM memory_history u WHERE u.memory_id = h.memory_id AND u.reason = '${TIDIED_UNDONE}' AND json_extract(u.previous_json, '$.run') = h.changed_at)`;

/** How many runs a reply lists, newest first. */
const RUNS_LISTED = 10;

interface DateChange { before: string | null; after: string; /** The note that dates it. */ note?: string; /** The wording in its text that dates it. */ stated?: string; /** Both given when a stated time changes the metadata. */ metadata?: Record<string, unknown> | null; metadataJson?: string | null }
interface TidyChange { id: number; content: string; subjects?: ResolvedSubject[]; date?: DateChange; ended?: EndedPlan }

export interface TidySample {
  memory_id: number;
  content: string;
  /** subjects: the notes it would be about. */
  subjects?: string[];
  /** dates: the date it has and gets, and where that comes from. */
  valid_at_before?: string | null;
  valid_at_after?: string;
  note_title?: string | null;
  stated?: string;
  /** ended: until when it was true. */
  invalid_at?: string;
}

export interface TidyRun {
  /** When it ran, which names it. */
  run: string;
  memories: number;
  /** Those nothing has changed since, which an undo puts back. */
  can_undo: number;
  undone: number;
}

export interface TidyResult {
  dry_run: boolean;
  /** Live memories. */
  memories_read: number;
  /** Memories that change, each counted once however many groups it is in. */
  memories: number;
  groups: Partial<Record<TidyGroup, { memories: number; samples: TidySample[] }>>;
  /** The run just written, for `undo`; none when nothing changed. */
  run?: string;
  /** Earlier runs, newest first. */
  runs: TidyRun[];
}

interface Row { id: number; content: string; created_at: string; valid_at: string | null; metadata_json: string | null; evidence_kind: string | null; evidence_node_id: string | null; settled: 0 | 1; about: 0 | 1; live: 0 | 1 }

/** The date a memory gets: its note's day, then the time its text states before that. */
function dateChange(row: Row, dayOf: (nodeId: string) => string | null, titleOf: (nodeId: string) => string | null): DateChange | undefined {
  const source = row.evidence_kind === 'note' ? row.evidence_node_id : null;
  const day = source === null ? null : dayOf(source);
  const byNote = day === null ? null : noteDateOf(row, day);
  const stated = statedDateOf({ ...row, valid_at: byNote ?? row.valid_at });
  if (stated !== null) {
    return { before: row.valid_at, after: stated.validAt, stated: stated.wording, metadata: stated.metadata, metadataJson: stated.metadataJson };
  }
  return byNote === null ? undefined : { before: row.valid_at, after: byNote, note: titleOf(source!) ?? undefined };
}

function plan(db: Database.Database, groups: readonly TidyGroup[]): { read: number; changes: TidyChange[] } {
  const rows = db.prepare(
    `SELECT id, content, created_at, valid_at, metadata_json, evidence_kind, evidence_node_id, owner_word_json IS NOT NULL AS settled,
            EXISTS (SELECT 1 FROM memory_subjects s WHERE s.memory_id = m.id) AS about, expired_at IS NULL AS live
       FROM memories m WHERE expired_at IS NULL OR (expire_reason = 'contradicted' AND owner_word_json IS NULL) ORDER BY id`,
  ).all() as Row[];
  const days = new Map<string, string | null>();
  const dayOf = (nodeId: string): string | null => {
    if (!days.has(nodeId)) days.set(nodeId, evidenceNoteDate(db, nodeId));
    return days.get(nodeId)!;
  };
  const title = db.prepare<[string], { title: string | null }>('SELECT title FROM nodes WHERE id = ?');
  const matches = groups.includes('subjects') ? subjectMatcher(db) : null;
  const dates = new Map<number, DateChange>();
  if (groups.includes('dates') || groups.includes('ended')) for (const row of rows) {
    const date = row.settled === 0 ? dateChange(row, dayOf, (nodeId) => title.get(nodeId)?.title ?? null) : undefined;
    if (date !== undefined) dates.set(row.id, date);
  }
  const after = new Map([...dates].map(([id, date]) => [id, date.after]));
  const ended = new Map(!groups.includes('ended') ? [] : endedPlans(db, { replacement: after, ...(groups.includes('dates') ? { own: after } : {}) }).map((end) => [end.row.id, end]));
  const changes = rows.flatMap((row): TidyChange[] => {
    const end = ended.get(row.id);
    if (row.live === 0 && end === undefined) return [];
    const subjects = matches === null || row.about === 1 ? [] : matches(row);
    const date = groups.includes('dates') ? dates.get(row.id) : undefined;
    if (subjects.length === 0 && date === undefined && end === undefined) return [];
    return [{ id: row.id, content: row.content, ...(subjects.length > 0 ? { subjects } : {}), ...(date !== undefined ? { date } : {}), ...(end !== undefined ? { ended: end } : {}) }];
  });
  return { read: rows.filter((row) => row.live === 1).length, changes };
}

function sampleOf(change: TidyChange, group: TidyGroup): TidySample {
  const content = change.content.length > 200 ? `${change.content.slice(0, 199)}…` : change.content;
  const base = { memory_id: change.id, content };
  if (group === 'subjects') return { ...base, subjects: change.subjects!.map((subject) => subject.name) };
  if (group === 'ended') return { ...base, invalid_at: change.ended!.invalidAt };
  const { before, after, note, stated } = change.date!;
  return { ...base, valid_at_before: before, valid_at_after: after, ...(stated !== undefined ? { stated } : { note_title: note ?? null }) };
}

const inGroup = (change: TidyChange, group: TidyGroup): boolean =>
  change.ended !== undefined ? group === 'ended' : (group === 'subjects' ? change.subjects : group === 'dates' ? change.date : undefined) !== undefined;

/** Write one memory's part of the run; what it replaced goes in its history row. */
function apply(db: Database.Database, change: TidyChange, run: string, changedBy: string | undefined): void {
  const previous: Record<string, unknown> = {};
  if (change.ended) {
    const { row, invalidAt } = change.ended;
    db.prepare('UPDATE memories SET expired_at = NULL, expire_reason = NULL, invalid_at = ? WHERE id = ?').run(invalidAt, change.id);
    Object.assign(previous, { expired_at: row.expired_at, expire_reason: row.expire_reason, invalid_at: row.invalid_at, superseded_by: row.superseded_by });
  }
  if (change.date) {
    db.prepare('UPDATE memories SET valid_at = ? WHERE id = ?').run(change.date.after, change.id);
    previous.valid_at = change.date.before;
    if (change.date.metadataJson !== undefined) {
      db.prepare('UPDATE memories SET metadata_json = ? WHERE id = ?').run(change.date.metadataJson, change.id);
      previous.metadata = change.date.metadata;
    }
  }
  if (change.subjects) {
    addSubjects(db, change.id, change.subjects, 'match', run);
    previous.subjects = [];
  }
  db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(run, change.id);
  recordMemoryHistory(db, change.id, change.ended ? 'ended' : 'edited', TIDIED, previous, run);
  if (changedBy !== undefined) markChangedBy(db, change.id, changedBy);
}

/** Check the memories, and unless `dryRun` write what the chosen groups improve, as one run. */
export function tidyMemories(
  db: Database.Database,
  opts: { dryRun: boolean; groups?: readonly TidyGroup[] | undefined; samples?: number; /** The chat client running it, marked on each memory it changes (#532). */ changedBy?: string | undefined },
): TidyResult {
  const groups = TIDY_GROUPS.filter((group) => opts.groups === undefined || opts.groups.includes(group));
  const run = (): TidyResult => {
    const { read, changes } = plan(db, groups);
    const at = new Date().toISOString();
    if (!opts.dryRun) for (const change of changes) apply(db, change, at, opts.changedBy);
    return {
      dry_run: opts.dryRun,
      memories_read: read,
      memories: changes.length,
      groups: Object.fromEntries(groups.map((group) => {
        const those = changes.filter((change) => inGroup(change, group));
        return [group, { memories: those.length, samples: those.slice(0, opts.samples ?? 8).map((change) => sampleOf(change, group)) }];
      })),
      ...(!opts.dryRun && changes.length > 0 ? { run: at } : {}),
      runs: tidyRuns(db),
    };
  };
  // One transaction: what is counted is what is written.
  return opts.dryRun ? run() : db.transaction(run)();
}

/** The runs so far, newest first, each with how much of it an undo would still put back. */
export function tidyRuns(db: Database.Database): TidyRun[] {
  return db.prepare(
    `SELECT h.changed_at AS run, count(*) AS memories, sum(${UNTOUCHED}) AS can_undo, sum(${UNDONE}) AS undone
       FROM memory_history h JOIN memories m ON m.id = h.memory_id
      WHERE h.reason IN (${RUN_REASONS}) GROUP BY h.changed_at ORDER BY h.changed_at DESC LIMIT ${RUNS_LISTED}`,
  ).all() as TidyRun[];
}

export interface TidyUndoResult {
  dry_run: boolean;
  run: string;
  /** Memories put back as they were before the run. */
  restored: number;
  /** Memories changed since the run (edited, retired, settled by the owner): left as they are. */
  changed_since: number;
  already_undone: number;
}

interface Kept { expired_at?: string; expire_reason?: string; invalid_at?: string | null; superseded_by?: number | null; valid_at?: string | null; metadata?: Record<string, unknown> | null; subjects?: [] }

/** Put one run back, on each memory nothing has changed since; null when there is no such run. */
export function undoTidy(
  db: Database.Database,
  run: string,
  opts: { dryRun: boolean; changedBy?: string | undefined },
): TidyUndoResult | null {
  const undo = (): TidyUndoResult | null => {
    const rows = db.prepare(
      `SELECT h.memory_id, h.previous_json, ${UNTOUCHED} AS untouched, ${UNDONE} AS undone
         FROM memory_history h JOIN memories m ON m.id = h.memory_id
        WHERE h.reason IN (${RUN_REASONS}) AND h.changed_at = ? ORDER BY h.memory_id`,
    ).all(run) as Array<{ memory_id: number; previous_json: string; untouched: 0 | 1; undone: 0 | 1 }>;
    if (rows.length === 0) return null;
    const result: TidyUndoResult = { dry_run: opts.dryRun, run, restored: 0, changed_since: 0, already_undone: 0 };
    const now = new Date().toISOString();
    for (const row of rows) {
      if (row.undone === 1) { result.already_undone++; continue; }
      if (row.untouched === 0) { result.changed_since++; continue; }
      result.restored++;
      if (opts.dryRun) continue;
      const kept = JSON.parse(row.previous_json) as Kept;
      const held = db.prepare('SELECT valid_at, invalid_at, metadata_json FROM memories WHERE id = ?').get(row.memory_id) as { valid_at: string | null; invalid_at: string | null; metadata_json: string | null };
      const replaced: Record<string, unknown> = { run };
      const set = (column: string, value: unknown): void => { db.prepare(`UPDATE memories SET ${column} = ? WHERE id = ?`).run(value, row.memory_id); };
      if (kept.expired_at !== undefined) {
        replaced.invalid_at = held.invalid_at;
        set('expired_at', kept.expired_at);
        set('expire_reason', kept.expire_reason);
        set('invalid_at', kept.invalid_at ?? null);
        set('superseded_by', kept.superseded_by ?? null);
      }
      if (kept.valid_at !== undefined) {
        replaced.valid_at = held.valid_at;
        set('valid_at', kept.valid_at);
      }
      if (kept.metadata !== undefined) {
        replaced.metadata = held.metadata_json === null ? null : JSON.parse(held.metadata_json) as unknown;
        set('metadata_json', kept.metadata === null ? null : JSON.stringify(kept.metadata));
      }
      if (kept.subjects !== undefined) {
        // It had none, and nothing has changed it since: what it has is the run's.
        replaced.subjects = db.prepare('SELECT name FROM memory_subjects WHERE memory_id = ?').pluck().all(row.memory_id);
        db.prepare("DELETE FROM memory_subjects WHERE memory_id = ? AND set_by = 'match' AND created_at = ?").run(row.memory_id, run);
      }
      set('updated_at', now);
      recordMemoryHistory(db, row.memory_id, 'edited', TIDIED_UNDONE, replaced, now);
      if (opts.changedBy !== undefined) markChangedBy(db, row.memory_id, opts.changedBy);
    }
    return result;
  };
  return opts.dryRun ? undo() : db.transaction(undo)();
}
