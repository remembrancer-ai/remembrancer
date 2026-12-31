// Changing hundreds of nodes in one call (#1062). Each write used to read every node in the vault
// to resolve its own node's links, and its undo step kept what it had read until the run committed:
// taking a field off 476 nodes held the Engine for 20 seconds and then ended it, out of memory.
// Moving that many, and undoing a move or a new type, did the same work again in other places (#1065),
// and so did a change to a type or a field, a batch and finding dates (#1073).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { fullIndex } from '../../src/indexer/indexer.js';
import { registerBatchMutate } from '../../src/mcp/tools/batch-mutate.js';
import { registerRecoverDates } from '../../src/mcp/tools/recover-dates.js';
import { registerRenameGlobalField } from '../../src/mcp/tools/rename-global-field.js';
import { registerUndoOperations } from '../../src/mcp/tools/undo-operations.js';
import { registerUpdateGlobalField } from '../../src/mcp/tools/update-global-field.js';
import { registerUpdateNode } from '../../src/mcp/tools/update-node.js';
import { registerUpdateSchema } from '../../src/mcp/tools/update-schema.js';
import * as wikiLinks from '../../src/parser/wiki-links.js';
import { runNormalizerSweep } from '../../src/sync/normalizer.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';

const HELD = 200;
const OTHER_NODES = 5_000;
// Statements that read every node's identity, which the catalogs are built from (rename-scale.test.ts).
const CATALOG_SCANS = new Set(['SELECT id, file_path, title FROM nodes', 'SELECT rowid, id, file_path, title FROM nodes']);

let db: Database.Database;
let vaultPath: string;
let catalogScans = 0;

beforeEach(() => {
  db = createTestDb({
    verbose: sql => { if (typeof sql === 'string' && CATALOG_SCANS.has(sql.trim())) catalogScans++; },
  });
  vaultPath = mkdtempSync(join(tmpdir(), 'vault-engine-bulk-scale-'));
});

afterEach(() => {
  db.close();
  rmSync(vaultPath, { recursive: true, force: true });
});

function write(relPath: string, content: string) {
  mkdirSync(dirname(join(vaultPath, relPath)), { recursive: true });
  writeFileSync(join(vaultPath, relPath), content);
}
const read = (relPath: string) => readFileSync(join(vaultPath, relPath), 'utf8');
const path = (i: number) => `Notes/Entry ${String(i).padStart(3, '0')}.md`;

function setUp(policy: 1 | 2) {
  db.prepare("INSERT INTO meta (key, value) VALUES ('reference_resolution_policy_version', ?)").run(String(policy));
  createGlobalField(db, { name: 'project', field_type: 'reference', reference_target: 'project' });
  createGlobalField(db, { name: 'part_of', field_type: 'reference', reference_target: 'trip' });
  createSchemaDefinition(db, { name: 'project', field_claims: [] });
  createSchemaDefinition(db, { name: 'note', field_claims: [{ field: 'project' }, { field: 'part_of' }] });
  createSchemaDefinition(db, { name: 'trip', field_claims: [] });
}

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: Array<{ text: string }> }>;
async function callHandler(register: (server: McpServer) => void, args: Record<string, unknown>) {
  let handler!: Handler;
  const take = (...given: unknown[]) => { handler = given.at(-1) as Handler; };
  register({ tool: take, registerTool: take } as unknown as McpServer);
  catalogScans = 0;
  return JSON.parse((await handler(args, {})).content[0].text);
}
const callTool = (register: typeof registerUpdateNode | typeof registerUndoOperations | typeof registerBatchMutate | typeof registerRecoverDates, args: Record<string, unknown>) =>
  callHandler(server => { register(server, db, new WriteLockManager(), vaultPath); }, args);
/** The tools that change a type or a field. */
const callSchemaTool = (register: typeof registerUpdateSchema | typeof registerUpdateGlobalField | typeof registerRenameGlobalField, args: Record<string, unknown>) =>
  callHandler(server => { register(server, db, { writeLock: new WriteLockManager(), vaultPath }); }, args);
const updateNode = (args: Record<string, unknown>) => callTool(registerUpdateNode, args);
const undo = (operation_id: string) => callTool(registerUndoOperations, { operation_ids: [operation_id], dry_run: false });
const links = () => db.prepare('SELECT source_id, target, rel_type, resolved_target_id FROM relationships ORDER BY 1, 3, 2').all();

const boundTo = (source: string, relType: string) => db.prepare(`SELECT t.file_path FROM relationships r
  JOIN nodes s ON s.id = r.source_id LEFT JOIN nodes t ON t.id = r.resolved_target_id
  WHERE s.file_path = ? AND r.rel_type = ?`).pluck().get(source, relType);

