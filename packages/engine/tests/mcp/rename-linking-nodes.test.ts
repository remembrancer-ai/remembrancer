// A rename or a move rewrites the links in every node that links to the renamed one (#1009). A
// problem such a node already had doesn't stop it and is reported; one the new name would cause
// does, and the refusal names every node that has it. The dry run gives the write's answer.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { fullIndex } from '../../src/indexer/indexer.js';
import { registerBatchMutate } from '../../src/mcp/tools/batch-mutate.js';
import { registerUndoOperations } from '../../src/mcp/tools/undo-operations.js';
import { registerUpdateNode } from '../../src/mcp/tools/update-node.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';

interface Answer {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  warnings: Array<{ code: string; message: string; severity: string; op_index?: number; details?: Record<string, unknown> }>;
}

let db: Database.Database;
let vaultPath: string;
let writeLock: WriteLockManager;

beforeEach(() => {
  db = createTestDb();
  vaultPath = mkdtempSync(join(tmpdir(), 'vault-engine-linking-nodes-'));
  writeLock = new WriteLockManager();
});
afterEach(() => {
  db.close();
  rmSync(vaultPath, { recursive: true, force: true });
});

const path = (relPath: string) => join(vaultPath, relPath);
const read = (relPath: string) => readFileSync(path(relPath), 'utf8');
function save(relPath: string, content: string): void {
  mkdirSync(dirname(path(relPath)), { recursive: true });
  writeFileSync(path(relPath), content);
}

async function call(tool: 'update-node' | 'batch-mutate' | 'undo-operations', args: Record<string, unknown>): Promise<Answer> {
  let handler!: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text: string }> }>;
  const server = { tool: (_name: string, _description: string, _schema: unknown, fn: typeof handler) => { handler = fn; } } as unknown as McpServer;
  if (tool === 'update-node') registerUpdateNode(server, db, writeLock, vaultPath);
  else if (tool === 'batch-mutate') registerBatchMutate(server, db, writeLock, vaultPath);
  else registerUndoOperations(server, db, writeLock, vaultPath);
  return JSON.parse((await handler(args, {})).content[0].text) as Answer;
}

const linkingWarnings = (answer: Answer) => answer.warnings.filter(warning => warning.code === 'LINKING_NODE_INVALID');
const node = (filePath: string) => db.prepare('SELECT id, title, version FROM nodes WHERE file_path = ?').get(filePath) as { id: string; title: string; version: number };
const undoCount = () => (db.prepare('SELECT COUNT(*) AS n FROM undo_operations').get() as { n: number }).n;
const field = (filePath: string, name: string) => db.prepare('SELECT value_text FROM node_fields WHERE node_id = ? AND field_name = ?').get(node(filePath).id, name);

/** A project type, and a task type with a required context, and a stage and a client chosen from lists. */
function vault(policy: 1 | 2): void {
  db.prepare("INSERT INTO meta (key, value) VALUES ('reference_resolution_policy_version', ?)").run(String(policy));
  createGlobalField(db, { name: 'project', field_type: 'reference', reference_target: 'project' });
  createGlobalField(db, { name: 'context', field_type: 'string', required: true });
  createGlobalField(db, { name: 'stage', field_type: 'enum', enum_values: ['open', 'done', 'paused'] });
  createGlobalField(db, { name: 'client', field_type: 'enum', enum_values: ['Acme', 'Northwind'] });
  createSchemaDefinition(db, { name: 'project', field_claims: [] });
  createSchemaDefinition(db, { name: 'task', field_claims: ['project', 'context', 'stage', 'client'].map((name, i) => ({ field: name, sort_order: i })) });
  save('Projects/Acme.md', '---\ntypes:\n  - project\n---\nThe account.\n');
}

/** A healthy linking node, one with no context and no stage that links by path too, and one whose stage is no longer allowed. */
const PLAN = '---\ntypes:\n  - task\nproject: "[[Acme]]"\ncontext: office\nstage: open\n---\nSee [[Acme]].\n';
const CALL = '---\ntypes:\n  - task\nproject: "[[Acme]]"\n---\nCall about [[Projects/Acme|the account]].\n';
const DRAFT = '---\ntypes:\n  - task\nproject: "[[Acme]]"\ncontext: home\nstage: paused\n---\nNo link here.\n';
function linkedVault(policy: 1 | 2): void {
  vault(policy);
  save('Tasks/Plan.md', PLAN);
  save('Tasks/Call.md', CALL);
  save('Tasks/Draft.md', DRAFT);
  fullIndex(vaultPath, db);
  // The definition of stage moved on since: required now, with a default, and no longer "paused".
  db.prepare("UPDATE global_fields SET required = 1, default_value = ?, enum_values = ? WHERE name = 'stage'")
    .run(JSON.stringify('open'), JSON.stringify(['open', 'done']));
}

