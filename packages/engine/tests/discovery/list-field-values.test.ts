import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { buildNodeQuery } from '../../src/mcp/query-builder.js';
import { listFieldValues } from '../../src/discovery/list-field-values.js';

let db: Database.Database;

beforeEach(() => {
  db = createTestDb();
});

// ── helpers ──────────────────────────────────────────────────────────

function insertNode(id: string, type?: string): void {
  db.prepare(
    `INSERT INTO nodes (id, file_path, title) VALUES (?, ?, ?)`,
  ).run(id, `/${id}.md`, id);
  if (type) {
    db.prepare(
      `INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)`,
    ).run(id, type);
  }
}

function insertTextField(nodeId: string, fieldName: string, value: string): void {
  db.prepare(
    `INSERT INTO node_fields (node_id, field_name, value_text) VALUES (?, ?, ?)`,
  ).run(nodeId, fieldName, value);
}

function insertNumberField(nodeId: string, fieldName: string, value: number): void {
  db.prepare(
    `INSERT INTO node_fields (node_id, field_name, value_number) VALUES (?, ?, ?)`,
  ).run(nodeId, fieldName, value);
}

// ── tests ─────────────────────────────────────────────────────────────

describe('listFieldValues', () => {
  it('returns distinct values with counts sorted by count DESC', () => {
    insertNode('n1');
    insertNode('n2');
    insertNode('n3');
    insertTextField('n1', 'status', 'open');
    insertTextField('n2', 'status', 'open');
    insertTextField('n3', 'status', 'closed');

    const result = listFieldValues(db, 'status');

    expect(result.total_nodes).toBe(3);
    expect(result.total_distinct).toBe(2);
    expect(result.values).toHaveLength(2);
    expect(result.values[0]).toEqual({ value: 'open', count: 2 });
    expect(result.values[1]).toEqual({ value: 'closed', count: 1 });
  });

  it('filters by type when types option is provided', () => {
    insertNode('n1', 'Task');
    insertNode('n2', 'Task');
    insertNode('n3', 'Project');
    insertTextField('n1', 'status', 'open');
    insertTextField('n2', 'status', 'closed');
    insertTextField('n3', 'status', 'open');

    const result = listFieldValues(db, 'status', { types: ['Task'] });

    expect(result.total_nodes).toBe(2);
    expect(result.total_distinct).toBe(2);
    // only n1 and n2 (both Tasks) should be counted
    const openEntry = result.values.find(v => v.value === 'open');
    const closedEntry = result.values.find(v => v.value === 'closed');
    expect(openEntry?.count).toBe(1);
    expect(closedEntry?.count).toBe(1);
  });

  it('respects the limit option', () => {
    insertNode('n1');
    insertNode('n2');
    insertNode('n3');
    insertTextField('n1', 'tag', 'alpha');
    insertTextField('n2', 'tag', 'beta');
    insertTextField('n3', 'tag', 'gamma');

    const result = listFieldValues(db, 'tag', { limit: 2 });

    expect(result.values).toHaveLength(2);
    expect(result.total_distinct).toBe(3);
  });

  it('returns empty result for nonexistent field', () => {
    const result = listFieldValues(db, 'does_not_exist');

    expect(result.total_nodes).toBe(0);
    expect(result.total_distinct).toBe(0);
    expect(result.values).toHaveLength(0);
  });

  it('handles number values', () => {
    insertNode('n1');
    insertNode('n2');
    insertNode('n3');
    insertNumberField('n1', 'priority', 1);
    insertNumberField('n2', 'priority', 2);
    insertNumberField('n3', 'priority', 1);

    const result = listFieldValues(db, 'priority');

    expect(result.total_nodes).toBe(3);
    expect(result.total_distinct).toBe(2);
    expect(result.values[0]).toEqual({ value: 1, count: 2 });
    expect(result.values[1]).toEqual({ value: 2, count: 1 });
  });

  describe('list_items', () => {
    const list = (nodeId: string, field: string, items: unknown[]): void => {
      db.prepare('INSERT INTO node_fields (node_id, field_name, value_json) VALUES (?, ?, ?)').run(nodeId, field, JSON.stringify(items));
    };

    it('counts the nodes that hold each item, and includes finds as many (#987)', () => {
      for (const id of ['n1', 'n2', 'n3', 'n4', 'n5']) insertNode(id, id === 'n3' ? 'Project' : 'Task');
      list('n1', 'tags', ['boat', 'paint', 'boat']);
      list('n2', 'tags', ['boat']);
      list('n3', 'tags', ['paint', 'boat', 5, null]);
      list('n4', 'tags', []);
      insertTextField('n5', 'tags', 'boat');

      const result = listFieldValues(db, 'tags', { list_items: true });
      expect(result.values).toEqual([
        { value: 'boat', count: 3, item: true }, { value: 'paint', count: 2, item: true },
        { value: 5, count: 1, item: true }, { value: 'boat', count: 1 },
      ]);
      expect(result).toMatchObject({ total_nodes: 4, total_distinct: 4 });
      for (const { value, count, item } of result.values) {
        const { countSql, params } = buildNodeQuery({ fields: { tags: item ? { includes: value } : { eq: value } } }, db);
        expect(Object.values(db.prepare(countSql).get(...params) as object)).toEqual([count]);
      }

      expect(listFieldValues(db, 'tags', { list_items: true, types: ['Project'] }).values).toHaveLength(3);
      expect(listFieldValues(db, 'tags', { list_items: true, limit: 1 })).toMatchObject({ values: [{ value: 'boat' }], total_distinct: 4 });
      // Without it a whole list is one value, as before.
      expect(listFieldValues(db, 'tags').values).toContainEqual({ value: ['boat'], count: 1 });
    });

    it('links yes and no in a list to the nodes that hold them', () => {
      for (const id of ['n1', 'n2', 'n3', 'n4', 'n5']) insertNode(id);
      list('n1', 'checks', [true, false]);
      list('n2', 'checks', [true]);
      list('n3', 'checks', [1]);
      insertNumberField('n4', 'checks', 1);
      db.prepare("INSERT INTO node_fields (node_id, field_name, value_json) VALUES ('n5', 'checks', 'true')").run();
      const { values } = listFieldValues(db, 'checks', { list_items: true });
      expect(values).toHaveLength(5);
      expect(values).toEqual(expect.arrayContaining([
        { value: true, count: 2, item: true }, { value: false, count: 1, item: true }, { value: 1, count: 1, item: true },
        { value: 1, count: 1 }, { value: true, count: 1 },
      ]));
      for (const { value, count, item } of values) {
        const { countSql, params } = buildNodeQuery({ fields: { checks: item ? { includes: value } : { eq: value } } }, db);
        expect(db.prepare(countSql).get(...params)).toEqual({ total: count });
      }
    });

    it('leaves numbers, dates and yes or no as they are', () => {
      for (const id of ['n1', 'n2', 'n3']) insertNode(id);
      insertNumberField('n1', 'x', 4);
      db.prepare("INSERT INTO node_fields (node_id, field_name, value_date) VALUES ('n2', 'x', '2026-01-02')").run();
      db.prepare("INSERT INTO node_fields (node_id, field_name, value_json) VALUES ('n3', 'x', 'true')").run();
      expect(listFieldValues(db, 'x', { list_items: true }).values.map(({ value }) => value)).toEqual(expect.arrayContaining([4, '2026-01-02', true]));
    });
  });
});
