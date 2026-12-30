// Values that aren't choices of their field no longer end a change to a type (#1011): the call says
// what to do with each, and the values, the choices and the type change together, in one undo.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { createGlobalField, getGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { readCurrentClaims } from '../../src/schema/claims.js';
import { globalClassificationHash } from '../../src/classification/definitions.js';
import { loadNodeState } from '../../src/pipeline/node-state.js';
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
  createGlobalField(db, { name: 'status', field_type: 'enum', enum_values: ['open', 'done'], overrides_allowed: { enum_values: true } });
  createGlobalField(db, { name: 'due', field_type: 'date' });
  createSchemaDefinition(db, { name: 'task', field_claims: [] });
  createSchemaDefinition(db, { name: 'project', field_claims: [{ field: 'status' }] });
});

afterEach(() => { db.close(); cleanup(); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(name: string, args: Record<string, unknown>): Promise<any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tool = (server as any)._registeredTools[name];
  // Through the tool's own input schema, as a client's call goes.
  const result = await (tool.callback ?? tool.handler)(tool.inputSchema.parse(args));
  return JSON.parse(result.content[0].text);
}

const node = (title: string, fields: Record<string, unknown>, types = ['task']): string => executeMutation(db, writeLock, vaultPath, {
  source: 'tool', node_id: null, file_path: `${title}.md`, title, types, fields, body: 'Text.',
}).node_id;
const statusOf = (id: string): unknown => loadNodeState(db, id)!.currentFields.status;
const file = (path: string): string => readFileSync(join(vaultPath, path), 'utf8');
const claims = (type: string): string[] => readCurrentClaims(db, type).map(claim => claim.field);
const choices = (): string[] => getGlobalField(db, 'status')!.enum_values!;
const add = { name: 'task', add_field_claims: [{ field: 'status' }] };

describe('update-schema value_fixes', () => {
  it('names the values in the way, and the settings as they are called', async () => {
    node('Fix the roof', { status: 'active' });
    const refused = await call('update-schema', { ...add, dry_run: true });
    expect(refused.error).toMatchObject({ code: 'VALIDATION_FAILED', details: { groups: [{ reason: 'ENUM_INVALID', field: 'status', count: 1, invalid_values: [{ value: 'active', count: 1 }] }] } });
    const { message } = refused.error.details.groups[0];
    expect(message).toContain('value_fixes');
    expect(message).toContain('overrides_allowed.enum_values');
    expect(message).not.toContain('enum_values_override');
  });

  it('adds, changes and clears in one change, and one undo puts it all back', async () => {
    const ids = [node('Fix the roof', { status: 'active' }), node('Book a venue', { status: 'Started' }), node('Water plants', { status: 'maybe' }), node('Call Dana', { status: 'open' }), node('No status', {})];
    const files = ['Fix the roof.md', 'Book a venue.md', 'Water plants.md', 'Call Dana.md', 'No status.md'];
    const before = files.map(file);
    const fixes = [{ field: 'status', value: 'active', action: 'add_choice' }, { field: 'status', value: 'Started', action: 'change', to: 'open' }, { field: 'status', value: 'maybe', action: 'clear' }];

    const preview = await call('update-schema', { ...add, value_fixes: fixes, dry_run: true });
    expect(preview).toMatchObject({ ok: true, data: { claims_added: ['status'], propagation: { values_fixed: 2 } } });
    expect([choices(), claims('task'), files.map(file)]).toEqual([['open', 'done'], [], before]);

    const done = await call('update-schema', { ...add, value_fixes: fixes });
    expect(done).toMatchObject({ ok: true, data: { propagation: { values_fixed: 2 } } });
    expect(choices()).toEqual(['open', 'done', 'active']);
    expect(claims('task')).toEqual(['status']);
    expect(ids.map(statusOf)).toEqual(['active', 'open', undefined, 'open', undefined]);
    expect(file('Book a venue.md')).toContain('status: open');
    expect(file('Water plants.md')).not.toContain('status');
    // Every catalog that shows the choices has the new one.
    expect(file('.schemas/project.yaml')).toContain('active');
    expect(file('.schemas/_fields.yaml')).toContain('active');

    const undone = await call('undo-operations', { operation_ids: [done.data.operation_id], dry_run: false });
    expect(undone.ok).toBe(true);
    expect([choices(), claims('task'), claims('project')]).toEqual([['open', 'done'], [], ['status']]);
    expect(ids.map(statusOf)).toEqual(['active', 'Started', 'maybe', 'open', undefined]);
    expect(files.map(file)).toEqual(before);
  });

  it('refuses the whole change when a value is left over, or changed to something that is no choice', async () => {
    const id = node('Fix the roof', { status: 'active' });
    node('Water plants', { status: 'maybe' });
    const left = await call('update-schema', { ...add, value_fixes: [{ field: 'status', value: 'active', action: 'add_choice' }] });
    expect(left.error.details.groups).toMatchObject([{ reason: 'ENUM_INVALID', invalid_values: [{ value: 'maybe', count: 1 }] }]);
    const wrong = await call('update-schema', { ...add, value_fixes: [{ field: 'status', value: 'active', action: 'change', to: 'opne' }, { field: 'status', value: 'maybe', action: 'clear' }] });
    expect(wrong.error.details.groups).toMatchObject([{ invalid_values: [{ value: 'opne', count: 1 }] }]);
    expect([choices(), claims('task'), statusOf(id)]).toEqual([['open', 'done'], [], 'active']);
  });

  it('leaves alone a value that fits on a node of another type too, and nodes of other types', async () => {
    createSchemaDefinition(db, { name: 'goal', field_claims: [{ field: 'status', enum_values_override: ['active'] }] });
    const both = node('Both', { status: 'active' }, ['task', 'goal']);
    const only = node('Only', { status: 'active' });
    const goal = node('Goal', { status: 'active' }, ['goal']);
    expect((await call('update-schema', { ...add, value_fixes: [{ field: 'status', value: 'active', action: 'change', to: 'open' }] })).ok).toBe(true);
    expect([both, only, goal].map(statusOf)).toEqual(['active', 'open', 'active']);
  });

  it('repairs a value that was no choice before the call, also without any other change', async () => {
    const id = node('Launch', { status: 'open' }, ['project']);
    db.prepare("UPDATE node_fields SET value_text = 'active' WHERE node_id = ?").run(id);
    const blocked = await call('update-schema', { name: 'project', add_field_claims: [{ field: 'due' }], dry_run: true });
    expect(blocked.error.details.groups).toMatchObject([{ reason: 'ENUM_INVALID', field: 'status' }]);
    expect((await call('update-schema', { name: 'project', value_fixes: [{ field: 'status', value: 'active', action: 'change', to: 'done' }] })).ok).toBe(true);
    expect(statusOf(id)).toBe('done');
    expect((await call('update-schema', { name: 'project', add_field_claims: [{ field: 'due' }], dry_run: true })).ok).toBe(true);
  });

  it('adds one choice for two spellings of it, and works with the hash of grouped choices', async () => {
    db.prepare('UPDATE global_fields SET enum_groups = ? WHERE name = ?').run(JSON.stringify({ version: 1, groups: [{ name: 'closed', values: ['done'] }] }), 'status');
    const ids = [node('Fix the roof', { status: 'active' }), node('Book a venue', { status: 'Active' })];
    const hash = globalClassificationHash(getGlobalField(db, 'status')!);
    const fixes = ['active', 'Active'].map(value => ({ field: 'status', value, action: 'add_choice' }));
    const done = await call('update-schema', { name: 'task', add_field_claims: [{ field: 'status', expected_global_enum_groups_hash: hash }], value_fixes: fixes });
    expect(done.ok).toBe(true);
    expect(choices()).toEqual(['open', 'done', 'active']);
    expect(ids.map(statusOf)).toEqual(['active', 'active']);
  });

  it('does what was said for a value that a new choice would have made fit', async () => {
    const ids = [node('Fix the roof', { status: 'active' }), node('Book a venue', { status: 'Active' }), node('Order chairs', { status: ['active'] })];
    const done = await call('update-schema', { ...add, value_fixes: [{ field: 'status', value: 'active', action: 'add_choice' }, { field: 'status', value: 'Active', action: 'change', to: 'open' }, { field: 'status', value: '["active"]', action: 'clear' }] });
    expect(done).toMatchObject({ ok: true, data: { propagation: { values_fixed: 2 } } });
    expect(ids.map(statusOf)).toEqual(['active', 'open', undefined]);
  });

  it('leaves alone a value that fits, also when asked to add the choice it already is', async () => {
    const ids = [node('Fix the roof', { status: 'open' }), node('Book a venue', { status: 'active' })];
    // As a file written by hand can hold it: the choice in another case.
    db.prepare("UPDATE node_fields SET value_text = 'Open' WHERE node_id = ?").run(ids[0]);
    const done = await call('update-schema', { ...add, value_fixes: [{ field: 'status', value: 'open', action: 'add_choice' }, { field: 'status', value: 'Open', action: 'clear' }, { field: 'status', value: 'active', action: 'change', to: 'done' }] });
    expect(done).toMatchObject({ ok: true, data: { propagation: { values_fixed: 1 } } });
    expect([ids.map(statusOf), choices()]).toEqual([['open', 'done'], ['open', 'done']]);
  });

  it('an undo leaves later values alone: on a skipped node, and on nodes the change never wrote', async () => {
    const skipped = node('Fix the roof', { status: 'Started' }), back = node('Book a venue', { status: 'Started' });
    const added = node('Water plants', { status: 'active' }), other = node('Harbor plan', { status: 'open' }, ['project']);
    const { data: { operation_id } } = await call('update-schema', { ...add, value_fixes: [{ field: 'status', value: 'active', action: 'add_choice' }, { field: 'status', value: 'Started', action: 'change', to: 'open' }] });
    for (const node_id of [skipped, added, other]) await call('update-node', { node_id, set_fields: { status: 'done' } });
    const later = ['Fix the roof.md', 'Water plants.md', 'Harbor plan.md'], files = later.map(file);

    const undone = await call('undo-operations', { operation_ids: [operation_id], dry_run: false, resolve_conflicts: [{ node_id: skipped, action: 'skip' }] });
    expect(undone).toMatchObject({ ok: true, data: { total_skipped: 1 } });
    expect([skipped, added, other, back].map(statusOf)).toEqual(['done', 'done', 'done', 'Started']);
    expect(later.map(file)).toEqual(files);
    expect([choices(), claims('task'), claims('project')]).toEqual([['open', 'done'], [], ['status']]);
  });

  it('says how a value is stored when it isn’t text, and takes it by the same name', async () => {
    node('Fix the roof', { status: 3 }); node('Book a venue', { status: '3' }); node('Water plants', { status: '4' }); node('Call Dana', { status: 5 }); node('No status', { status: ['a'] });
    const refused = await call('update-schema', { ...add, dry_run: true });
    expect(refused.error.details.groups[0].invalid_values).toEqual([
      { value: '3', count: 2, stored_as: 'mixed' }, { value: '4', count: 1 }, { value: '5', count: 1, stored_as: 'number' }, { value: '["a"]', count: 1, stored_as: 'list' },
    ]);
    const fixed = await call('update-schema', { ...add, value_fixes: ['3', '4', '5', '["a"]'].map(value => ({ field: 'status', value, action: 'change', to: 'open' })) });
    expect(fixed).toMatchObject({ ok: true, data: { propagation: { values_fixed: 5 } } });
  });

  it('names only what stands in the way: a missing required value never does', async () => {
    createGlobalField(db, { name: 'owner', field_type: 'string', required: true });
    createSchemaDefinition(db, { name: 'job', field_claims: [{ field: 'status' }] });
    node('Fix the roof', { status: 'open' }, ['job']);
    db.prepare("UPDATE node_fields SET value_text = 'active'").run();
    const refused = await call('update-schema', { name: 'job', add_field_claims: [{ field: 'owner' }], dry_run: true });
    expect(refused.error.details.groups.map((group: { reason: string }) => group.reason)).toEqual(['ENUM_INVALID']);
    expect((await call('update-schema', { name: 'job', add_field_claims: [{ field: 'owner' }], value_fixes: [{ field: 'status', value: 'active', action: 'add_choice' }] })).ok).toBe(true);
  });

  it.each([
    ['a field the type does not get', [{ field: 'due', value: 'x', action: 'clear' }], "names 'due'"],
    ['the same value twice', [{ field: 'status', value: 'x', action: 'clear' }, { field: 'status', value: 'x', action: 'add_choice' }], 'says twice'],
    ['a change without a choice to change to', [{ field: 'status', value: 'x', action: 'change' }], "'to' goes with action 'change'"],
    ['an empty choice', [{ field: 'status', value: ' ', action: 'add_choice' }], "can't be a choice"],
  ])('refuses %s', async (_, value_fixes, words) => {
    const refused = await call('update-schema', { ...add, value_fixes });
    expect(refused.error.code).toBe('INVALID_PARAMS');
    expect(refused.error.message).toContain(words);
    expect(claims('task')).toEqual([]);
  });

  it('sends a new choice to the type’s own list when it has one', async () => {
    const refused = await call('update-schema', { name: 'task', add_field_claims: [{ field: 'status', enum_values_override: ['open'] }], value_fixes: [{ field: 'status', value: 'active', action: 'add_choice' }] });
    expect(refused.error.message).toContain("Add it to the claim's enum_values_override");
    expect([choices(), claims('task')]).toEqual([['open', 'done'], []]);
  });
});

it('names the nodes that keep a field from taking another name', async () => {
  createGlobalField(db, { name: 'phase', field_type: 'string' });
  const id = node('Book a venue', { phase: 'one', step: 'two' });
  expect((await call('rename-global-field', { old_name: 'phase', new_name: 'step' })).error).toMatchObject({ code: 'INVALID_PARAMS', details: { field: 'step', node_ids: [id] } });
});
