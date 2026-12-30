import { describe, it, expect } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { StaleNodeError } from '../../src/pipeline/execute.js';
import { buildStaleNodeEnvelope } from '../../src/mcp/tools/stale-helpers.js';

function setupDbWithNode(): { db: Database.Database; nodeId: string } {
  const db = createTestDb();
  db.prepare('INSERT INTO nodes (id, file_path, title, body, version) VALUES (?, ?, ?, ?, ?)')
    .run('abc', 'abc.md', 'My Node', 'body text', 8);
  db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run('abc', 'note');
  return { db, nodeId: 'abc' };
}

describe('buildStaleNodeEnvelope', () => {
  it('returns a STALE_NODE error envelope with current_node populated', () => {
    const { db } = setupDbWithNode();
    const err = new StaleNodeError('abc', 7, 8);
    const result = buildStaleNodeEnvelope(db, err);
    const parsed = JSON.parse((result as { content: { text: string }[] }).content[0].text);
    expect(parsed.ok).toBe(false);
    expect(parsed.error.code).toBe('STALE_NODE');
    expect(parsed.error.details.current_version).toBe(8);
    expect(parsed.error.details.expected_version).toBe(7);
    expect(parsed.error.details.current_node).toMatchObject({
      id: 'abc',
      title: 'My Node',
      version: 8,
      types: ['note'],
    });
    db.close();
  });

  it('omits current_node when the node no longer exists', () => {
    const { db } = setupDbWithNode();
    db.prepare('DELETE FROM nodes WHERE id = ?').run('abc');
    const err = new StaleNodeError('abc', 7, 8);
    const result = buildStaleNodeEnvelope(db, err);
    const parsed = JSON.parse((result as { content: { text: string }[] }).content[0].text);
    expect(parsed.error.code).toBe('STALE_NODE');
    expect(parsed.error.details.current_node).toBeUndefined();
    db.close();
  });
});