describe.each([1, 2] as const)(`changing ${HELD} nodes in one call, reference policy %i`, policy => {
  /** Nodes with a leftover field, each linking to a project, to its neighbour and to nothing. */
  function vaultWithLeftovers() {
    setUp(policy);
    write('Projects/Garden.md', '---\ntypes:\n  - project\n---\nThe plan.\n');
    for (let i = 0; i < HELD; i++) {
      write(path(i), `---\ntypes:\n  - note\nproject: "[[Garden]]"\nsource: old app\n---\nAfter [[Entry ${String((i + 1) % HELD).padStart(3, '0')}]] and [[Budget Review]].\n`);
    }
    fullIndex(vaultPath, db);
    const insert = db.prepare('INSERT INTO nodes (id, file_path, title) VALUES (?, ?, ?)');
    db.transaction(() => { for (let i = 0; i < OTHER_NODES; i++) insert.run(`other-${i}`, `Archive/Other ${i}.md`, `Other ${i}`); })();
  }
  const query = { fields: { source: { exists: true } } };

  it('reads the vault a fixed number of times to preview and to take a field off them', async () => {
    vaultWithLeftovers();
    const change = { query, set_fields: { source: null } };
    const preview = await updateNode({ ...change, dry_run: true });
    expect(preview.data).toMatchObject({ matched: HELD, would_update: HELD, would_fail: 0 });
    expect(catalogScans).toBeLessThan(5);

    const done = await updateNode({ ...change, dry_run: false });
    expect(done.data).toMatchObject({ matched: HELD, updated: HELD, errors: [] });
    expect(catalogScans).toBeLessThan(5);
    expect(read(path(0))).toBe('---\ntypes:\n  - note\nproject: "[[Garden]]"\n---\nAfter [[Entry 001]] and [[Budget Review]].\n');
    expect(boundTo(path(0), 'project')).toBe('Projects/Garden.md');
    expect(boundTo(path(HELD - 1), 'wiki-link')).toBe(path(0));
  });

  it('does as much for a type they are given', async () => {
    vaultWithLeftovers();
    const done = await updateNode({ query, add_types: ['trip'], dry_run: false });
    expect(done.data).toMatchObject({ updated: HELD, errors: [] });
    expect(catalogScans).toBeLessThan(5);
  });

  it('does as much to move them, reading no text whose links stay as they are (#1065)', async () => {
    vaultWithLeftovers();
    const parsed = vi.spyOn(wikiLinks, 'rewriteBodyWikiLinksWith');
    try {
      const change = { query, set_directory: 'Garden/Log' };
      const preview = await updateNode({ ...change, dry_run: true });
      expect(preview.data).toMatchObject({ matched: HELD, would_update: HELD, would_fail: 0 });
      expect(catalogScans).toBeLessThan(5);

      const before = links();
      const done = await updateNode({ ...change, dry_run: false });
      expect(done.data).toMatchObject({ matched: HELD, updated: HELD, errors: [] });
      expect(catalogScans).toBeLessThan(5);
      expect(parsed).not.toHaveBeenCalled();
      expect(links()).toEqual(before);
      expect(boundTo('Garden/Log/Entry 000.md', 'wiki-link')).toBe('Garden/Log/Entry 001.md');
    } finally {
      parsed.mockRestore();
    }
  });

  it.each([['a move', { set_directory: 'Garden/Log' }], ['a new type', { add_types: ['trip'] }]])('does as much to undo %s (#1065)', async (_name, change) => {
    vaultWithLeftovers();
    const paths = Array.from({ length: HELD }, (_, i) => path(i));
    const before = [paths.map(read), links()];
    const done = await updateNode({ query, ...change, dry_run: false });
    const undone = await undo(done.data.operation_id);
    expect(undone.data).toMatchObject({ total_undone: HELD, total_conflicts: 0 });
    expect(catalogScans).toBeLessThan(5);
    expect([paths.map(read), links()]).toEqual(before);
  });

  const updateSchema = (args: Record<string, unknown>) => callSchemaTool(registerUpdateSchema, { name: 'note', ...args });

  it('does as much for a field their type gets or loses, reading no text again (#1073)', async () => {
    vaultWithLeftovers();
    createGlobalField(db, { name: 'source', field_type: 'string' });
    createGlobalField(db, { name: 'status', field_type: 'string', default_value: 'open', required: true });
    const textsRead = vi.spyOn(wikiLinks, 'extractBodyWikiLinks');
    try {
      const before = links();
      // One they hold already, and one that is written into every file.
      const claim = { add_field_claims: [{ field: 'source' }, { field: 'status' }] };
      const look = await updateSchema({ ...claim, dry_run: true });
      expect(look.data.propagation).toMatchObject({ nodes_affected: HELD });
      expect(catalogScans).toBeLessThan(5);
      const added = await updateSchema(claim);
      expect(added.data.propagation).toMatchObject({ nodes_affected: HELD });
      expect(catalogScans).toBeLessThan(5);
      expect(read(path(HELD - 1))).toContain('status: open\n');
      expect(links()).toEqual(before);

      const removed = await updateSchema({ remove_field_claims: ['project'], confirm_large_change: true });
      expect(removed.data.propagation).toMatchObject({ fields_orphaned: HELD });
      expect(catalogScans).toBeLessThan(5);
      expect(textsRead).not.toHaveBeenCalled();
    } finally {
      textsRead.mockRestore();
    }
  });

  it('does as much when every other one has a value that doesn’t fit (#1073)', async () => {
    vaultWithLeftovers();
    for (let i = 0; i < HELD; i += 2) db.prepare("UPDATE node_fields SET value_text = 'new app' WHERE field_name = 'source' AND node_id = (SELECT id FROM nodes WHERE file_path = ?)").run(path(i));
    createGlobalField(db, { name: 'source', field_type: 'enum', enum_values: ['old app'] });
    const look = await updateSchema({ add_field_claims: [{ field: 'source' }], dry_run: true });
    expect(look.error.details.groups).toEqual([expect.objectContaining({ reason: 'ENUM_INVALID', field: 'source', count: HELD / 2 })]);
    expect(catalogScans).toBeLessThan(5);
  });

  it('does as much to rename their field and to change its field type (#1073)', async () => {
    vaultWithLeftovers();
    const renamed = await callSchemaTool(registerRenameGlobalField, { old_name: 'project', new_name: 'effort' });
    expect(renamed.data).toMatchObject({ nodes_rerendered: HELD });
    expect(catalogScans).toBeLessThan(5);
    expect(boundTo(path(0), 'effort')).toBe('Projects/Garden.md');
    const changed = await callSchemaTool(registerUpdateGlobalField, { name: 'effort', field_type: 'list', list_item_type: 'string', confirm: true });
    expect(changed.data).toMatchObject({ nodes_rerendered: HELD });
    expect(catalogScans).toBeLessThan(5);
    expect(read(path(0))).toContain('effort:\n  - "[[Garden]]"\n');
  });

  it('does as much to change them in a batch (#1073)', async () => {
    vaultWithLeftovers();
    const operations = Array.from({ length: HELD }, (_, i) => ({ op: 'update', params: { file_path: path(i), set_fields: { source: 'new app' } } }));
    for (const dry_run of [true, false]) {
      const done = await callTool(registerBatchMutate, { operations, dry_run });
      expect(done).toMatchObject({ ok: true });
      expect(catalogScans).toBeLessThan(5);
    }
    expect(read(path(1))).toContain('source: new app\n');
    expect(boundTo(path(1), 'wiki-link')).toBe(path(2));
  });

  it('does as much to give them the date they name, and to write them as the Engine would (#1073)', async () => {
    vaultWithLeftovers();
    createGlobalField(db, { name: 'date', field_type: 'date' });
    createSchemaDefinition(db, { name: 'entry', field_claims: [{ field: 'date' }] });
    for (let i = 0; i < HELD; i++) write(path(i), `---\nproject: "[[Garden]]"\ntypes:\n  - entry\n---\nDate: 2026-03-0${1 + i % 9}\n\nAfter [[Garden]].\n`);
    fullIndex(vaultPath, db);
    const dated = await callTool(registerRecoverDates, { types: ['entry'], include_unsure: true, dry_run: false });
    expect(dated.data).toMatchObject({ written: HELD });
    expect(catalogScans).toBeLessThan(5);
    expect(read(path(0))).toContain('date: 2026-03-01\n');

    // A minute later: a file with the time the index knows is not read again.
    for (let i = 0; i < HELD; i++) {
      write(path(i), read(path(i)).replace('date: 2026', 'date:   2026'));
      utimesSync(join(vaultPath, path(i)), new Date(), new Date(Date.now() + 60_000));
    }
    fullIndex(vaultPath, db);
    catalogScans = 0;
    expect(runNormalizerSweep(vaultPath, db, new WriteLockManager())).toMatchObject({ rewritten: HELD, errored: 0 });
    expect(catalogScans).toBeLessThan(5);
  });

  it('finds what each operation of a batch left for the ones after it (#1073)', async () => {
    setUp(policy);
    for (const name of ['A', 'B', 'C', 'D']) write(`Notes/${name}.md`, '---\ntypes:\n  - note\n---\n');
    fullIndex(vaultPath, db);
    const link = (name: string, text: string) => ({ op: 'update', params: { file_path: `Notes/${name}.md`, append_body: text } });
    const done = await callTool(registerBatchMutate, { operations: [
      link('A', '[[B]] [[New one]]'),
      { op: 'create', params: { title: 'New one', types: ['trip'], directory: 'Notes', body: '[[New one]] [[C]]' } },
      { op: 'update', params: { file_path: 'Notes/B.md', set_title: 'Bee' } },
      { op: 'update', params: { file_path: 'Notes/C.md', add_types: ['trip'], set_fields: { aliases: ['Sea'] } } },
      { op: 'delete', params: { file_path: 'Notes/D.md' } },
      { op: 'update', params: { file_path: 'Notes/A.md', set_fields: { part_of: 'C' }, append_body: '[[Bee]] [[B]] [[D]] [[Sea]]' } },
    ] });
    expect(done).toMatchObject({ ok: true });
    // Each link of A: what it names, and the node it leads to.
    expect(db.prepare(`SELECT r.target, t.file_path FROM relationships r JOIN nodes s ON s.id = r.source_id LEFT JOIN nodes t ON t.id = r.resolved_target_id
      WHERE s.file_path = 'Notes/A.md' ORDER BY r.id`).raw().all()).toEqual([['C', 'Notes/C.md'], ['Bee', 'Notes/Bee.md'], ['New one', 'Notes/New one.md'], ['B', null], ['D', null], ['C', 'Notes/C.md']]);
    expect(read('Notes/A.md')).toContain('[[C|Sea]]');
    expect(boundTo('Notes/New one.md', 'wiki-link')).toBe('Notes/New one.md');
  });

  it('follows links written as the path of a node moved in the same call', async () => {
    setUp(policy);
    // Each names the other, so whichever is moved first meets the other's old and new path.
    for (const [name, other] of [['A', 'B'], ['B', 'A']]) write(`Notes/${name}.md`, `---\ntypes:\n  - note\nsource: old app\n---\n[[Notes/${other}]] [[Notes/${other}.md|it]] [[Notes/${other}#Beds]] [[${other.toLowerCase()}]]\n`);
    fullIndex(vaultPath, db);
    const done = await updateNode({ query, set_directory: 'Trips/North', dry_run: false });
    expect(done.data).toMatchObject({ updated: 2, errors: [] });
    for (const [name, other] of [['A', 'B'], ['B', 'A']]) {
      expect(read(`Trips/North/${name}.md`).split('---\n')[2]).toBe(`[[Trips/North/${other}]] [[Trips/North/${other}.md|it]] [[Trips/North/${other}#Beds]] [[${other}]]\n`);
    }
    expect(db.prepare('SELECT count(*) FROM relationships WHERE resolved_target_id IS NULL').pluck().get()).toBe(0);
  });

  it('resolves a link by the type its target was given earlier in the same call', async () => {
    setUp(policy);
    // The first is written before its target, the last after it.
    write('Notes/A.md', '---\ntypes:\n  - note\npart_of: "[[M]]"\n---\n');
    write('Notes/M.md', '---\ntypes:\n  - note\npart_of: "[[M]]"\n---\n');
    write('Notes/Z.md', '---\ntypes:\n  - note\npart_of: "[[M]]"\n---\n');
    fullIndex(vaultPath, db);
    const before = policy === 2 ? null : 'Notes/M.md';
    for (const name of ['A', 'M', 'Z']) expect(boundTo(`Notes/${name}.md`, 'part_of')).toBe(before);
    const done = await updateNode({ query: { types: ['note'] }, add_types: ['trip'], dry_run: false });
    expect(done.data).toMatchObject({ updated: 3, errors: [] });
    for (const name of ['A', 'M', 'Z']) expect(boundTo(`Notes/${name}.md`, 'part_of')).toBe('Notes/M.md');
    // Only A's write, before M had the type, found nothing to link to.
    expect(done.warnings.map((warning: { code: string; details: { source_id: string } }) => [warning.code, warning.details.source_id])).toEqual(
      policy === 2 ? [['REFERENCE_TARGET_TYPE_MISMATCH', db.prepare("SELECT id FROM nodes WHERE file_path = 'Notes/A.md'").pluck().get()]] : []);
  });
});
