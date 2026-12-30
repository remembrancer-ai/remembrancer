import { afterEach, beforeEach, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { registerQueryNodes } from '../../src/mcp/tools/query-nodes.js';
import { resolveTarget } from '../../src/resolver/resolve.js';

// #977: a client that holds only a text's links reads the nodes they name in one call.

let db: Database.Database;
let server: McpServer;
let client: Client;

function seed(id: string, path: string, title: string, type: string): void {
  db.prepare('INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, path, title, '', `h-${id}`, 1000, 1000);
  db.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run(id, type);
}

beforeEach(async () => {
  db = createTestDb();
  seed('T1', 'Tasks/Order paint.md', 'Order paint', 'task');
  seed('P1', 'Projects/Archive/Alpha.md', 'Alpha', 'project');
  seed('P2', 'Projects/Alpha.md', 'Alpha', 'project');
  seed('N1', 'Notes/Issue #4.md', 'Issue #4', 'note');
  db.prepare("INSERT INTO node_fields (node_id, field_name, value_text, source) VALUES ('T1', 'status', 'open', 'frontmatter')").run();
  server = new McpServer({ name: 'links', version: '1' });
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

interface Answer { nodes: Array<{ id: string; fields?: Record<string, unknown> }>; total: number; link_targets?: Array<{ link: string; node_id: string | null }> }
async function query(args: Record<string, unknown>): Promise<Answer> {
  const result = await client.callTool({ name: 'query-nodes', arguments: args });
  const reply = JSON.parse((result.content as { text: string }[])[0]!.text) as { ok: boolean; data: Answer };
  expect(reply.ok).toBe(true);
  return reply.data;
}

it('gives the nodes some links name, and which link names which', async () => {
  const links = ['Order paint', 'order paint', 'Tasks/Order paint', 'Order paint#Steps', 'Alpha', 'Projects/Archive/Alpha.md', 'Issue #4', 'Nobody', '__proto__', 'Order paint'];
  const data = await query({ links, include_fields: ['status'] });
  expect(data.link_targets).toEqual([
    { link: 'Order paint', node_id: 'T1' }, { link: 'order paint', node_id: 'T1' }, { link: 'Tasks/Order paint', node_id: 'T1' },
    { link: 'Order paint#Steps', node_id: 'T1' }, { link: 'Alpha', node_id: 'P2' }, { link: 'Projects/Archive/Alpha.md', node_id: 'P1' },
    { link: 'Issue #4', node_id: 'N1' }, { link: 'Nobody', node_id: null }, { link: '__proto__', node_id: null },
  ]);
  for (const { link, node_id } of data.link_targets!) expect(node_id).toBe(resolveTarget(db, link)?.id ?? null);
  expect(data.nodes.map((node) => node.id).sort()).toEqual(['N1', 'P1', 'P2', 'T1']);
  expect(data.nodes.find((node) => node.id === 'T1')!.fields).toEqual({ status: 'open' });
});

it('narrows with the other filters, and matches nothing when no link names a node', async () => {
  expect((await query({ links: ['Order paint', 'Alpha'], types: ['task'] })).nodes.map((node) => node.id)).toEqual(['T1']);
  expect((await query({ links: ['Order paint', 'Alpha'], node_ids: ['P2', 'N1'] })).nodes.map((node) => node.id)).toEqual(['P2']);
  expect(await query({ links: ['Nobody'] })).toMatchObject({ nodes: [], total: 0 });
  expect(await query({ links: ['Alpha'], node_ids: ['N1'] })).toMatchObject({ nodes: [], total: 0 });
  expect(await query({ links: ['Nobody'], query: 'paint', search_mode: 'fts' })).toMatchObject({ nodes: [], total: 0, link_targets: [{ link: 'Nobody', node_id: null }] });
});

it('says nothing of links in a query that names none', async () => {
  expect(await query({ types: ['task'] })).not.toHaveProperty('link_targets');
});
