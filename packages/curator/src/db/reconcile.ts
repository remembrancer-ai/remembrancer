import type Database from 'better-sqlite3';
import { endedAt } from '../ended-facts.js';
import type { CheckResult, Engine } from '../engine.js';

/**
 * What the nightly comparison of similar memories decided about each pair, before the memory check took
 * its place. They are read, so that the check does not merge two memories already told apart; the only
 * new ones are the user's (`keepApart`). One row a pair, keyed (id_a, id_b) with id_a < id_b always.
 */
export function createReconcileTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reconcile_ledger (
      id_a           INTEGER NOT NULL,
      id_b           INTEGER NOT NULL,
      updated_at_a   TEXT NOT NULL,
      updated_at_b   TEXT NOT NULL,
      verdict        TEXT NOT NULL,
      adjudicated_at TEXT NOT NULL,
      PRIMARY KEY (id_a, id_b)
    );
  `);
}

/**
 * A pair whose memory the comparison retired and someone brought back (#891): never merged again,
 * whatever changes on either memory since.
 */
export const BROUGHT_BACK = 'brought_back';

/** The user turned down a merge of these two. Their word is on one of them, so without this the other would be merged into it next. */
export function keepApart(db: Database.Database, idA: number, idB: number, now: Date = new Date()): void {
  db.prepare("INSERT OR REPLACE INTO reconcile_ledger (id_a, id_b, updated_at_a, updated_at_b, verdict, adjudicated_at) VALUES (?, ?, '', '', ?, ?)")
    .run(...orderPair(idA, idB), BROUGHT_BACK, now.toISOString());
}

/** Normalize a pair to (low, high) — the ledger's key invariant. */
function orderPair(a: number, b: number): [number, number] {
  return a < b ? [a, b] : [b, a];
}

export function ledgerVerdict(
  db: Database.Database, idA: number, idB: number,
): { verdict: string; updated_at_a: string; updated_at_b: string } | undefined {
  const [lo, hi] = orderPair(idA, idB);
  return db.prepare(
    'SELECT verdict, updated_at_a, updated_at_b FROM reconcile_ledger WHERE id_a = ? AND id_b = ?',
  ).get(lo, hi) as { verdict: string; updated_at_a: string; updated_at_b: string } | undefined;
}

/**
 * Of the given memories, the pairs that comparison found to disagree with neither note later (#474 idea 4),
 * as long as the memory check has said nothing about either: a wiki shows them as an open conflict.
 */
export function unsettledPairs(db: Database.Database, ids: readonly number[]): Array<readonly [number, number]> {
  const unique = [...new Set(ids)].filter(id => Number.isSafeInteger(id));
  if (unique.length < 2) return [];
  const marks = unique.map(() => '?').join(',');
  return (db.prepare(`SELECT id_a, id_b FROM reconcile_ledger WHERE verdict IN ('kept_both', 'handed_on') AND id_a IN (${marks}) AND id_b IN (${marks})
    ORDER BY id_a, id_b`).all(...unique, ...unique) as Array<{ id_a: number; id_b: number }>).map(row => [row.id_a, row.id_b] as const);
}

/** The same for a wiki build, best effort: a failed read shows none. */
export function unsettledPairsSafe(db: Database.Database, ids: readonly number[]): ReadonlyArray<readonly [number, number]> {
  try {
    return unsettledPairs(db, ids);
  } catch (err) {
    console.warn(`[curator] memory conflicts unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/**
 * The memory check has judged these memories: what it left of a pair is as the notes have it, or an open
 * question. Only of a pair in line whose other memory it was shown (`told`; Codex, #930).
 */
export function pairsChecked(db: Database.Database, judged: ReadonlyArray<Pick<CheckResult, 'memory_id' | 'told'>>, now: Date = new Date()): void {
  const done = db.prepare("UPDATE reconcile_ledger SET verdict = 'checked', adjudicated_at = ? WHERE verdict = 'handed_on' AND id_a = ? AND id_b = ?");
  db.transaction(() => { for (const { memory_id, told } of judged) for (const other of told ?? []) done.run(now.toISOString(), ...orderPair(memory_id, other)); })();
}

/**
 * What the check did to these was taken back, so their pairs are unsettled again. They are not put in line
 * anew. A pair settled before the undone run started (`since`) was settled by another, and stays so (#936);
 * with no start known, every pair of the memory is unsettled.
 */
export function pairsUnchecked(db: Database.Database, undone: ReadonlyArray<{ memory_id: number; since?: string | undefined }>): void {
  const done = db.prepare("UPDATE reconcile_ledger SET verdict = 'handed_on' WHERE verdict = 'checked' AND (id_a = @id OR id_b = @id) AND adjudicated_at >= @since");
  db.transaction(() => { for (const { memory_id: id, since = '' } of undone) done.run({ id, since }); })();
}

/** Pairs handed on in one night. */
const PAIRS_A_NIGHT = 100;

/**
 * The pairs the comparison left unsettled (`kept_both`: two memories that disagree, where neither's note
 * is later) go in line for the memory check, each with the other and its note to be read against. It settles
 * them, or asks the owner. Once a pair; returns how many memories were put in line.
 */
export async function handOnUnsettledPairs(db: Database.Database, engine: Pick<Engine, 'listMemoriesWithTotal' | 'markMemoriesDue'>): Promise<number> {
  const pairs = db.prepare("SELECT id_a, id_b FROM reconcile_ledger WHERE verdict = 'kept_both' ORDER BY id_a, id_b LIMIT ?")
    .all(PAIRS_A_NIGHT) as Array<{ id_a: number; id_b: number }>;
  if (pairs.length === 0) return 0;
  const ids = [...new Set(pairs.flatMap(({ id_a, id_b }) => [id_a, id_b]))];
  const live = new Map((await engine.listMemoriesWithTotal({ ids, limit: ids.length })).memories.filter(memory => endedAt(memory) === null).map(memory => [memory.id, memory]));
  const marks = pairs.flatMap(({ id_a, id_b }) => {
    const [a, b] = [live.get(id_a), live.get(id_b)];
    // One of them gone, or over: nothing is left to settle.
    return !a || !b ? [] : [[a, b], [b, a]].map(([one, other]) => ({
      memory_id: one!.id, why: `it disagrees with memory ${other!.id}: "${other!.content.slice(0, 200)}"`, other_id: other!.id,
      ...(typeof other!.evidence_node_id === 'string' ? { note_id: other!.evidence_node_id } : {}),
    }));
  });
  const marked = await engine.markMemoriesDue(marks);
  const done = db.prepare("UPDATE reconcile_ledger SET verdict = 'handed_on' WHERE id_a = ? AND id_b = ?");
  db.transaction(() => { for (const { id_a, id_b } of pairs) done.run(id_a, id_b); })();
  return marked;
}
