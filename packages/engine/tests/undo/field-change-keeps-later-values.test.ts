// Undoing a change to a shared field put the field's old value back on every node, over anything
// edited since, with no conflict (#1036). A later value is only ever replaced after a yes to it.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { createGlobalField, getGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { loadNodeState } from '../../src/pipeline/node-state.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SyncLogger } from '../../src/sync/sync-logger.js';
import { processFileChange } from '../../src/sync/watcher.js';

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
  createGlobalField(db, { name: 'status', field_type: 'enum', enum_values: ['open', 'done'], overrides_allowed: { enum_values: true } });
  createGlobalField(db, { name: 'size', field_type: 'string' });
  createSchemaDefinition(db, { name: 'task', field_claims: [{ field: 'status' }, { field: 'size' }] });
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

const node = (title: string, fields: Record<string, unknown>): string => executeMutation(db, writeLock, vaultPath, {
  source: 'tool', node_id: null, file_path: `${title}.md`, title, types: ['task'], fields, body: 'Text.',
}).node_id;
const fieldsOf = (id: string): Record<string, unknown> => ({ ...loadNodeState(db, id)!.currentFields });
const file = (title: string): string => readFileSync(join(vaultPath, `${title}.md`), 'utf8');
const set = (id: string, fields: Record<string, unknown>): Promise<unknown> => call('update-node', { node_id: id, set_fields: fields });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const undo = (id: string, resolve?: Record<string, 'revert' | 'skip'>, dry_run = false): Promise<any> => call('undo-operations', {
  operation_ids: [id], dry_run, ...(resolve ? { resolve_conflicts: Object.entries(resolve).map(([node_id, action]) => ({ node_id, action })) } : {}),
});

it.each([
  ['a choice', { enum_values: ['open', 'done', 'paused'] }],
  ['the description', { description: 'Where it stands' }],
  ['what a type may change', { overrides_allowed: { enum_values: false } }],
])('leaves every value and file alone when the change was to %s', async (_what, change) => {
  const a = node('Fix the roof', { status: 'open' }), b = node('Book a venue', { status: 'open' }), c = node('Water plants', { status: 'open' });
  const before = getGlobalField(db, 'status');
  const { operation_id } = await call('update-global-field', { name: 'status', ...change });
  await set(a, { status: 'done' });
  await set(b, { status: null });
  const files = ['Fix the roof', 'Book a venue', 'Water plants'].map(file);

  expect(await undo(operation_id, undefined, true)).toMatchObject({ total_conflicts: 0 });
  expect(await undo(operation_id)).toMatchObject({ total_conflicts: 0 });
  expect([a, b, c].map(id => fieldsOf(id).status ?? null)).toEqual(['done', null, 'open']);
  expect(['Fix the roof', 'Book a venue', 'Water plants'].map(file)).toEqual(files);
  expect(getGlobalField(db, 'status')).toEqual(before);
});

it('leaves every value and file alone when the change was a deletion, which writes none', async () => {
  const a = node('Fix the roof', { status: 'open' }), b = node('Book a venue', { status: 'open' }), c = node('Water plants', { status: 'open' });
  const { operation_id } = await call('delete-global-field', { name: 'status' });
  await set(a, { status: 'later' });
  await set(b, { status: null });
  const files = ['Fix the roof', 'Book a venue', 'Water plants'].map(file);

  expect(await undo(operation_id)).toMatchObject({ total_conflicts: 0 });
  expect([a, b, c].map(id => fieldsOf(id).status ?? null)).toEqual(['later', null, 'open']);
  expect(['Fix the roof', 'Book a venue', 'Water plants'].map(file)).toEqual(files);
  expect(getGlobalField(db, 'status')!.enum_values).toEqual(['open', 'done']);
});

it('takes a later value back to the old name with an undone rename', async () => {
  const a = node('Fix the roof', { status: 'open' }), b = node('Book a venue', { status: 'open' }), c = node('Water plants', { status: 'open' });
  const { operation_id } = await call('rename-global-field', { old_name: 'status', new_name: 'state' });
  await set(a, { state: 'done' });
  await set(b, { state: null });

  expect(await undo(operation_id)).toMatchObject({ total_conflicts: 0 });
  expect([a, b, c].map(fieldsOf)).toEqual([{ status: 'done' }, {}, { status: 'open' }]);
  expect(file('Fix the roof')).toMatch(/^status: done$/m);
  expect(file('Fix the roof')).not.toContain('state');
  expect(file('Book a venue')).not.toMatch(/state|status: open/);
});

