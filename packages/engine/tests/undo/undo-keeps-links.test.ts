// An undo gives a node its links back, in its file and in the graph, without another write (#1040).

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { fullIndex } from '../../src/indexer/indexer.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SyncLogger } from '../../src/sync/sync-logger.js';

let db: Database.Database;
let vaultPath: string;
let cleanup: () => void;
let writeLock: WriteLockManager;
let server: McpServer;

beforeEach(() => {
  ({ vaultPath, cleanup } = createTempVault());
  db = createTestDb();
  writeLock = new WriteLockManager();
  server = new McpServer({ name: 'test', version: '0' });
  registerAllTools(server, db, { writeLock, vaultPath, syncLogger: new SyncLogger(db) });
});

afterEach(() => { db.close(); cleanup(); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(name: string, args: Record<string, unknown>): Promise<any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tool = (server as any)._registeredTools[name];
  const result = await (tool.callback ?? tool.handler)(tool.inputSchema.parse(args));
  const reply = JSON.parse(result.content[0].text);
  expect(reply.ok, JSON.stringify(reply.error)).toBe(true);
  return reply.data;
}

const node = (title: string, types: string[], fields: Record<string, unknown> = {}): string => executeMutation(db, writeLock, vaultPath, {
  source: 'tool', node_id: null, file_path: `${title}.md`, title, types, fields, body: 'Text.',
}).node_id;
/** The file's lines in any order: a line an undo puts back stands below the others. */
const file = (title: string): string[] => readFileSync(join(vaultPath, `${title}.md`), 'utf8').split('\n').sort();
/** Every link, and the node it leads to. */
const links = (): unknown[] => db.prepare(`SELECT n.title AS source, r.rel_type, r.context, r.target, t.title AS leads_to
  FROM relationships r JOIN nodes n ON n.id = r.source_id LEFT JOIN nodes t ON t.id = r.resolved_target_id ORDER BY 1, 2, 4`).all();
const undo = (id: string): Promise<unknown> => call('undo-operations', { operation_ids: [id], dry_run: false });

const link = { field_type: 'reference' } as const, linkList = { field_type: 'list', list_item_type: 'reference' } as const;
/** `client` holds links, and only tasks have it. */
function vault(policy: 1 | 2, definition: typeof link | typeof linkList): void {
  if (policy === 2) db.prepare("INSERT INTO meta (key, value) VALUES ('reference_resolution_policy_version', '2')").run();
  createGlobalField(db, { name: 'client', ...definition });
  createSchemaDefinition(db, { name: 'task', field_claims: [{ field: 'client' }] });
  createSchemaDefinition(db, { name: 'page', field_claims: [] });
  node('Acme', ['page']);
}
const shapes = [['a link', link, 'Acme'], ['a list of links', linkList, ['Acme', 'Northwind']]] as const;
const toText = (list: boolean): Promise<{ operation_id: string }> =>
  call('update-global-field', { name: 'client', ...(list ? { field_type: 'list', list_item_type: 'string' } : { field_type: 'string' }), confirm: true });

describe.each(shapes)('%s in a field the type does not have', (_shape, definition, value) => {
  it.each([1, 2] as const)('is as it was after an undo of any change to the node, on policy %i', async (policy) => {
    vault(policy, definition);
    const id = node('Fix the roof', ['page'], { client: value });
    const before = { file: file('Fix the roof'), links: links() };
    if (policy === 2) expect(before.file.join('\n')).toContain('[[Acme]]');
    const changes: Array<() => Promise<{ operation_id: string }>> = [
      () => call('update-node', { node_id: id, append_body: 'More.' }),
      () => call('update-node', { node_id: id, set_fields: { client: null } }),
      () => call('update-node', { node_id: id, set_types: ['task'] }),
      () => call('rename-global-field', { old_name: 'client', new_name: 'customer' }),
      () => toText(Array.isArray(value)),
      () => call('delete-node', { node_id: id, confirm: true }),
    ];
    for (const change of changes) {
      const { operation_id } = await change();
      await undo(operation_id);
      expect({ file: file('Fix the roof'), links: links() }, String(change)).toEqual(before);
    }
  });
});

describe.each(shapes)('%s in a field of the type', (_shape, definition, value) => {
  it.each([1, 2] as const)('is in the graph again as soon as a change to the field is undone, on policy %i', async (policy) => {
    vault(policy, definition);
    const id = node('Fix the roof', ['task'], { client: value });
    const before = { file: file('Fix the roof'), links: links() };
    expect(before.links).toContainEqual({ source: 'Fix the roof', rel_type: 'client', context: 'client', target: 'Acme', leads_to: 'Acme' });

    const changes: Array<() => Promise<{ operation_id: string }>> = [
      () => toText(Array.isArray(value)),
      () => call('rename-global-field', { old_name: 'client', new_name: 'customer' }),
      () => call('delete-global-field', { name: 'client' }),
      // A node written while the definition was gone.
      async () => {
        const deletion = await call('delete-global-field', { name: 'client' });
        const { operation_id } = await call('update-node', { node_id: id, append_body: 'More.' });
        await undo(operation_id);
        return deletion;
      },
    ];
    for (const change of changes) {
      const { operation_id } = await change();
      await undo(operation_id);
      expect({ file: file('Fix the roof'), links: links() }, String(change)).toEqual(before);
    }
  });
});

it('takes a link out of the graph again when text made into a link is undone', async () => {
  vault(1, link);
  createGlobalField(db, { name: 'firm', field_type: 'string' });
  await call('update-schema', { name: 'task', add_field_claims: [{ field: 'firm' }] });
  node('Fix the roof', ['task'], { firm: 'Acme' });
  const before = links();
  const { operation_id } = await call('update-global-field', { name: 'firm', field_type: 'reference', confirm: true });
  expect(links()).toContainEqual(expect.objectContaining({ rel_type: 'firm', leads_to: 'Acme' }));
  await undo(operation_id);
  expect(links()).toEqual(before);
});

// Only the file tells that such a value is a link, so a file the change left alone is not written again.
describe.each([1, 2] as const)('a link typed into a text field, on policy %i', (policy) => {
  const text = { field_type: 'string' } as const, textList = { field_type: 'list', list_item_type: 'string' } as const;
  it.each([
    ['its field was deleted', text, 'delete-global-field', {}],
    ['its list was deleted', textList, 'delete-global-field', {}],
    ['its field was made a link', text, 'update-global-field', { field_type: 'reference', confirm: true }],
    ['its list was made one of links', textList, 'update-global-field', { field_type: 'list', list_item_type: 'reference', confirm: true }],
    ['its list was made one of links by its item type alone', textList, 'update-global-field', { list_item_type: 'reference', confirm: true }],
  ] as const)('is left alone by the undo after %s', async (_what, definition, tool, change) => {
    vault(policy, link);
    createGlobalField(db, { name: 'firm', ...definition });
    await call('update-schema', { name: 'task', add_field_claims: [{ field: 'firm' }] });
    const path = join(vaultPath, 'Fix the roof.md');
    writeFileSync(path, `---\ntypes:\n  - task\nfirm:${definition === text ? '' : '\n  -'} "[[Acme]]"\n---\nText.\n`);
    fullIndex(vaultPath, db);
    const now = (): { file: string; links: unknown[] } => ({
      file: readFileSync(path, 'utf8'), links: links().filter(row => (row as { source: string }).source === 'Fix the roof'),
    });
    const before = now();
    expect(before.links).toEqual([expect.objectContaining({ rel_type: 'firm', leads_to: 'Acme' })]);
    const { operation_id } = await call(tool, { name: 'firm', ...change });
    await undo(operation_id);
    expect(now()).toEqual(before);
  });
});

it('asks before replacing a list edited since what it holds was changed', async () => {
  vault(1, linkList);
  const a = node('Fix the roof', ['task'], { client: ['Acme'] }), b = node('Book a venue', ['task'], { client: ['Acme'] });
  const before = file('Fix the roof');
  const { operation_id } = await toText(true);
  await call('update-node', { node_id: b, set_fields: { client: ['Harbor Fund'] } });
  expect(await undo(operation_id)).toMatchObject({ total_conflicts: 1, conflicts: [{ node_id: b }] });
  expect(a && file('Fix the roof')).toEqual(before);
  expect(file('Book a venue').join('\n')).toContain('Harbor Fund');
});
