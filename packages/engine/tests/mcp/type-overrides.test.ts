// A type's own setting that the shared field doesn't allow (#1010): it can be cleared in one call,
// turning a permission off names the types that use it, and vault-doctor lists what is left over.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { classificationDb } from '../helpers/classification-fixture.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { createGlobalField, getGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { readCurrentClaims, type ClaimDiffShape } from '../../src/schema/claims.js';
import { globalClassificationHash } from '../../src/classification/definitions.js';
import { inputDefinitionHash } from '../../src/classification/preview.js';
import { loadClassificationInput } from '../../src/classification/read.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SyncLogger } from '../../src/sync/sync-logger.js';

const ALL = { required: true, default_value: true, enum_values: true, ai_guessable: true };
const NONE = { required: false, default_value: false, enum_values: false, ai_guessable: false };

let db: Database.Database;
let vaultPath: string;
let cleanup: () => void;
let writeLock: WriteLockManager;
let server: McpServer;

function serve(database: Database.Database): void {
  db = database;
  writeLock = new WriteLockManager();
  server = new McpServer({ name: 'test', version: '0' });
  registerAllTools(server, db, { writeLock, vaultPath, syncLogger: new SyncLogger(db) });
}

beforeEach(() => {
  ({ vaultPath, cleanup } = createTempVault());
  serve(createTestDb());
  createGlobalField(db, { name: 'status', field_type: 'enum', enum_values: ['open', 'done'], overrides_allowed: ALL });
  createGlobalField(db, { name: 'summary', field_type: 'string', overrides_allowed: ALL });
  createSchemaDefinition(db, { name: 'task', field_claims: [
    { field: 'status', label: 'State', required: true, ai_guessable: true, default_value: 'open', default_value_overridden: true, enum_values_override: ['open', 'waiting'] },
    { field: 'summary', default_value: 'None yet', default_value_overridden: true },
  ] });
  createSchemaDefinition(db, { name: 'project', field_claims: [{ field: 'status', required: false }] });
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

/** The permissions turned off the way they were before this: with the types' settings left in place. */
function forbid(field: string): void {
  db.prepare(`UPDATE global_fields SET overrides_allowed_required = 0, overrides_allowed_default_value = 0,
    overrides_allowed_enum_values = 0, overrides_allowed_ai_guessable = 0 WHERE name = ?`).run(field);
}
const claim = (type: string, field: string): ClaimDiffShape => readCurrentClaims(db, type).find(entry => entry.field === field)!;
const operations = (): number => (db.prepare('SELECT COUNT(*) AS n FROM undo_operations').get() as { n: number }).n;
const node = (title: string, types: string[], fields: Record<string, unknown>): string => executeMutation(db, writeLock, vaultPath, {
  source: 'tool', node_id: null, file_path: `${title}.md`, title, types, fields, body: '',
}).node_id;

describe('update-schema', () => {
  it.each([
    ['required', { required: null }, { required: null }],
    ['its default', { default_value_overridden: false }, { default_value: undefined }],
    ['its default, with a null beside it', { default_value: null, default_value_overridden: false }, { default_value: undefined }],
    ['its choices', { enum_values_override: null }, { enum_values_override: null }],
    ['AI may fill it', { ai_guessable: null }, { ai_guessable: null }],
  ])('clears %s in one call, though the shared field allows none of it', async (_, change, cleared) => {
    forbid('status');
    forbid('summary');
    const before = claim('task', 'status');

    const preview = await call('update-schema', { name: 'task', update_field_claims: [{ field: 'status', ...change }], dry_run: true });
    expect(preview).toMatchObject({ ok: true, data: { claims_modified: ['status'] } });
    expect(claim('task', 'status')).toEqual(before);

    const result = await call('update-schema', { name: 'task', update_field_claims: [{ field: 'status', ...change }] });
    expect(result.ok).toBe(true);
    // The rest of the claim, and the other field's leftover, stay as they are.
    expect(claim('task', 'status')).toEqual({ ...before, ...cleared });
    expect(claim('task', 'summary').default_value).toBe('None yet');
  });

  it('still refuses to set one, also to the value it has', async () => {
    forbid('status');
    for (const change of [{ required: true }, { default_value: 'open' }, { enum_values_override: ['open'] }, { ai_guessable: true }]) {
      const result = await call('update-schema', { name: 'task', update_field_claims: [{ field: 'status', ...change }] });
      expect(result.error.details.groups).toEqual([expect.objectContaining({ reason: 'OVERRIDE_NOT_ALLOWED', field: 'status' })]);
    }
  });

  it('is not held up by a leftover setting when something else changes', async () => {
    forbid('status');
    forbid('summary');
    expect((await call('update-schema', { name: 'task', update_field_claims: [{ field: 'summary', label: 'In short' }] })).ok).toBe(true);
    expect(claim('task', 'summary')).toMatchObject({ label: 'In short', default_value: 'None yet' });
  });

  it('removes a field and adds it back afresh in one call', async () => {
    const id = node('Paint the shed', ['task'], { status: 'waiting', summary: 'Two coats' });

    const swapped = await call('update-schema', { name: 'task', remove_field_claims: ['summary'], add_field_claims: [{ field: 'summary', label: 'In short' }] });

    expect(swapped).toMatchObject({ ok: true, data: { propagation: { fields_orphaned: 0 } } });
    expect(claim('task', 'summary')).toMatchObject({ label: 'In short', default_value: undefined });
    expect(db.prepare("SELECT value_text FROM node_fields WHERE node_id = ? AND field_name = 'summary'").get(id)).toEqual({ value_text: 'Two coats' });

    // Changed and removed in one call, it is removed.
    const gone = await call('update-schema', { name: 'task', remove_field_claims: ['summary'], update_field_claims: [{ field: 'summary', label: 'x' }], confirm_large_change: true });
    expect(gone.ok).toBe(true);
    expect(claim('task', 'summary')).toBeUndefined();
  });
});

describe('update-global-field, turning a permission off', () => {
  it('is refused while types use it, names them, and changes nothing', async () => {
    const before = operations();
    const result = await call('update-global-field', { name: 'status', overrides_allowed: { required: false, default_value: false } });

    expect(result.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(result.error.message).toContain("2 types have their own settings for 'status' that the field would not allow after this: project (required), task (required, default_value).");
    expect(result.error.details).toEqual({ type_overrides: [
      { type: 'project', field: 'status', overrides: ['required'] }, { type: 'task', field: 'status', overrides: ['required', 'default_value'] },
    ] });
    expect(getGlobalField(db, 'status')!.overrides_allowed).toMatchObject(ALL);
    expect(operations()).toBe(before);
  });

  it('clears them on clear_type_overrides, and one undo brings everything back', async () => {
    node('Paint the shed', ['task'], { status: 'open', summary: 'Two coats' });
    const before = { task: readCurrentClaims(db, 'task'), project: readCurrentClaims(db, 'project') };

    const result = await call('update-global-field', { name: 'status', required: true, overrides_allowed: NONE, clear_type_overrides: true });

    expect(result).toMatchObject({ ok: true, data: { field: { required: true, overrides_allowed: NONE }, cleared_type_overrides: [
      { type: 'project', overrides: ['required'] }, { type: 'task', overrides: ['required', 'default_value', 'enum_values', 'ai_guessable'] },
    ] } });
    expect(claim('task', 'status')).toMatchObject({ label: 'State', required: null, default_value: undefined, enum_values_override: null, ai_guessable: null });
    expect(claim('project', 'status').required).toBeNull();
    // Another field's own settings are not this call's business.
    expect(claim('task', 'summary').default_value).toBe('None yet');

    expect((await call('undo-operations', { operation_ids: [result.data.operation_id], dry_run: false })).ok).toBe(true);
    expect({ task: readCurrentClaims(db, 'task'), project: readCurrentClaims(db, 'project') }).toEqual(before);
    expect(getGlobalField(db, 'status')).toMatchObject({ required: false, overrides_allowed: ALL });
  });

  it('is refused when a node holds a choice only its type allows, with the choice, and changes nothing', async () => {
    node('Paint the shed', ['task'], { status: 'waiting', summary: 'Two coats' });
    const before = operations();

    const result = await call('update-global-field', { name: 'status', overrides_allowed: { enum_values: false }, clear_type_overrides: true });

    expect(result.error).toMatchObject({ code: 'VALIDATION_FAILED', details: { groups: [{ reason: 'ENUM_INVALID', field: 'status', invalid_values: [{ value: 'waiting', count: 1 }] }] } });
    expect(claim('task', 'status').enum_values_override).toEqual(['open', 'waiting']);
    expect(getGlobalField(db, 'status')!.overrides_allowed.enum_values).toBe(true);
    expect(operations()).toBe(before);
  });

  it('leaves other changes alone when it was off already, and clears leftovers when asked', async () => {
    forbid('status');
    expect((await call('update-global-field', { name: 'status', description: 'Where it stands', overrides_allowed: NONE })).ok).toBe(true);
    expect(claim('task', 'status').required).toBe(true);

    expect((await call('update-global-field', { name: 'status', clear_type_overrides: true })).ok).toBe(true);
    expect(claim('task', 'status')).toMatchObject({ required: null, default_value: undefined, enum_values_override: null, ai_guessable: null });
  });

  it('names everything the confirmed call clears, leftovers included', async () => {
    db.prepare("UPDATE global_fields SET overrides_allowed_default_value = 0 WHERE name = 'status'").run();
    const refused = await call('update-global-field', { name: 'status', overrides_allowed: { required: false } });
    expect(refused.error.details.type_overrides).toEqual([
      { type: 'project', field: 'status', overrides: ['required'] }, { type: 'task', field: 'status', overrides: ['required', 'default_value'] },
    ]);
    const cleared = await call('update-global-field', { name: 'status', overrides_allowed: { required: false }, clear_type_overrides: true });
    expect(cleared.data.cleared_type_overrides).toEqual(refused.error.details.type_overrides);
  });

  it('checks a type without its own choices against the choices the same call sets', async () => {
    db.prepare("UPDATE global_fields SET overrides_allowed_enum_groups = 1 WHERE name = 'status'").run();
    db.prepare("UPDATE schema_field_claims SET enum_groups_override = ? WHERE schema_name = 'task' AND field = 'status'")
      .run(JSON.stringify({ version: 1, groups: [{ name: 'later', values: ['waiting'] }] }));
    node('Paint the shed', ['task'], { status: 'waiting', summary: 'Two coats' });
    const change = { name: 'status', overrides_allowed: { enum_values: false }, clear_type_overrides: true, expected_enum_groups_hash: globalClassificationHash(getGlobalField(db, 'status')!) };

    // The type's group names a choice the shared field would not have.
    expect((await call('update-global-field', { ...change, enum_values: ['open', 'done', 'later'] })).error.code).toBe('CLASSIFICATION_INVALID_CONFIG');
    expect(claim('task', 'status').enum_values_override).toEqual(['open', 'waiting']);

    expect((await call('update-global-field', { ...change, enum_values: ['open', 'done', 'waiting'] })).ok).toBe(true);
    expect(claim('task', 'status')).toMatchObject({ enum_values_override: null, enum_groups_override: { groups: [{ name: 'later', values: ['waiting'] }] } });
  });

  it('does the same for groups of choices', async () => {
    db.close();
    serve(classificationDb());
    const guard = { expected_enum_groups_hash: globalClassificationHash(getGlobalField(db, 'status')!) };
    const off = { name: 'status', overrides_allowed: { enum_groups: false }, ...guard };

    expect((await call('update-global-field', off)).error).toMatchObject({ code: 'CONFIRMATION_REQUIRED', details: { type_overrides: [{ type: 'project', field: 'status', overrides: ['enum_groups'] }] } });
    expect((await call('update-global-field', { ...off, clear_type_overrides: true, expected_enum_groups_hash: 'old' })).error.code).toBe('CLASSIFICATION_STALE_DEFINITION');
    expect(claim('project', 'status').enum_groups_override).not.toBeNull();
    expect((await call('update-global-field', { ...off, clear_type_overrides: true })).ok).toBe(true);
    expect(claim('project', 'status').enum_groups_override).toBeNull();
  });
});

it('names every hash that is missing or out of date, with its field and the right value', async () => {
  db.close();
  serve(classificationDb());
  const global = globalClassificationHash(getGlobalField(db, 'status')!);
  const own = inputDefinitionHash(loadClassificationInput(db, { schema: 'project', field: 'status' }));
  const change = { field: 'status', enum_groups_override: null };

  const both = (await call('update-schema', { name: 'project', update_field_claims: [{ ...change, expected_enum_groups_hash: 'old' }] })).error;
  expect(both.code).toBe('CLASSIFICATION_STALE_DEFINITION');
  expect(both.details.stale).toEqual([
    { parameter: 'expected_global_enum_groups_hash', field: 'status', type: 'project', expected_hash: null, current_hash: global },
    { parameter: 'expected_enum_groups_hash', field: 'status', type: 'project', expected_hash: 'old', current_hash: own },
  ]);
  expect(both.message).toContain(`expected_global_enum_groups_hash for 'status' on type 'project' is missing (now ${global}); expected_enum_groups_hash for 'status' on type 'project' is out of date (now ${own})`);

  const one = (await call('update-schema', { name: 'project', update_field_claims: [{ ...change, expected_global_enum_groups_hash: global, expected_enum_groups_hash: global }] })).error;
  expect(one.details.stale.map((entry: { parameter: string }) => entry.parameter)).toEqual(['expected_enum_groups_hash']);

  expect((await call('update-schema', { name: 'project', update_field_claims: [{ ...change, expected_global_enum_groups_hash: global, expected_enum_groups_hash: own }] })).ok).toBe(true);
});

it('vault-doctor lists a type’s own setting that the shared field does not allow', async () => {
  const report = async () => (await call('vault-doctor', {})).data.invariants.find((entry: { name: string }) => entry.name === 'type_overrides_not_allowed');
  expect(await report()).toMatchObject({ ok: true, count: 0 });
  db.prepare("UPDATE global_fields SET overrides_allowed_required = 0 WHERE name = 'status'").run();
  expect(await report()).toMatchObject({ ok: false, count: 2, detail: expect.stringContaining(': project.status (required), task.status (required)') });
});