it('asks about a node that has a value under both names when a rename is undone', async () => {
  const a = node('Fix the roof', { status: 'open' }), b = node('Book a venue', { status: 'open' });
  const { operation_id } = await call('rename-global-field', { old_name: 'status', new_name: 'state' });
  await set(a, { status: 'waiting' });
  await set(b, { status: 'waiting' });
  const kept = file('Fix the roof');

  const preview = await undo(operation_id, undefined, true);
  expect(preview.conflicts.map((c: { node_id: string; reason: string }) => [c.node_id, c.reason])).toEqual(expect.arrayContaining([[a, 'modified_after_operation'], [b, 'modified_after_operation']]));
  expect(await undo(operation_id, { [a]: 'skip', [b]: 'revert' })).toMatchObject({ total_conflicts: 2, total_skipped: 1 });
  expect([fieldsOf(a), fieldsOf(b)]).toEqual([{ status: 'waiting', state: 'open' }, { status: 'open' }]);
  expect(file('Fix the roof')).toBe(kept);
});

it('puts converted and discarded values back, and asks about the ones changed since', async () => {
  const titles = ['Same', 'Left out', 'Taken back', 'Unasked', 'Emptied', 'Discarded', 'Filled since'];
  const [same, left, taken, unasked, emptied, discarded, filled] = titles.map(title => node(title, { size: ['Discarded', 'Filled since'].includes(title) ? 'big' : '3' })) as [string, string, string, string, string, string, string];
  const before = titles.map(file);
  const { operation_id } = await call('update-global-field', { name: 'size', field_type: 'number', confirm: true, discard_uncoercible: true });
  expect([same, discarded].map(id => fieldsOf(id).size ?? null)).toEqual([3, null]);
  for (const id of [left, taken, unasked, filled]) await set(id, { size: 8 });
  await set(emptied, { size: null });
  // A change to another field is no later value of this one.
  await set(same, { status: 'done' });

  const preview = await undo(operation_id, undefined, true);
  expect(preview.conflicts.map((c: { node_id: string }) => c.node_id).sort()).toEqual([left, taken, unasked, emptied, filled].sort());
  expect(preview.conflicts.find((c: { node_id: string }) => c.node_id === left)).toMatchObject({
    file_path: 'Left out.md', reason: 'modified_after_operation', current_summary: { size: 8 }, would_restore_summary: { size: '3' },
  });

  const later = ['Left out', 'Unasked', 'Filled since'].map(file);
  expect(await undo(operation_id, { [left]: 'skip', [taken]: 'revert', [emptied]: 'revert' })).toMatchObject({ total_conflicts: 5, total_skipped: 1 });
  expect([same, left, taken, unasked, emptied, discarded, filled].map(id => fieldsOf(id).size)).toEqual(['3', 8, '3', 8, '3', 'big', 8]);
  expect(fieldsOf(same).status).toBe('done');
  expect(['Left out', 'Unasked', 'Filled since'].map(file)).toEqual(later);
  expect([file('Taken back'), file('Emptied'), file('Discarded')]).toEqual([before[2], before[4], before[5]]);
});

it('asks about a field left empty by hand where the change of type had discarded a value', async () => {
  const id = node('Fix the roof', { size: 'big' });
  const { operation_id } = await call('update-global-field', { name: 'size', field_type: 'number', confirm: true, discard_uncoercible: true });
  writeFileSync(join(vaultPath, 'Fix the roof.md'), file('Fix the roof').replace('---\n', '---\nsize:\n'));
  processFileChange(join(vaultPath, 'Fix the roof.md'), 'Fix the roof.md', db, writeLock, vaultPath);

  expect((await undo(operation_id, undefined, true)).conflicts).toMatchObject([{ node_id: id, would_restore_summary: { size: 'big' } }]);
  await undo(operation_id, { [id]: 'revert' });
  expect(file('Fix the roof')).toMatch(/^size: big$/m);
});

