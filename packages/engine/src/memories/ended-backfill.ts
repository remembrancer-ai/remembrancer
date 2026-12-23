import type Database from 'better-sqlite3';
import { endNoEarlierThanStart, markChangedBy, recordMemoryHistory } from './service.js';

/**
 * Ended facts for the memories retired as contradicted before #903. Since #903 a contradiction
 * ends the older memory: it stays live, read as true until its `invalid_at`, and every reader
 * shows it as a past fact. Before, both checks retired it and every reader but dossiers hid it.
 * This gives those memories the state a contradiction gives now.
 *
 * Owner's decision (2026-12-22): all of them. Measured that day on production's 194 (Claude
 * Sonnet 5.5, one label a pair): about 42% changed over time, 20% both still true, 18% partly
 * changed, 7% sources disagreeing, 7% unclear, and only about 8% wrong or repeated. The labels
 * are not used to bring any back as current: one label is right about four times in five, and a
 * wrong one would show an outdated fact as current. Ended, a wrong verdict costs a label.
 *
 * - **The end:** the `invalid_at` it has (the save-time check set one), else the replacing
 *   memory's date (`valid_at`, else when it was written), no later than the retirement, else the
 *   time it was retired; never before the memory's own start (`endNoEarlierThanStart`). An
 *   `invalid_at` equal to the retirement time to the millisecond is not a date: retirements until
 *   November 2026 stamped one so, and kept, the night a sweep ran would read as the day the fact
 *   changed (a side agent's point on the preview, 2026-12-22: 26 of production's 166).
 * - **The link:** `superseded_by` is kept as it is, even when that memory was retired since (merged
 *   into another, or edited): its own `superseded_by` leads on, and dossiers read it either way.
 * - **History:** one `ended` row (reason `ENDED_FROM_RETIRED`) keeps the retirement it cleared.
 *   `updated_at` moves, so a memory-note block rendered before reads as stale, not as an edit.
 * - **Undo:** `undoEndedBackfill` retires again each memory whose newest history row is this
 *   backfill's and whose `updated_at` is still that row's time; one changed since is left.
 */

/** The reason on the history row of each memory this backfill ends; its undo looks for it. */
export const ENDED_FROM_RETIRED = 'retired-as-contradicted-ended';
/** The reason on the history row of each memory its undo retires again. */
export const ENDED_FROM_RETIRED_UNDONE = 'retired-as-contradicted-ended-undone';

const CONTRADICTED = 'contradicted';

export interface EndedBackfillResult {
  dry_run: boolean;
  /** Memories retired as contradicted (before `retired_before`, when given): each is ended. */
  ended: number;
  /** Where their end dates come from. */
  end_dates: {
    /** The `invalid_at` the memory already had (not one stamped at the retirement). */
    kept: number;
    /** The replacing memory's date. */
    replacement: number;
    /** The time it was retired: it has no replacement, or the replacement's date is later. */
    retirement: number;
    /** The memory's own start: the date it would have had was earlier than that. */
    start: number;
  };
  /** Of those, memories whose replacement was itself retired since (merged, edited, contradicted). */
  replacement_retired: number;
  /** Of those, memories with no vector: the tool embeds them after the write. */
  without_vector: number;
  samples: Array<{
    memory_id: number;
    content: string;
    category: string | null;
    retired_at: string;
    invalid_at: string;
    superseded_by: number | null;
  }>;
}

export interface EndedUndoResult {
  dry_run: boolean;
  /** Memories retired again as they were before the backfill. */
  retired_again: number;
  /** Memories changed since the backfill ended them (edited, brought back, retired): left as they are. */
  changed_since: number;
  /** Memories whose end was already undone. */
  already_undone: number;
}

interface RetiredRow {
  id: number;
  content: string;
  category: string | null;
  expired_at: string;
  expire_reason: string;
  invalid_at: string | null;
  superseded_by: number | null;
  vec_id: number | null;
  valid_at: string | null;
  created_at: string;
}

