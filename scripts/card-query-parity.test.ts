// A view a model writes (chat's present-viz, the boards' composer) keeps the query-nodes arguments on a
// list, because its input is free text. Engine's own list grows, and one the views' list lacked was
// dropped without a word: the card then showed notes the condition had left out (#899). This compares
// the two, as Engine advertises them, and the sorts and argument shapes with them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createTestDb } from '../packages/engine/tests/helpers/db.js';
import { registerQueryNodes } from '../packages/engine/src/mcp/tools/query-nodes.js';
import { PRESENT_VIZ_SCHEMA, QUERY_KEYS, SORT_BY_VALUES } from '../packages/chat-core/src/viz-emit.js';
import { SERVER_SORT_BYS } from '../packages/query-core/src/link-counts.js';

interface Shape { type?: string; description?: string; enum?: readonly string[]; items?: Shape; $ref?: string; allOf?: Shape[]; anyOf?: Shape[] }

/** What shapes a result's columns: a card picks its own. */
const PRESENTATION = ['include_fields', 'select'];

async function advertised(): Promise<{ properties: Record<string, Shape>; resolve: (shape: Shape) => Shape }> {
  const db = createTestDb();
  const server = new McpServer({ name: 'parity', version: '1' });
  registerQueryNodes(server, db);
  const client = new Client({ name: 'parity', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const schema = (await client.listTools()).tools.find(t => t.name === 'query-nodes')!.inputSchema as unknown as
    { properties: Record<string, Shape>; definitions?: Record<string, Shape> };
  await client.close(); await server.close(); db.close();
  const resolve = (shape: Shape): Shape => {
    if (shape.$ref) return resolve(schema.definitions![shape.$ref.replace('#/definitions/', '')]!);
    return shape.type === undefined && shape.allOf?.length === 1 ? resolve(shape.allOf[0]!) : shape;
  };
  return { properties: schema.properties, resolve };
}

test('a view can hold every condition and sort query-nodes takes', async () => {
  const { properties, resolve } = await advertised();
  assert.deepEqual([...QUERY_KEYS].sort(), Object.keys(properties).filter(k => !PRESENTATION.includes(k)).sort());
  // Any other name is a field's, so all three have to agree on which are not: Engine's own text lists them.
  const sorts = properties['sort_by']!.description!.split(', or a field')[0]!.split(', ').sort();
  assert.deepEqual([...SORT_BY_VALUES].sort(), sorts, 'the sorts a model may write');
  assert.deepEqual([...SERVER_SORT_BYS].sort(), sorts, 'the sorts a view reads back when it is edited');
});

test('present-viz describes each argument in the shape Engine takes', async () => {
  const { properties, resolve } = await advertised();
  const kind = (shape: Shape): string => (shape.type === 'integer' ? 'number' : shape.type ?? 'object');
  for (const [name, said] of Object.entries(PRESENT_VIZ_SCHEMA.properties.query.properties) as Array<[string, Shape]>) {
    const taken = resolve(properties[name]!);
    const forms = taken.anyOf ? taken.anyOf.map(resolve) : [taken];
    assert.ok(forms.some(f => kind(f) === kind(said)), `${name}: said ${kind(said)}, Engine takes ${forms.map(kind).join(' or ')}`);
    if (said.type === 'array') assert.equal(kind(resolve(taken.items!)), kind(said.items!), `${name}: what the list holds`);
    if (said.enum) assert.deepEqual([...said.enum].sort(), [...taken.enum!].sort(), `${name}: its values`);
  }
});
