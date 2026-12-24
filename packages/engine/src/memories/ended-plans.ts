import type Database from 'better-sqlite3';
import { endNoEarlierThanStart } from './service.js';

/**
 * Ended facts for the memories retired as contradicted before #903, for `tidyMemories`. Since #903
 * a contradiction ends the older memory: it stays live, read as true until its `invalid_at`, and
 * every reader shows it as a past fact. Before, both checks retired it and every reader but
 * dossiers hid it. This says how those memories get the state a contradiction gives now. It was a
 * job of its own (`backfill-ended-facts`) until 2026-12-23.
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
 */

interface RetiredRow {
  id: number;
  expired_at: string;
  expire_reason: string;
  invalid_at: string | null;
  superseded_by: number | null;
  valid_at: string | null;
  created_at: string;
}

/** One memory to end, and when. */
export interface EndedPlan { row: RetiredRow; invalidAt: string }

/**
 * The memories retired as contradicted, each with the end it would get. `dates` gives dates about to
 * change: the end is not worked out again once a memory is back, so it has to rest on the right ones.
 */
export function endedPlans(
  db: Database.Database,
  dates: { own?: ReadonlyMap<number, string>; replacement?: ReadonlyMap<number, string> } = {},
): EndedPlan[] {
  const rows = db.prepare(
    `SELECT id, expired_at, expire_reason, invalid_at, superseded_by, valid_at, created_at FROM memories
      WHERE expired_at IS NOT NULL AND owner_word_json IS NULL AND expire_reason = 'contradicted' ORDER BY id`,
  ).all() as RetiredRow[];
  const replacementOf = db.prepare<[number], { valid_at: string | null; created_at: string }>('SELECT valid_at, created_at FROM memories WHERE id = ?');
  return rows.map((row) => {
    const stored = row.superseded_by !== null ? replacementOf.get(row.superseded_by) : undefined;
    const replacement = stored && (dates.replacement?.get(row.superseded_by!) ?? stored.valid_at ?? stored.created_at);
    return { row, invalidAt: endNoEarlierThanStart({ ...row, valid_at: dates.own?.get(row.id) ?? row.valid_at }, endOf(row, replacement)) };
  });
}

/** When a retired memory ended, before that is held to the memory's start. */
function endOf(row: RetiredRow, replacement: string | undefined): string {
  if (row.invalid_at !== null && row.invalid_at !== row.expired_at) return row.invalid_at;
  return replacement !== undefined && replacement <= row.expired_at ? replacement : row.expired_at;
}