interface Plan {
  row: RetiredRow;
  invalidAt: string;
  from: keyof EndedBackfillResult['end_dates'];
  replacementRetired: boolean;
}

function plans(db: Database.Database, retiredBefore: string | undefined): Plan[] {
  const rows = db.prepare(
    `SELECT id, content, category, expired_at, expire_reason, invalid_at, superseded_by, vec_id, valid_at, created_at FROM memories
      WHERE expired_at IS NOT NULL AND owner_word_json IS NULL AND expire_reason = ?${retiredBefore !== undefined ? ' AND expired_at < ?' : ''}
      ORDER BY id`,
  ).all(...(retiredBefore !== undefined ? [CONTRADICTED, retiredBefore] : [CONTRADICTED])) as RetiredRow[];
  const replacementOf = db.prepare<[number], { valid_at: string | null; created_at: string; expired_at: string | null }>(
    'SELECT valid_at, created_at, expired_at FROM memories WHERE id = ?',
  );
  return rows.map((row) => {
    const replacement = row.superseded_by !== null ? replacementOf.get(row.superseded_by) : undefined;
    // A replacement retired since still names when the fact changed; ending it is not about
    // the memories retired with it, which this backfill ends too.
    const replacementRetired = replacement !== undefined && replacement.expired_at !== null && !retiredWithIt(db, row.superseded_by!, retiredBefore);
    const [at, from] = endOf(row, replacement);
    const held = endNoEarlierThanStart(row, at);
    return { row, invalidAt: held, from: held === at ? from : 'start', replacementRetired };
  });
}

/** The date a retired memory's end comes from, before it is held to the memory's start. */
function endOf(
  row: RetiredRow,
  replacement: { valid_at: string | null; created_at: string } | undefined,
): [string, Exclude<Plan['from'], 'start'>] {
  if (row.invalid_at !== null && row.invalid_at !== row.expired_at) return [row.invalid_at, 'kept'];
  if (replacement) {
    const day = replacement.valid_at ?? replacement.created_at;
    if (day <= row.expired_at) return [day, 'replacement'];
  }
  return [row.expired_at, 'retirement'];
}

/** Whether a memory is itself one this backfill ends (retired as contradicted, in its window). */
function retiredWithIt(db: Database.Database, id: number, retiredBefore: string | undefined): boolean {
  const row = db.prepare<[number], { expired_at: string | null; expire_reason: string | null }>(
    'SELECT expired_at, expire_reason FROM memories WHERE id = ?',
  ).get(id);
  return row !== undefined && row.expired_at !== null && row.expire_reason === CONTRADICTED
    && (retiredBefore === undefined || row.expired_at < retiredBefore);
}

export function backfillEndedFacts(
  db: Database.Database,
  opts: {
    dryRun: boolean;
    samples?: number;
    /** Only memories retired before this ISO time. */
    retiredBefore?: string | undefined;
    /** The chat client running it, marked on each memory it changes (#532). */
    changedBy?: string | undefined;
  },
): EndedBackfillResult {
  const run = (): EndedBackfillResult => {
    const planned = plans(db, opts.retiredBefore);
    const endDates = { kept: 0, replacement: 0, retirement: 0, start: 0 };
    for (const plan of planned) endDates[plan.from] += 1;
    const wanted = opts.samples ?? 10;
    const samples = planned.slice(0, wanted).map(({ row, invalidAt }) => ({
      memory_id: row.id,
      content: row.content.length > 200 ? `${row.content.slice(0, 199)}…` : row.content,
      category: row.category,
      retired_at: row.expired_at,
      invalid_at: invalidAt,
      superseded_by: row.superseded_by,
    }));
    let ended = planned.length;
    if (!opts.dryRun && planned.length > 0) {
      const now = new Date().toISOString();
      const update = db.prepare(
        `UPDATE memories SET expired_at = NULL, expire_reason = NULL, invalid_at = ?, updated_at = ?
          WHERE id = ? AND expired_at = ? AND expire_reason = ? AND owner_word_json IS NULL`,
      );
      ended = 0;
      for (const { row, invalidAt } of planned) {
        if (update.run(invalidAt, now, row.id, row.expired_at, CONTRADICTED).changes === 0) continue;
        recordMemoryHistory(db, row.id, 'ended', ENDED_FROM_RETIRED, {
          expired_at: row.expired_at,
          expire_reason: row.expire_reason,
          invalid_at: row.invalid_at,
          superseded_by: row.superseded_by,
        }, now);
        if (opts.changedBy !== undefined) markChangedBy(db, row.id, opts.changedBy);
        ended += 1;
      }
    }
    return {
      dry_run: opts.dryRun,
      ended,
      end_dates: endDates,
      replacement_retired: planned.filter((plan) => plan.replacementRetired).length,
      without_vector: planned.filter((plan) => plan.row.vec_id === null).length,
      samples,
    };
  };
  // One transaction: what is counted is what is written.
  return opts.dryRun ? run() : db.transaction(run)();
}

