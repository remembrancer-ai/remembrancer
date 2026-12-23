import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { upgradeToMemoriesForQuestions, upgradeToMemoryChecks } from '../../src/db/migrate.js';
import { createTestDb } from '../helpers/db.js';

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

const ADDED = ['memory_attention', 'note_lines', 'note_line_reads', 'note_lines_fts'];

describe('upgradeToMemoriesForQuestions', () => {
  it('adds the column and tables a database from before them lacks, and a second run keeps what they hold', () => {
    const old = db = createTestDb();
    for (const table of ['note_lines_fts', 'note_line_reads', 'note_lines', 'memory_attention']) old.exec(`DROP TABLE ${table}`);
    old.exec('ALTER TABLE memories DROP COLUMN always_show');
    old.prepare(`INSERT INTO memories (source, scope, content, created_at, updated_at, evidence_kind) VALUES ('chat', 'vault', 'Kept', 't', 't', 'unknown')`).run();
    upgradeToMemoriesForQuestions(old);
    const tables = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    for (const table of ADDED) expect(tables).toContain(table);
    expect(old.prepare('SELECT content, always_show FROM memories').all()).toEqual([{ content: 'Kept', always_show: 0 }]);
    old.exec("UPDATE memories SET always_show = 1; INSERT INTO memory_attention (memory_id, shown_at, shown_count) VALUES (1, 't', 3)");
    upgradeToMemoriesForQuestions(old);
    expect(old.prepare('SELECT always_show FROM memories').pluck().get()).toBe(1);
    expect(old.prepare('SELECT shown_count FROM memory_attention').pluck().get()).toBe(3);
  });
});

describe('upgradeToMemoryChecks', () => {
  it('gives the table of a database from before the check its columns, and a second run keeps what they hold', () => {
    const old = db = createTestDb();
    old.exec(`DROP TABLE memory_attention;
      CREATE TABLE memory_attention (memory_id INTEGER PRIMARY KEY, shown_at TEXT, shown_count INTEGER NOT NULL DEFAULT 0);
      INSERT INTO memory_attention VALUES (1, 't', 3)`);
    upgradeToMemoryChecks(old);
    old.exec("UPDATE memory_attention SET due_at = 'd', due_json = '[]', marks = 2");
    upgradeToMemoryChecks(old);
    expect(old.prepare('SELECT * FROM memory_attention').all()).toEqual([
      { memory_id: 1, shown_at: 't', shown_count: 3, checked_at: null, check_outcome: null, due_at: 'd', due_json: '[]', marks: 2 },
    ]);
  });
});
