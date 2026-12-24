import { afterEach, beforeEach, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { registerQueryNodes } from '../../src/mcp/tools/query-nodes.js';
import { classifyValue } from '../../src/pipeline/classify-value.js';

// query-nodes sorts the whole result by any field, as chat needs for "what is due next".

let db: Database.Database;
let server: McpServer;
let client: Client;

function note(title: string, fields: Record<string, unknown>): void {
  db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, 1)')
    .run(title, `${title}.md`, title, '', title);
  for (const [name, value] of Object.entries(fields)) {
    const v = classifyValue(value);
    db.prepare('INSERT INTO node_fields (node_id, field_name, value_text, value_number, value_date, value_json) VALUES (?, ?, ?, ?, ?, ?)')
      .run(title, name, v.value_text, v.value_number, v.value_date, v.value_json);
  }
}

beforeEach(async () => {
  db = createTestDb();
  server = new McpServer({ name: 'field-sort', version: '1' });
  registerQueryNodes(server, db);
  client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  db.close();
});

async function query(args: Record<string, unknown>) {
  const result = await client.callTool({ name: 'query-nodes', arguments: { select: ['title'], ...args } });
  const env = JSON.parse((result.content as { text: string }[])[0]!.text) as { ok: boolean; data: { nodes: Array<{ title: string }>; total: number }; warnings: Array<{ code: string; message: string }> };
  return { ...env, titles: env.data.nodes.map((n) => n.title) };
}

it('sorts by a date field, dates written either way together, and notes without one last in both directions', async () => {
  note('Charter', { due: '2026-12-29' });
  note('Budget', { due: new Date('2026-12-24T00:00:00Z') });
  note('Agenda', { due: '2027-01-05' });
  note('Aside', {});
  note('Blank', { due: '' });
  note('Cleared', { due: null });
  expect((await query({ sort_by: 'due' })).titles).toEqual(['Budget', 'Charter', 'Agenda', 'Aside', 'Blank', 'Cleared']);
  expect((await query({ sort_by: 'due', sort_order: 'desc' })).titles).toEqual(['Agenda', 'Charter', 'Budget', 'Aside', 'Blank', 'Cleared']);
});

it('orders the whole result before the limit cuts it, page after page', async () => {
  for (let i = 0; i < 9; i += 1) note(`Task ${i}`, { due: `2026-12-${String(28 - i)}` });
  const first = await query({ sort_by: 'due', limit: 3 });
  expect(first).toMatchObject({ titles: ['Task 8', 'Task 7', 'Task 6'], data: { total: 9 } });
  expect((await query({ sort_by: 'due', limit: 3, offset: 3 })).titles).toEqual(['Task 5', 'Task 4', 'Task 3']);
});

it('sorts numbers as numbers, words in any case, and ties by title', async () => {
  note('Ten', { size: 10, owner: 'beta' });
  note('Nine', { size: 9, owner: 'Alpha' });
  note('Also nine', { size: 9, owner: 'alpha' });
  expect((await query({ sort_by: 'size' })).titles).toEqual(['Also nine', 'Nine', 'Ten']);
  expect((await query({ sort_by: 'owner' })).titles).toEqual(['Also nine', 'Nine', 'Ten']);
});

it('sorts a filtered result, and an empty list counts as no value', async () => {
  note('Kept late', { status: 'open', tags: ['b'] });
  note('Kept early', { status: 'open', tags: ['a'] });
  note('Kept none', { status: 'open', tags: [] });
  note('Left out', { status: 'done', tags: ['0'] });
  expect((await query({ fields: { status: { eq: 'open' } }, sort_by: 'tags' })).titles).toEqual(['Kept early', 'Kept late', 'Kept none']);
});

it('takes a field with any name, one every object has included', async () => {
  note('A', { constructor: '2', toString: 'b' });
  note('B', { constructor: '1', toString: 'a' });
  expect((await query({ sort_by: 'constructor' })).titles).toEqual(['B', 'A']);
  expect((await query({ sort_by: 'toString', sort_order: 'desc' })).titles).toEqual(['A', 'B']);
  expect((await query({ sort_by: 'valueOf' })).warnings).toMatchObject([{ code: 'SORT_FIELD_UNKNOWN' }]);
});

it('says when no note has the field, and gives title order', async () => {
  note('B', { due: '2026-01-01' });
  note('A', { due: '2026-01-02' });
  const got = await query({ sort_by: 'deadline' });
  expect(got.ok).toBe(true);
  expect(got.titles).toEqual(['A', 'B']);
  expect(got.warnings).toMatchObject([{ code: 'SORT_FIELD_UNKNOWN', message: expect.stringContaining("'deadline'") }]);
  expect((await query({ sort_by: 'due' })).warnings).toEqual([]);
  // A name is a value, never SQL.
  expect((await query({ sort_by: "due') DESC; --" })).warnings).toMatchObject([{ code: 'SORT_FIELD_UNKNOWN' }]);
});
