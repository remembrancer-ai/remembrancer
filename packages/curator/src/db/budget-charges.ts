import type Database from 'better-sqlite3';
import type { BudgetChargeStore } from '../budget.js';

/** Charges older than this can no longer affect a local day's budget. */
const RETAIN_MS = 48 * 3_600_000;

/** DDL for migration 29: daily-budget charges the Engine usage ledger never records. */
export function createBudgetChargesTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE budget_charges (
      charged_at TEXT NOT NULL,
      amount_usd REAL NOT NULL CHECK (amount_usd > 0)
    );
    CREATE INDEX idx_budget_charges_charged_at ON budget_charges(charged_at);
  `);
}

/** Migration 46: a charge the memory work's own limit counts is marked, beside the day's row for the same call. */
export function addBudgetChargePurpose(db: Database.Database): void {
  db.exec('ALTER TABLE budget_charges ADD COLUMN purpose TEXT');
}

/** The day's charges, or with a purpose the ones a limit of its own counts: each reads and writes only its rows. */
export function budgetChargeStore(db: Database.Database, purpose: 'memory' | null = null): BudgetChargeStore {
  return {
    totalSince: sinceIso => (db.prepare('SELECT COALESCE(SUM(amount_usd), 0) AS total FROM budget_charges WHERE charged_at >= ? AND purpose IS ?')
      .get(sinceIso, purpose) as { total: number }).total,
    record: (atIso, usd) => {
      db.transaction(() => {
        db.prepare('INSERT INTO budget_charges (charged_at, amount_usd, purpose) VALUES (?, ?, ?)').run(atIso, usd, purpose);
        db.prepare('DELETE FROM budget_charges WHERE charged_at < ?')
          .run(new Date(Date.parse(atIso) - RETAIN_MS).toISOString());
      })();
    },
  };
}