/**
 * Retire again the memories the backfill ended, as they were: each whose newest history row is
 * the backfill's and whose `updated_at` is still that row's time. A memory edited, brought back,
 * retired or otherwise changed since is left as it is.
 */
export function undoEndedBackfill(
  db: Database.Database,
  opts: { dryRun: boolean; changedBy?: string | undefined },
): EndedUndoResult {
  const run = (): EndedUndoResult => {
    const rows = db.prepare(
      `SELECT h.memory_id, h.changed_at, h.reason, h.previous_json, m.updated_at, m.owner_word_json, m.expired_at, m.invalid_at, m.superseded_by
         FROM memory_history h JOIN memories m ON m.id = h.memory_id
        WHERE h.id = (SELECT max(h2.id) FROM memory_history h2 WHERE h2.memory_id = h.memory_id)
          AND h.memory_id IN (SELECT memory_id FROM memory_history WHERE reason = ?)
        ORDER BY h.memory_id`,
    ).all(ENDED_FROM_RETIRED) as Array<{
      memory_id: number; changed_at: string; reason: string | null; previous_json: string;
      updated_at: string; owner_word_json: string | null; expired_at: string | null; invalid_at: string | null; superseded_by: number | null;
    }>;

    let retiredAgain = 0;
    let changedSince = 0;
    let alreadyUndone = 0;
    const now = new Date().toISOString();
    const update = db.prepare(
      `UPDATE memories SET expired_at = ?, expire_reason = ?, invalid_at = ?, superseded_by = ?, updated_at = ?
        WHERE id = ? AND expired_at IS NULL AND updated_at = ?`,
    );
    for (const row of rows) {
      if (row.reason === ENDED_FROM_RETIRED_UNDONE) { alreadyUndone++; continue; }
      if (row.reason !== ENDED_FROM_RETIRED || row.updated_at !== row.changed_at || row.expired_at !== null || row.owner_word_json !== null) { changedSince++; continue; }
      retiredAgain++;
      if (opts.dryRun) continue;
      const previous = JSON.parse(row.previous_json) as {
        expired_at: string; expire_reason: string; invalid_at: string | null; superseded_by: number | null;
      };
      update.run(previous.expired_at, previous.expire_reason, previous.invalid_at, previous.superseded_by, now, row.memory_id, row.updated_at);
      recordMemoryHistory(db, row.memory_id, 'edited', ENDED_FROM_RETIRED_UNDONE, {
        expired_at: null,
        expire_reason: null,
        invalid_at: row.invalid_at,
        superseded_by: row.superseded_by,
      }, now);
      if (opts.changedBy !== undefined) markChangedBy(db, row.memory_id, opts.changedBy);
    }
    return { dry_run: opts.dryRun, retired_again: retiredAgain, changed_since: changedSince, already_undone: alreadyUndone };
  };
  return opts.dryRun ? run() : db.transaction(run)();
}
