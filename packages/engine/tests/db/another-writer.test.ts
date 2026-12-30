import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/db/connection.js';
import { migrateTestDb } from '../helpers/db.js';
import { fullIndex, indexFile } from '../../src/indexer/indexer.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { executeDeletion } from '../../src/pipeline/delete.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';

/**
 * Another program, such as the one that makes a service token, writes to the database whenever it can:
 * before every single statement of Engine's. A transaction that reads first and writes later is then
 * refused at its first write (SQLITE_BUSY_SNAPSHOT), and waiting doesn't help (#1099).
 */
describe('another program writing to the database', () => {
  let folder: string;
  let db: Database.Database;
  let other: Database.Database;
  let writes = 0;
  const meanwhile = (work: () => void): void => {
    const insert = other.prepare('INSERT INTO other_program VALUES (1)');
    writes = 0;
    write = () => { try { insert.run(); writes++; } catch (err) { expect((err as { code: string }).code).toBe('SQLITE_BUSY'); } };
    try { work(); } finally { write = () => undefined; }
  };
  let write: () => void = () => undefined;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'another-writer-'));
    db = openDatabase(join(folder, 'vault.db'), { verbose: () => write() });
    migrateTestDb(db);
    other = new Database(join(folder, 'vault.db'), { timeout: 0 });
    other.exec('CREATE TABLE other_program (x)');
  });
  afterEach(() => { write = () => undefined; db.close(); other.close(); rmSync(folder, { recursive: true, force: true }); });

  const titles = (): string[] => db.prepare('SELECT title FROM nodes ORDER BY title').pluck().all() as string[];
  const file = (name: string, text: string): string => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  };

  it('does not end a first index, or a later one that finds files changed and gone', async () => {
    file('A.md', 'see [[B]]');
    file('B.md', 'text');
    file('C.md', 'text');
    let run: ReturnType<typeof fullIndex>;
    meanwhile(() => { run = fullIndex(folder, db); });
    await run!;
    expect(titles()).toEqual(['A', 'B', 'C']);
    expect(writes).toBeGreaterThan(0);

    rmSync(join(folder, 'C.md'));
    file('B.md', 'other text');
    meanwhile(() => { run = fullIndex(folder, db); });
    expect(await run!).toMatchObject({ deleted: 1, errors: 0 });
    expect(titles()).toEqual(['A', 'B']);

    const added = file('D.md', 'text');
    meanwhile(() => { indexFile(added, folder, db); });
    expect(titles()).toEqual(['A', 'B', 'D']);
  });

  it('does not make a tool\'s write or a deletion fail', () => {
    const lock = new WriteLockManager();
    let id = '';
    meanwhile(() => {
      id = executeMutation(db, lock, folder, {
        source: 'tool', node_id: null, file_path: 'New.md', title: 'New', types: [], fields: {}, body: 'text',
      }).node_id;
    });
    expect(titles()).toEqual(['New']);
    meanwhile(() => { executeDeletion(db, lock, folder, { source: 'tool', node_id: id, file_path: 'New.md', unlink_file: true }); });
    expect(titles()).toEqual([]);
  });

  it('does not end a start at the migrations it runs', () => {
    meanwhile(() => { migrateTestDb(db); });
    expect(writes).toBeGreaterThan(0);
  });

  it('may write while Engine only reads', () => {
    let read: unknown;
    meanwhile(() => {
      read = db.transaction(() => {
        db.prepare('SELECT 1 FROM nodes').get();
        write();
        return db.prepare('SELECT COUNT(*) FROM other_program').pluck().get();
      }).deferred();
    });
    expect(writes).toBeGreaterThan(1);
    expect(read).toBeLessThan(writes);
  });
});
