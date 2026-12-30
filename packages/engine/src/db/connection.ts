import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDatabase(dbPath: string, options: { verbose?: (message?: unknown) => void } = {}): Database.Database {
  const dir = dirname(dbPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath, options);
  sqliteVec.load(db);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  lockBeforeReading(db);
  return db;
}

/**
 * Makes every transaction take the write lock as it begins, unless it is called as `.deferred()`, as
 * those that only read are. SQLite's own default takes it at the first write, and when another program
 * wrote since the transaction's first read, it refuses that write at once, however long it may wait.
 * That ended Engine at a start, and failed a tool's write, when a service token was made meanwhile (#1099).
 */
function lockBeforeReading(db: Database.Database): void {
  const transaction = db.transaction.bind(db) as Database.Database['transaction'];
  db.transaction = ((fn: Parameters<typeof transaction>[0]) => transaction(fn).immediate) as unknown as typeof db.transaction;
}