it('undoes a later edit and the type change under it together, with nothing to ask', async () => {
  const a = node('Fix the roof', { size: '3' }), before = file('Fix the roof');
  const { operation_id } = await call('update-global-field', { name: 'size', field_type: 'number', confirm: true });
  const edit = await call('update-node', { node_id: a, set_fields: { size: 8 } });
  const history = db.prepare("SELECT operation_id FROM undo_operations WHERE source_tool = 'update-node'").all() as Array<{ operation_id: string }>;
  expect(edit).toBeTruthy();
  const ids = [operation_id, history[0]!.operation_id];

  expect(await call('undo-operations', { operation_ids: ids, dry_run: true })).toMatchObject({ total_conflicts: 0 });
  expect(await call('undo-operations', { operation_ids: ids, dry_run: false })).toMatchObject({ total_conflicts: 0 });
  expect(fieldsOf(a)).toEqual({ size: '3' });
  expect(file('Fix the roof')).toBe(before);
});

it('takes a link for the same value once its file was read again, and keeps one added since', async () => {
  db.prepare("INSERT INTO meta (key, value) VALUES ('reference_resolution_policy_version', '2')").run();
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  const read = (title: string, content: string): void => {
    writeFileSync(join(vaultPath, `${title}.md`), content);
    processFileChange(join(vaultPath, `${title}.md`), `${title}.md`, db, writeLock, vaultPath);
  };
  const stored = (title: string): unknown => db.prepare("SELECT f.value_text, f.value_raw_text FROM node_fields f JOIN nodes n ON n.id = f.node_id WHERE n.title = ? AND f.field_name = 'client'").get(title);
  const bare = { value_text: 'Acme', value_raw_text: null };
  read('Fix the roof', '---\nclient: Acme\n---\nText.\n');
  read('Book a venue', '---\nclient: Acme\n---\nText.\n');

  // A deletion stores the brackets the definition gave, and its undo takes just those back.
  const deleted = await call('delete-global-field', { name: 'client' });
  read('Book a venue', '---\nclient: "[[Acme|The client]]"\n---\nText.\n');
  expect(await undo(deleted.operation_id)).toMatchObject({ total_conflicts: 0 });
  expect([stored('Fix the roof'), stored('Book a venue')]).toEqual([bare, { value_text: 'Acme', value_raw_text: '[[Acme|The client]]' }]);

  // An edit of the text around it is no later value, however the link is stored after it.
  read('Fix the roof', '---\nclient: "[[Acme]]"\n---\nText.\n');
  const changed = await call('update-global-field', { name: 'client', field_type: 'list', list_item_type: 'reference', confirm: true });
  read('Fix the roof', file('Fix the roof') + 'More.\n');
  expect(await undo(changed.operation_id)).toMatchObject({ total_conflicts: 0 });
  expect(file('Fix the roof')).toMatch(/^client: .*Acme/m);
  expect(file('Fix the roof')).toContain('More.');
});

it('waits for an unread save only where the undo writes', async () => {
  const id = node('Fix the roof', { size: '3', status: 'open' });
  const settings = await call('update-global-field', { name: 'status', enum_values: ['open', 'done', 'paused'] });
  const type = await call('update-global-field', { name: 'size', field_type: 'number', confirm: true });
  await set(id, { size: 8 });
  const saved = file('Fix the roof') + 'A line typed a moment ago.\n';
  writeFileSync(join(vaultPath, 'Fix the roof.md'), saved);

  // Neither writes this node: one changed no value, and its later value is left as it is in the other.
  await undo(settings.operation_id);
  const refused = JSON.parse((await (server as unknown as { _registeredTools: Record<string, { handler: (args: unknown) => Promise<{ content: Array<{ text: string }> }> }> })
    ._registeredTools['undo-operations']!.handler({ operation_ids: [type.operation_id], dry_run: false, resolve_conflicts: [{ node_id: id, action: 'revert' }] })).content[0]!.text);
  expect(refused.error.code).toBe('CONTENT_HASH_MISMATCH');
  await undo(type.operation_id, { [id]: 'skip' });
  expect(file('Fix the roof')).toBe(saved);
});

it('moves a field emptied since back to its old name, unless that name has a value again, and waits for an unread save there', async () => {
  const byHand = (title: string, change: (content: string) => string): void => {
    writeFileSync(join(vaultPath, `${title}.md`), change(file(title)));
    processFileChange(join(vaultPath, `${title}.md`), `${title}.md`, db, writeLock, vaultPath);
  };
  const a = node('Fix the roof', { status: 'open' }), b = node('Book a venue', { status: 'open' });
  const { operation_id } = await call('rename-global-field', { old_name: 'status', new_name: 'state' });
  byHand('Fix the roof', content => content.replace('state: open', 'state:'));
  byHand('Book a venue', content => content.replace('state: open', 'state:\nstatus: waiting'));
  const read = file('Fix the roof'), kept = file('Book a venue');

  writeFileSync(join(vaultPath, 'Fix the roof.md'), read + 'A line typed a moment ago.\n');
  await expect(undo(operation_id)).rejects.toThrow('CONTENT_HASH_MISMATCH');
  expect(file('Fix the roof')).toBe(read + 'A line typed a moment ago.\n');

  writeFileSync(join(vaultPath, 'Fix the roof.md'), read);
  expect(await undo(operation_id)).toMatchObject({ total_conflicts: 0 });
  expect(file('Fix the roof')).toBe(read.replace('state:', 'status:'));
  expect(file('Book a venue')).toBe(kept);
  expect([fieldsOf(a).status ?? null, fieldsOf(b).status]).toEqual([null, 'waiting']);
});

