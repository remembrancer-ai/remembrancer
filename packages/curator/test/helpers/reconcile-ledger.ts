import type Database from 'better-sqlite3';

/** A verdict as the nightly comparison before the memory check stored it (the lower id first). */
export function recordVerdict(db: Database.Database, a: number, b: number, verdict: string): void {
  db.prepare('INSERT INTO reconcile_ledger (id_a, id_b, updated_at_a, updated_at_b, verdict, adjudicated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(Math.min(a, b), Math.max(a, b), 'ta', 'tb', verdict, 'now');
}