describe.each([1, 2] as const)('nodes that already had a problem, under reference policy %i', policy => {
  beforeEach(() => linkedVault(policy));

  it('a rename goes through, changes only their links, and reports them as the dry run did', async () => {
    const rename = { file_path: 'Projects/Acme.md', set_title: 'Acme Group' };
    const preview = await call('update-node', { ...rename, dry_run: true });
    expect(preview.ok, JSON.stringify(preview)).toBe(true);
    expect(read('Tasks/Call.md')).toBe(CALL);

    const done = await call('update-node', rename);
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(done.data!.references_updated).toBe(3);
    // Each link is the new one, and nothing else in the file changed: no default filled in, and
    // the value the field no longer allows is still there.
    expect(read('Tasks/Plan.md')).toBe(PLAN.replaceAll('[[Acme', '[[Acme Group'));
    expect(read('Tasks/Call.md')).toBe(CALL.replaceAll('Acme', 'Acme Group'));
    expect(read('Tasks/Draft.md')).toBe(DRAFT.replaceAll('[[Acme', '[[Acme Group'));
    expect(field('Tasks/Call.md', 'stage')).toBeUndefined();

    const [warning, ...more] = linkingWarnings(done);
    expect(more).toEqual([]);
    expect(linkingWarnings(preview)).toEqual([warning]);
    expect(warning.severity).toBe('warning');
    expect(warning.message).toContain('updates links in 2 nodes that already have problems');
    expect(warning.message).toContain('"Call" (Tasks/Call.md): Required field "context" is missing, Required field "stage" is missing');
    expect(warning.message).toContain('"Draft" (Tasks/Draft.md): ');
    expect(warning.message).not.toContain('Plan');
    const listed = warning.details!.linking_nodes as Array<{ node_id: string; title: string; file_path: string; issues: Array<{ code: string; field: string }> }>;
    expect(warning.details!.total).toBe(2);
    expect(listed.find(entry => entry.title === 'Call')).toMatchObject({ node_id: node('Tasks/Call.md').id, file_path: 'Tasks/Call.md',
      issues: [{ code: 'REQUIRED_MISSING', field: 'context' }, { code: 'REQUIRED_MISSING', field: 'stage' }] });
    expect(listed.find(entry => entry.title === 'Draft')!.issues).toMatchObject([{ code: 'ENUM_MISMATCH', field: 'stage' }]);
  });

  it('an undo puts every one of them back as it was', async () => {
    const done = await call('update-node', { file_path: 'Projects/Acme.md', set_title: 'Acme Group' });
    const undone = await call('undo-operations', { operation_ids: [done.data!.operation_id], dry_run: false });
    expect(undone.ok, JSON.stringify(undone)).toBe(true);
    expect(read('Tasks/Plan.md')).toBe(PLAN);
    expect(read('Tasks/Call.md')).toBe(CALL);
    expect(read('Tasks/Draft.md')).toBe(DRAFT);
    expect(existsSync(path('Projects/Acme.md'))).toBe(true);
  });

  it('a batch rename goes through too, with the warning on its operation', async () => {
    const operations = [
      { op: 'create', params: { title: 'Kickoff', types: ['project'] } },
      { op: 'update', params: { file_path: 'Projects/Acme.md', set_title: 'Acme Group' } },
    ];
    const preview = await call('batch-mutate', { operations, dry_run: true });
    expect(preview.data).not.toHaveProperty('failed_at');
    const done = await call('batch-mutate', { operations });
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(read('Tasks/Call.md')).toBe(CALL.replaceAll('Acme', 'Acme Group'));
    expect(linkingWarnings(done)).toMatchObject([{ op_index: 1, details: { total: 2 } }]);
    expect(linkingWarnings(preview)).toEqual(linkingWarnings(done));
  });

  it('a move rewrites links written as the path in them, by one node or by a query', async () => {
    const preview = await call('update-node', { file_path: 'Projects/Acme.md', set_directory: 'Accounts', dry_run: true });
    const moved = await call('update-node', { file_path: 'Projects/Acme.md', set_directory: 'Accounts' });
    expect(moved.ok, JSON.stringify(moved)).toBe(true);
    expect(read('Tasks/Call.md')).toBe(CALL.replace('Projects/', 'Accounts/'));
    expect(linkingWarnings(moved)).toMatchObject([{ message: expect.stringContaining('a node that already has a problem, and leaves the problem as it is: "Call" (Tasks/Call.md)') }]);
    expect(linkingWarnings(preview)).toEqual(linkingWarnings(moved));

    const query = { query: { types: ['project'] }, set_directory: 'Projects' };
    const wouldMove = await call('update-node', query);
    expect(wouldMove.data).toMatchObject({ would_update: 1, would_fail: 0 });
    const back = await call('update-node', { ...query, dry_run: false });
    expect(back.data, JSON.stringify(back)).toMatchObject({ updated: 1, errors: [] });
    expect(read('Tasks/Call.md')).toBe(CALL);
    expect(linkingWarnings(back)).toHaveLength(1);
    expect(linkingWarnings(wouldMove)).toEqual(linkingWarnings(back));
  });
});

