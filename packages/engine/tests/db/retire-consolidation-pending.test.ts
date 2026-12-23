import { describe, expect, it } from 'vitest';
import { createTestDb } from '../helpers/db.js';
import { retireMemoryConsolidationPending } from '../../src/db/migrate.js';
import { dueOf } from '../../src/memories/attention.js';
import { insertMemoryRow } from '../../src/memories/service.js';

describe('memories a failed merge check left uncompared (#346)', () => {
  it('go in line for the nightly check, and their table goes', () => {
    const db = createTestDb();
    const now = '2026-12-01T00:00:00.000Z';
    const add = (content: string) => insertMemoryRow(db, {
      source: 'curator', scope: 'vault', node_id: null, content, category: null, metadata_json: null, created_at: now, updated_at: now, valid_at: now,
      evidence_kind: 'conversation', evidence_node_id: null, evidence_hash: null, evidence_ref: 'c1',
    });
    const [waiting, retired, other] = [add('Acme renews in March.'), add('Acme renews in May.'), add('Dana leads the pilot.')];
    db.exec('CREATE TABLE memory_consolidation_pending (memory_id INTEGER PRIMARY KEY, failed_at TEXT NOT NULL, reason TEXT)');
    for (const id of [waiting, retired, 999]) db.prepare('INSERT INTO memory_consolidation_pending VALUES (?, ?, ?)').run(id, now, 'key limit');
    db.prepare('UPDATE memories SET expired_at = ? WHERE id = ?').run(now, retired);

    retireMemoryConsolidationPending(db);
    retireMemoryConsolidationPending(db); // the next start

    expect(dueOf(db, waiting).reasons.map(({ why }) => why)).toEqual(['it could not be compared with the others when it was saved']);
    expect([...dueOf(db, retired).reasons, ...dueOf(db, other).reasons]).toEqual([]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'memory_consolidation_pending'").get()).toBeUndefined();
    db.close();
  });
});