it.each([
  ['a link', { field_type: 'reference' as const }, 'Acme', 'Northwind'],
  ['a list of links', { field_type: 'list' as const, list_item_type: 'reference' as const }, ['Acme', 'Dana Whitfield'], ['Northwind']],
])('gives %s its brackets back in a file written while the field was deleted, and leaves the other files alone', async (_what, definition, value, later) => {
  createGlobalField(db, { name: 'client', ...definition });
  await call('update-schema', { name: 'task', add_field_claims: [{ field: 'client' }] });
  const a = node('Fix the roof', { client: value }), b = node('Book a venue', { client: value });
  node('Water plants', { client: value });
  const { operation_id } = await call('delete-global-field', { name: 'client' });
  await call('update-node', { node_id: a, append_body: 'More.' });
  await set(b, { client: later });
  // Not touched since, so the undo has no business with it, and an unread save there is no reason to wait.
  writeFileSync(join(vaultPath, 'Water plants.md'), file('Water plants') + 'A line typed a moment ago.\n');
  const waterPlants = file('Water plants');

  expect((await undo(operation_id)).total_conflicts).toBe(0);
  const lines = (names: string | string[]): string => (Array.isArray(names) ? `client:\n${names.map(name => `  - "[[${name}]]"`).join('\n')}\n` : `client: "[[${names}]]"\n`);
  expect(file('Fix the roof')).toContain(lines(value));
  expect(file('Fix the roof')).toContain('More.');
  expect(file('Book a venue')).toContain(lines(later));
  expect(file('Water plants')).toBe(waterPlants);
});

it('waits for an unread save in a file whose links get their brackets back', async () => {
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  await call('update-schema', { name: 'task', add_field_claims: [{ field: 'client' }] });
  const a = node('Fix the roof', { client: 'Acme' });
  const { operation_id } = await call('delete-global-field', { name: 'client' });
  await call('update-node', { node_id: a, append_body: 'More.' });
  writeFileSync(join(vaultPath, 'Fix the roof.md'), file('Fix the roof') + 'A line typed a moment ago.\n');
  await expect(undo(operation_id)).rejects.toThrow('CONTENT_HASH_MISMATCH');
});

// The web app deletes a field together with its values this way, and undoes both at once (#1012).
it.each([
  ['a link', { field_type: 'reference' as const }, 'Acme'],
  ['links', { field_type: 'list' as const, list_item_type: 'reference' as const }, ['Acme', 'Northwind']],
  ['a date', { field_type: 'date' as const }, '2026-12-01'],
  ['required text', { field_type: 'string' as const, required: true }, 'big'],
])('puts every file back after a field was deleted and its values removed: %s', async (_what, definition, value) => {
  createGlobalField(db, { name: 'extra', ...definition });
  await call('update-schema', { name: 'task', add_field_claims: [{ field: 'extra' }] });
  const titles = ['Fix the roof', 'Book a venue'];
  for (const title of titles) node(title, { extra: value, size: 'small' });
  // A line put back stands below the others: an undo doesn't know where it was.
  const linesOf = (title: string): string[] => file(title).split('\n').sort();
  const before = titles.map(linesOf);

  const deleted = await call('delete-global-field', { name: 'extra' });
  const removed = await call('update-node', { query: { fields: { extra: { exists: true } } }, set_fields: { extra: null }, dry_run: false });
  expect(removed).toMatchObject({ updated: 2, errors: [] });
  for (const title of titles) expect(file(title)).not.toContain('extra');

  const undone = await call('undo-operations', { operation_ids: [deleted.operation_id, removed.operation_id], dry_run: false });
  expect(undone.conflicts).toEqual([]);
  expect(titles.map(linesOf)).toEqual(before);
});