describe('nodes that can\'t take the new name', () => {
  // The client is chosen from a list that has "Acme" and not "Acme Group". Under policy 1 a
  // field value that names the renamed node is renamed with it.
  const chosen = (body: string) => `---\ntypes:\n  - task\ncontext: office\nstage: open\nclient: Acme\n---\n${body}\n`;
  const RENAME = { file_path: 'Projects/Acme.md', set_title: 'Acme Group' };

  function refusingVault(refusing: string[]): Map<string, string> {
    vault(1);
    save('Tasks/Call.md', CALL);
    for (const title of refusing) save(`Tasks/${title}.md`, chosen('For [[Acme]].'));
    fullIndex(vaultPath, db);
    return new Map(['Projects/Acme.md', 'Tasks/Call.md', ...refusing.map(title => `Tasks/${title}.md`)].map(file => [file, read(file)]));
  }
  function untouched(files: Map<string, string>): void {
    for (const [file, content] of files) expect(read(file)).toBe(content);
    expect(existsSync(path('Projects/Acme Group.md'))).toBe(false);
    expect(node('Projects/Acme.md')).toMatchObject({ title: 'Acme', version: 1 });
  }

  it('the rename is refused and names all of them, and the dry run says the same first', async () => {
    const files = refusingVault(['Invoice', 'Renewal']);
    const preview = await call('update-node', { ...RENAME, dry_run: true });
    const refused = await call('update-node', RENAME);
    expect(refused.ok).toBe(false);
    expect(refused.error!.code).toBe('VALIDATION_FAILED');
    expect(refused.error!.message).toBe('"Acme" was not renamed or moved, because 2 nodes that link to it can\'t be updated: '
      + '"Invoice" (Tasks/Invoice.md): "Acme Group" is not a valid enum value (field "client"); '
      + '"Renewal" (Tasks/Renewal.md): "Acme Group" is not a valid enum value (field "client").');
    // Under the node they belong to, never as the renamed node's own: Call's old problems are not among them.
    expect(refused.error!.details).toEqual({ linking_nodes: ['Invoice', 'Renewal'].map(title => ({
      node_id: node(`Tasks/${title}.md`).id, title, file_path: `Tasks/${title}.md`,
      issues: [expect.objectContaining({ code: 'ENUM_MISMATCH', field: 'client' })],
    })) });
    expect(preview.error).toEqual(refused.error);
    untouched(files);
    expect(undoCount()).toBe(0);
  });

  it('a long list is named in full in the details and up to ten in the message', async () => {
    refusingVault(Array.from({ length: 12 }, (_, i) => `Order ${String(i + 1).padStart(2, '0')}`));
    const refused = await call('update-node', RENAME);
    expect(refused.error!.message).toContain('12 nodes that link to it');
    expect(refused.error!.message).toMatch(/"Order 10" \(Tasks\/Order 10\.md\).*; and 2 more\.$/);
    expect(refused.error!.message).not.toContain('Order 11');
    expect(refused.error!.details!.linking_nodes).toHaveLength(12);
  });

  it('a batch says which operation and which nodes, preview and write alike', async () => {
    const files = refusingVault(['Invoice']);
    const operations = [{ op: 'update', params: { ...RENAME } }];
    const preview = await call('batch-mutate', { operations, dry_run: true });
    const refused = await call('batch-mutate', { operations });
    expect(refused.error).toMatchObject({ code: 'BATCH_FAILED', message: expect.stringContaining('"Invoice" (Tasks/Invoice.md)'),
      details: { failed_at: 0, op: 'update', linking_nodes: [{ title: 'Invoice' }] } });
    expect(preview.data).toMatchObject({ failed_at: 0, message: refused.error!.message, details: { linking_nodes: refused.error!.details!.linking_nodes } });
    untouched(files);
  });

  it('a query that moves the node counts it as failing, and says why, in both', async () => {
    vault(1);
    // The list holds the node's path, so moving the node changes a value that only fits the old one.
    db.prepare("UPDATE global_fields SET enum_values = ? WHERE name = 'client'").run(JSON.stringify(['Projects/Acme.md']));
    const invoice = chosen('For [[Acme]].').replace('client: Acme', 'client: Projects/Acme.md');
    save('Tasks/Invoice.md', invoice);
    fullIndex(vaultPath, db);
    const query = { query: { types: ['project'] }, set_directory: 'Accounts' };
    const preview = await call('update-node', query);
    expect(preview.data).toMatchObject({ would_update: 0, would_fail: 1 });
    const refused = await call('update-node', { ...query, dry_run: false });
    const [error] = refused.data!.errors as Array<{ file_path: string; error: string }>;
    expect(error).toMatchObject({ file_path: 'Projects/Acme.md', error: expect.stringContaining('"Invoice" (Tasks/Invoice.md)') });
    expect(linkingWarnings(preview)).toMatchObject([{ severity: 'error', message: error.error, details: { node_id: node('Projects/Acme.md').id, linking_nodes: [{ title: 'Invoice' }] } }]);
    expect(read('Tasks/Invoice.md')).toBe(invoice);
    expect(existsSync(path('Accounts/Acme.md'))).toBe(false);
  });
});

describe('nodes whose files can\'t be written now', () => {
  const RENAME = { file_path: 'Projects/Acme.md', set_title: 'Acme Group' };

  it('names every node with an unread save, and still tells a client to wait', async () => {
    linkedVault(1);
    save('Tasks/Plan.md', `${PLAN}Typed since.\n`);
    save('Tasks/Call.md', `${CALL}Typed since.\n`);
    const preview = await call('update-node', { ...RENAME, dry_run: true });
    const refused = await call('update-node', RENAME);
    expect(refused.error).toMatchObject({ code: 'CONTENT_HASH_MISMATCH', details: { unread_file_change: true } });
    expect(refused.error!.message).toContain('"Acme" was not renamed or moved, and nothing was written. 2 nodes that link to it hold a change the Engine has not read yet: ');
    expect(refused.error!.message).toContain('"Plan" (Tasks/Plan.md)');
    expect(refused.error!.message).toContain('"Call" (Tasks/Call.md)');
    expect((refused.error!.details!.linking_nodes as Array<{ file: string }>).map(entry => entry.file)).toEqual(['unread', 'unread']);
    expect(preview.error).toEqual(refused.error);
    expect(read('Tasks/Plan.md')).toBe(`${PLAN}Typed since.\n`);
    expect(existsSync(path('Projects/Acme.md'))).toBe(true);
  });

  it('names a missing file apart from an unread one, and doesn\'t tell a client to wait', async () => {
    linkedVault(1);
    unlinkSync(path('Tasks/Draft.md'));
    save('Tasks/Plan.md', `${PLAN}Typed since.\n`);
    const preview = await call('update-node', { ...RENAME, dry_run: true });
    const refused = await call('update-node', RENAME);
    expect(refused.error!.message).toContain('A node that links to it has no file on disk: "Draft" (Tasks/Draft.md).');
    expect(refused.error!.message).toContain('A node that links to it holds a change the Engine has not read yet: "Plan" (Tasks/Plan.md).');
    expect(refused.error!.details).toMatchObject({ current_content_hash: null, file_path: 'Tasks/Draft.md', current_node: { id: node('Tasks/Draft.md').id } });
    expect(refused.error!.details).not.toHaveProperty('unread_file_change');
    expect(preview.error).toEqual(refused.error);
    expect(existsSync(path('Tasks/Draft.md'))).toBe(false);
  });
});
