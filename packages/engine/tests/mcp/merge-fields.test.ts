// One field merged into another (#1013): what goes where, what is listed first, and that one undo brings it all back.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { saveBoard, upgradeBoardsStore } from '../../src/boards/store.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { processFileChange } from '../../src/sync/watcher.js';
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
  upgradeBoardsStore(db);
  writeLock = new WriteLockManager();
  server = new McpServer({ name: 'test', version: '0' });
  registerAllTools(server, db, { writeLock, vaultPath, syncLogger: new SyncLogger(db) });
});

afterEach(() => { db.close(); cleanup(); });

/* eslint-disable @typescript-eslint/no-explicit-any */
async function reply(name: string, args: Record<string, unknown>): Promise<any> {
  const tool = (server as any)._registeredTools[name];
  const result = await (tool.callback ?? tool.handler)(tool.inputSchema.parse(args));
  return JSON.parse(result.content[0].text);
}
async function call(name: string, args: Record<string, unknown>): Promise<any> {
  const answer = await reply(name, args);
  expect(answer.ok, JSON.stringify(answer.error)).toBe(true);
  return answer.data;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** A node as someone types it in the editor. Lists stand one item to a line, as the Engine writes them. */
function typed(path: string, frontmatter: string): string {
  mkdirSync(join(vaultPath, path, '..'), { recursive: true });
  const block = frontmatter.replace(/^(.+): \[([^[\]]+)\]$/gm, (_, key: string, items: string) => [`${key}:`, ...items.split(', ').map(item => `  - ${item}`)].join('\n'));
  writeFileSync(join(vaultPath, path), `---\n${block}\n---\nText.\n`);
  processFileChange(join(vaultPath, path), path, db, writeLock, vaultPath);
  return db.prepare('SELECT id FROM nodes WHERE file_path = ?').pluck().get(path) as string;
}
const file = (path: string): string => readFileSync(join(vaultPath, path), 'utf8');
/** Frontmatter lines, without the title's or the types'. */
const lines = (path: string): string[] => file(path).split('---')[1]!.trim().split('\n').filter(line => !/^(title|types):/.test(line) && !/^ +- (meeting|call|page)$/.test(line));
const value = (id: string, field: string): unknown => {
  const row = db.prepare('SELECT coalesce(value_json, value_text, value_date, value_number) FROM node_fields WHERE node_id = ? AND field_name = ?').pluck().get(id, field) as string | undefined;
  return typeof row === 'string' && row.startsWith('[') ? JSON.parse(row) : row;
};
/** Everything a merge can change: the files (an undone line may stand elsewhere), the values, links, definitions and types. */
const everything = (): unknown => ({
  files: (db.prepare('SELECT file_path FROM nodes ORDER BY 1').pluck().all() as string[]).map(path => [path, file(path).split('\n').sort()]),
  fields: db.prepare('SELECT node_id, field_name, value_text, value_number, value_date, value_json, value_raw_text FROM node_fields ORDER BY 1, 2').all(),
  empty: db.prepare('SELECT * FROM node_explicit_null_fields ORDER BY 1, 2').all(),
  links: db.prepare('SELECT source_id, target, rel_type, context, resolved_target_id FROM relationships ORDER BY 1, 2, 3').all(),
  definitions: db.prepare('SELECT * FROM global_fields ORDER BY name').all(),
  claims: db.prepare('SELECT * FROM schema_field_claims ORDER BY 1, 2').all(),
  types: db.prepare('SELECT name, metadata FROM schemas ORDER BY 1').all(),
});
const undo = (id: string): Promise<unknown> => call('undo-operations', { operation_ids: [id], dry_run: false });
const merge = (old_name: string, new_name: string, more: Record<string, unknown> = {}): Promise<any> => // eslint-disable-line @typescript-eslint/no-explicit-any
  call('rename-global-field', { old_name, new_name, merge: true, dry_run: false, ...more });
const type = (name: string, ...fields: Array<string | Record<string, unknown>>): void => {
  createSchemaDefinition(db, { name, field_claims: fields.map(field => typeof field === 'string' ? { field } : field) as never });
};
const policy2 = (): void => { db.prepare("INSERT INTO meta (key, value) VALUES ('reference_resolution_policy_version', '2')").run(); };
const people = 'people involved';

describe.each([1, 2])('a leftover field into a list of links, on reference policy %i', (policy) => {
  beforeEach(() => {
    if (policy === 2) policy2();
    createGlobalField(db, { name: people, field_type: 'list', list_item_type: 'reference' });
    type('meeting', people);
    type('page');
    typed('People/Dana Whitfield.md', 'types: [page]');
  });

  it('moves names, which become links, and joins two lists without repeats', async () => {
    const only = typed('Kickoff.md', 'types: [meeting]\nattendees:\n  - Dana Whitfield\n  - Lee Ortiz');
    const both = typed('Review.md', `types: [meeting]\n${people}:\n  - "[[People/Dana Whitfield]]"\n  - "[[Sam Poe]]"\nattendees:\n  - Dana Whitfield\n  - Lee Ortiz\n  - Lee Ortiz`);
    const same = typed('Retro.md', `types: [meeting]\n${people}:\n  - "[[Lee Ortiz]]"\nattendees: "[[Lee Ortiz]]"`);
    // Its type doesn't have the field: only the brackets in its file make a link of it.
    const leftover = typed('Notes.md', 'types: [page]\nattendees:\n  - Dana Whitfield\n  - "[[Lee Ortiz|Lee]]"');
    const blank = typed('Empty.md', 'types: [meeting]\nattendees:');
    const before = everything();

    const preview = await call('rename-global-field', { old_name: 'attendees', new_name: people, merge: true });
    expect(preview).toMatchObject({ dry_run: true, affected_nodes: 5, moved: 2, joined: 1, already_there: 1, empty: 1, differing: { count: 0 }, uncoercible: { count: 0 }, types: [] });
    expect(preview.preview[0]).toMatchObject({ title: 'Review', from: ['Dana Whitfield', 'Lee Ortiz', 'Lee Ortiz'] });
    expect(preview.operation_id).toBeUndefined();
    expect(everything()).toEqual(before);
    expect(db.prepare("SELECT count(*) FROM undo_operations WHERE source_tool = 'rename-global-field'").pluck().get()).toBe(0);

    const done = await merge('attendees', people);
    expect(done).toMatchObject({ dry_run: false, affected_nodes: 5, moved: 2, joined: 1 });
    expect(lines('Kickoff.md')).toEqual([`${people}:`, '  - "[[Dana Whitfield]]"', '  - "[[Lee Ortiz]]"']);
    expect(lines('Review.md')).toHaveLength(4);
    expect(lines('Review.md').join()).toMatch(/Dana Whitfield.*Sam Poe.*Lee Ortiz/);
    expect(lines('Retro.md')).toEqual([`${people}:`, '  - "[[Lee Ortiz]]"']);
    expect(lines('Notes.md')).toEqual([`${people}:`, '  - "[[Dana Whitfield]]"', '  - "[[Lee Ortiz|Lee]]"']);
    expect(lines('Empty.md').join().trim()).toMatch(new RegExp(`^${people}:( null)?$`));
    expect(value(only, people)).toEqual(['Dana Whitfield', 'Lee Ortiz']);
    expect(value(both, people)).toHaveLength(3);
    for (const id of [only, both, same, leftover, blank]) expect(value(id, 'attendees')).toBeUndefined();
    const linked = db.prepare("SELECT count(*) FROM relationships r JOIN nodes n ON n.id = r.resolved_target_id WHERE n.title = 'Dana Whitfield' AND r.rel_type = ?");
    expect(linked.pluck().get(people)).toBe(3);

    // The files say the same as the database: reading them again changes nothing.
    const after = everything();
    for (const path of ['Kickoff.md', 'Review.md', 'Retro.md', 'Notes.md', 'Empty.md']) {
      appendFileSync(join(vaultPath, path), '\n');
      processFileChange(join(vaultPath, path), path, db, writeLock, vaultPath);
    }
    expect((everything() as { links: unknown }).links).toEqual((after as { links: unknown }).links);
    for (const path of ['Kickoff.md', 'Review.md', 'Retro.md', 'Notes.md', 'Empty.md']) {
      writeFileSync(join(vaultPath, path), file(path).slice(0, -1));
      processFileChange(join(vaultPath, path), path, db, writeLock, vaultPath);
    }

    await undo(done.operation_id);
    expect(everything()).toEqual(before);
  });

  it('gives the types that had the old field the kept one, and an undo takes it back', async () => {
    createGlobalField(db, { name: 'attendees', field_type: 'list', list_item_type: 'reference', overrides_allowed: { required: true } });
    createSchemaDefinition(db, { name: 'call', field_claims: [{ field: 'attendees', sort_order: 7, required: true, label: 'Who was there' }] });
    createSchemaDefinition(db, { name: 'visit', field_claims: [{ field: people }, { field: 'attendees', required: false }] });
    typed('Call.md', 'types: [call]\nattendees:\n  - "[[Dana Whitfield]]"');
    typed('Visit.md', `types: [visit]\n${people}:\n  - "[[Lee Ortiz]]"\nattendees:\n  - "[[Dana Whitfield]]"`);
    typed('Loose.md', 'types: [page]\nattendees:\n  - "[[Dana Whitfield]]"');
    const before = everything();

    const done = await merge('attendees', people);
    expect(done.types).toEqual([
      { type: 'call', had_both: false, dropped_settings: ['label', 'required'] },
      { type: 'visit', had_both: true, dropped_settings: ['required'] },
    ]);
    expect(db.prepare("SELECT 1 FROM global_fields WHERE name = 'attendees'").get()).toBeUndefined();
    expect(db.prepare("SELECT schema_name, field, sort_order FROM schema_field_claims WHERE schema_name IN ('call', 'visit') ORDER BY 1").all())
      .toEqual([{ schema_name: 'call', field: people, sort_order: 7 }, expect.objectContaining({ schema_name: 'visit', field: people })]);
    expect(lines('Visit.md').join()).toMatch(/Lee Ortiz.*Dana Whitfield/);
    expect(file('.schemas/call.yaml')).toContain(people);
    expect(file('.schemas/_fields.yaml')).not.toContain('attendees');

    await undo(done.operation_id);
    expect(everything()).toEqual(before);
    expect(file('.schemas/call.yaml')).toContain('attendees');
    expect(file('.schemas/_fields.yaml')).toContain('attendees');
  });
});

it('keeps the kept field’s value where the two differ, and lists each such node first', async () => {
  createGlobalField(db, { name: 'due', field_type: 'date' });
  type('meeting', 'due');
  const id = typed('Fix the roof.md', 'types: [meeting]\ndue: 2026-03-01\ndeadline: 2026-04-01');
  typed('Paint.md', 'types: [meeting]\ndue: 2026-03-01\ndeadline: March 1, 2026');
  typed('Sweep.md', 'types: [meeting]\ndeadline: "[[2026-05-01]]"');
  const before = everything();
  const preview = await call('rename-global-field', { old_name: 'deadline', new_name: 'due', merge: true });
  expect(preview).toMatchObject({ moved: 1, already_there: 1, differing: { count: 1, nodes: [{ node_id: id, title: 'Fix the roof', from: '2026-04-01', to: '2026-03-01' }] } });

  const { operation_id } = await merge('deadline', 'due');
  expect(lines('Fix the roof.md')).toEqual(['due: 2026-03-01']);
  expect(lines('Paint.md')).toEqual(['due: 2026-03-01']);
  expect(lines('Sweep.md')).toEqual(['due: 2026-05-01']);
  const [logged] = db.prepare("SELECT details FROM edits_log WHERE event_type = 'value-removed' AND node_id = ?").pluck().all(id) as string[];
  expect(JSON.parse(logged!)).toMatchObject({ field: 'deadline', removed_value: '2026-04-01' });
  await undo(operation_id);
  expect(everything()).toEqual(before);
});

it('takes text that only the file holds, such as TBD in a date field, for the field’s value', async () => {
  createGlobalField(db, { name: 'due', field_type: 'date' });
  createGlobalField(db, { name: 'deadline', field_type: 'date' });
  createGlobalField(db, { name: 'remark', field_type: 'string' });
  type('errand', 'due', 'deadline');
  const kept = typed('A.md', 'types: [errand]\ndeadline: 2026-04-01');
  writeFileSync(join(vaultPath, 'A.md'), '---\ntypes:\n  - errand\ndue: TBD\ndeadline: 2026-04-01\n---\nText.\n');
  processFileChange(join(vaultPath, 'A.md'), 'A.md', db, writeLock, vaultPath);
  typed('B.md', 'types: [errand]\ndeadline: 2026-04-01');
  writeFileSync(join(vaultPath, 'B.md'), '---\ntypes:\n  - errand\ndeadline: after Easter, perhaps\n---\nText.\n');
  processFileChange(join(vaultPath, 'B.md'), 'B.md', db, writeLock, vaultPath);
  expect(value(kept, 'due')).toBeUndefined();
  const before = everything();

  const { operation_id, ...done } = await merge('deadline', 'due', { discard_uncoercible: true });
  expect(done).toMatchObject({ moved: 0, differing: { count: 1, nodes: [{ title: 'A', from: '2026-04-01', to: 'TBD' }] }, uncoercible: { count: 1, nodes: [{ title: 'B', from: 'after Easter, perhaps' }] } });
  expect(lines('A.md').filter(line => !line.includes('errand'))).toEqual(['due: TBD']);
  await undo(operation_id);
  expect(everything()).toEqual(before);

  await merge('deadline', 'remark');
  expect(file('B.md')).toContain('remark: after Easter, perhaps');
});

it('finds text its field refused on a node that never had a value there', async () => {
  createGlobalField(db, { name: 'deadline', field_type: 'date' });
  createGlobalField(db, { name: 'remark', field_type: 'string' });
  createGlobalField(db, { name: 'estimate', field_type: 'number' });
  type('errand', 'deadline');
  const id = typed('A.md', 'types: [errand]\ndeadline: TBD');
  // The name alone, in the text or in another field, is no value.
  writeFileSync(join(vaultPath, 'B.md'), '---\ntypes:\n  - errand\nnote: no deadline\n---\ndeadline: TBD\n');
  processFileChange(join(vaultPath, 'B.md'), 'B.md', db, writeLock, vaultPath);
  expect(value(id, 'deadline')).toBeUndefined();
  const before = everything();

  expect(await reply('rename-global-field', { old_name: 'deadline', new_name: 'estimate', merge: true, dry_run: false }))
    .toMatchObject({ ok: false, error: { code: 'CONFIRMATION_REQUIRED', details: { affected_nodes: 1, uncoercible: { nodes: [{ title: 'A', from: 'TBD' }] } } } });
  const { operation_id, ...done } = await merge('deadline', 'remark');
  expect(done).toMatchObject({ affected_nodes: 1, moved: 1, preview: [{ title: 'A', from: 'TBD', to: 'TBD' }] });
  expect(value(id, 'remark')).toBe('TBD');
  expect(file('A.md')).toContain('remark: TBD');
  expect(file('A.md')).not.toContain('deadline');
  await undo(operation_id);
  expect(everything()).toEqual(before);
});

it('gives the kept field’s name to the figures of a type that use the old one', async () => {
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  createGlobalField(db, { name: 'customer', field_type: 'reference' });
  type('errand', 'customer');
  type('page');
  const views = { version: 1, relations: [{ name: 'errands', direction: 'incoming', field: 'customer', filter: { types: ['errand'] } }], rollups: [{ name: 'count', relation: 'errands', metric: { op: 'count' } }] };
  db.prepare("UPDATE schemas SET metadata = ? WHERE name = 'page'").run(JSON.stringify({ relationship_views_v1: views }));
  const id = typed('Acme.md', 'types: [page]');
  typed('Fix the roof.md', 'types: [errand]\ncustomer: "[[Acme]]"');
  const figure = async (): Promise<unknown> => (await call('read-rollups', { schema: 'page', rollups: ['count'], filter: { node_ids: [id] } })).rows[0].rollups;
  const before = everything();
  expect(await figure()).toEqual({ count: 1 });
  const { operation_id } = await merge('customer', 'client');
  expect(await figure()).toEqual({ count: 1 });
  await undo(operation_id);
  expect(everything()).toEqual(before);
  expect(await figure()).toEqual({ count: 1 });
});

it('names the figures that can’t be worked out with the kept field, and those that filter on both', async () => {
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  createGlobalField(db, { name: 'estimate', field_type: 'number' });
  createGlobalField(db, { name: 'cost', field_type: 'number' });
  createGlobalField(db, { name: 'remark', field_type: 'string' });
  type('errand', 'client', 'estimate');
  type('page');
  const filtered = { estimate: { gt: 1 }, cost: { gt: 1 } };
  const views = (fields?: object): object => ({ version: 1, relations: [{ name: 'errands', direction: 'incoming', field: 'client', filter: { types: ['errand'] } }], rollups: [
    { name: 'least', label: 'Least work', relation: 'errands', metric: { op: 'min', field: 'estimate' } },
    { name: 'count', relation: 'errands', ...(fields ? { filter: { fields } } : {}), metric: { op: 'count' } },
  ] });
  const save = (fields?: object): unknown => db.prepare("UPDATE schemas SET metadata = ? WHERE name = 'page'").run(JSON.stringify({ relationship_views_v1: views(fields) }));
  save();
  const id = typed('Acme.md', 'types: [page]');
  typed('Fix the roof.md', 'types: [errand]\nclient: "[[Acme]]"\nestimate: 3');
  const least = (): Promise<unknown> => reply('read-rollups', { schema: 'page', rollups: ['least'], filter: { node_ids: [id] } });
  const before = everything();

  expect((await call('rename-global-field', { old_name: 'estimate', new_name: 'cost', merge: true })).stops_working).toEqual([]);
  const preview = await call('rename-global-field', { old_name: 'estimate', new_name: 'remark', merge: true });
  expect(preview.stops_working).toEqual([{ type: 'page', saved: 'rollup', name: 'least', label: 'Least work', reason: 'Extrema require a number or date field.' }]);
  // Every figure of a relation goes with it.
  const relation = await call('rename-global-field', { old_name: 'client', new_name: 'remark', merge: true });
  expect(relation.stops_working.map((entry: { saved: string; name: string }) => [entry.saved, entry.name])).toEqual([['rollup', 'least'], ['rollup', 'count'], ['relation', 'errands']]);
  expect(everything()).toEqual(before);

  const { operation_id, ...done } = await merge('estimate', 'remark');
  expect(done.stops_working).toEqual(preview.stops_working);
  expect(await least()).toMatchObject({ ok: false });
  // A figure that is broken already doesn't stop working.
  expect((await call('rename-global-field', { old_name: 'remark', new_name: 'client', merge: true })).stops_working).toEqual([]);
  await undo(operation_id);
  expect(everything()).toEqual(before);
  expect(await least()).toMatchObject({ ok: true, data: { rows: [{ rollups: { least: 3 } }] } });

  save(filtered);
  expect(await reply('rename-global-field', { old_name: 'estimate', new_name: 'cost', merge: true })).toMatchObject({ ok: false, error: {
    code: 'CONFLICT', message: "The figure 'count' of the type 'page' filters on both 'estimate' and 'cost'. Change or remove that figure first.",
  } });
});

it('takes two links for the same only when they lead to one node in the kept field', async () => {
  policy2();
  type('page');
  type('person');
  createGlobalField(db, { name: people, field_type: 'list', list_item_type: 'reference', reference_target: 'person' });
  typed('Acme.md', 'types: [page]');
  typed('People/Acme.md', 'types: [person]');
  typed('Lee Ortiz.md', 'types: [person]');
  // Among people "Acme" is the person, and the path names the page.
  const other = typed('Other.md', `${people}:\n  - "[[Acme]]"\nattendees:\n  - "[[Acme.md]]"`);
  typed('Same.md', `${people}:\n  - "[[Acme]]"\nattendees:\n  - "[[People/Acme]]"`);
  const heading = typed('Heading.md', `${people}:\n  - "[[Lee Ortiz]]"\nattendees:\n  - "[[Lee Ortiz#Work]]"`);
  expect(await merge('attendees', people)).toMatchObject({ joined: 2, already_there: 1 });
  expect(value(other, people)).toEqual(['Acme', 'Acme.md']);
  expect(lines('Same.md')).toEqual([`${people}:`, '  - "[[Acme]]"']);
  expect(value(heading, people)).toEqual(['Lee Ortiz', 'Lee Ortiz#Work']);
});

it.each([1, 2])('keeps the brackets of a link field that goes into a text field, on reference policy %i', async (policy) => {
  if (policy === 2) policy2();
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  createGlobalField(db, { name: 'clients', field_type: 'list', list_item_type: 'reference' });
  createGlobalField(db, { name: 'about', field_type: 'string' });
  createGlobalField(db, { name: 'topics', field_type: 'list', list_item_type: 'string' });
  type('errand', 'client', 'clients');
  type('page');
  typed('Acme.md', 'types: [page]');
  const id = typed('Fix the roof.md', 'types: [errand]\nclient: "[[Acme]]"\nclients:\n  - "[[Acme]]"\n  - "[[Northwind]]"');
  const links = (): unknown => db.prepare("SELECT target, resolved_target_id IS NOT NULL AS found FROM relationships WHERE source_id = ? AND rel_type IN ('about', 'topics') ORDER BY rel_type, target").all(id);
  const before = everything();
  const one = await merge('client', 'about');
  const several = await merge('clients', 'topics');
  expect(file('Fix the roof.md')).toContain('about: "[[Acme]]"');
  expect(file('Fix the roof.md')).toContain('topics:\n  - "[[Acme]]"\n  - "[[Northwind]]"');
  // On policy 1 no tool write records the links in a type's text field.
  expect(links()).toEqual(policy === 1 ? [] : [{ target: 'Acme', found: 1 }, { target: 'Acme', found: 1 }, { target: 'Northwind', found: 0 }]);
  await undo(several.operation_id);
  await undo(one.operation_id);
  expect(everything()).toEqual(before);
});

it('reads a date written as $ctime as the day the node was made', async () => {
  createGlobalField(db, { name: 'made', field_type: 'date' });
  const id = typed('Old.md', 'made on: $ctime');
  db.prepare('UPDATE nodes SET created_at = ? WHERE id = ?').run(new Date(2024, 4, 6, 12).getTime(), id);
  const { preview } = await call('rename-global-field', { old_name: 'made on', new_name: 'made', merge: true });
  expect(preview[0].to).toMatch(/^2024-05-06/);
  await merge('made on', 'made');
  expect(value(id, 'made')).toBe(preview[0].to);
});

it('keeps the link where both fields hold the same name and only the old one links it', async () => {
  createGlobalField(db, { name: 'about', field_type: 'string' });
  createGlobalField(db, { name: 'topics', field_type: 'list', list_item_type: 'string' });
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  type('page');
  typed('One.md', 'types: [page]\nabout: Acme\nold: "[[Acme]]"');
  typed('Linked.md', 'types: [page]\nabout: "[[Acme]]"\nold: Acme');
  typed('Several.md', 'types: [page]\ntopics:\n  - Acme\n  - Paint\nolds:\n  - "[[Acme]]"\n  - Paint');
  // On policy 1 a link field no type has is written as it was typed.
  typed('Client.md', 'types: [page]\nclient: Acme\ncustomer: "[[Acme]]"');
  const before = everything();
  const done = [await merge('old', 'about'), await merge('olds', 'topics'), await merge('customer', 'client')];
  expect(done.map(({ moved, joined, already_there, differing }) => [moved, joined, already_there, differing.count])).toEqual([[1, 0, 1, 0], [0, 1, 0, 0], [1, 0, 0, 0]]);
  expect(lines('One.md')).toEqual(['about: "[[Acme]]"']);
  expect(lines('Linked.md')).toEqual(['about: "[[Acme]]"']);
  expect(lines('Several.md')).toEqual(['topics:', '  - "[[Acme]]"', '  - Paint']);
  expect(lines('Client.md')).toEqual(['client: "[[Acme]]"']);
  for (const { operation_id } of done.reverse()) await undo(operation_id);
  expect(everything()).toEqual(before);
});

it('also writes the nodes that had only the kept field, when their type gains it', async () => {
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  createGlobalField(db, { name: 'customer', field_type: 'reference' });
  createGlobalField(db, { name: 'about', field_type: 'string' });
  createGlobalField(db, { name: 'topic', field_type: 'string' });
  type('errand', 'customer', 'topic');
  type('page');
  typed('Acme.md', 'types: [page]');
  const only = typed('Only.md', 'types: [errand]\nclient: Acme\nabout: "[[Acme]]"');
  typed('Misfit.md', 'types: [errand]\nclient: "With [[Acme]]"');
  typed('Page.md', 'types: [page]\nclient: Acme');
  const linked = (): unknown => db.prepare("SELECT resolved_target_id IS NOT NULL FROM relationships WHERE source_id = ? AND rel_type = 'client'").pluck().get(only);
  const before = everything();
  expect(linked()).toBeUndefined();

  const preview = await call('rename-global-field', { old_name: 'customer', new_name: 'client', merge: true });
  expect(preview).toMatchObject({ affected_nodes: 0, also_written: 1 });
  expect(everything()).toEqual(before);
  const clients = await merge('customer', 'client');
  expect(lines('Only.md').filter(line => !line.includes('errand'))).toEqual(['client: "[[Acme]]"', 'about: "[[Acme]]"']);
  expect(linked()).toBe(1);
  expect(file('Misfit.md')).toContain('client: "With [[Acme]]"');
  expect(lines('Page.md')).toEqual(['client: Acme']);
  // A text keeps the link typed into it.
  const texts = await merge('topic', 'about');
  expect(file('Only.md')).toContain('about: "[[Acme]]"');
  await undo(texts.operation_id);
  await undo(clients.operation_id);
  expect(everything()).toEqual(before);
});

it('keeps the links of a value that doesn’t fit the field its type gains, and those typed into a type’s text', async () => {
  createGlobalField(db, { name: 'client', field_type: 'reference' });
  createGlobalField(db, { name: 'customer', field_type: 'reference' });
  createGlobalField(db, { name: 'about', field_type: 'string' });
  type('errand', 'customer');
  type('call', 'about');
  // Two links in a field for one, which no type had.
  typed('Two.md', 'types: [errand]\nclient:\n  - "[[Acme]]"\n  - "[[Northwind]]"\ncustomer: "[[Acme]]"');
  typed('Other.md', 'types: [errand]\nclient:\n  - "[[Acme]]"\n  - "[[Northwind]]"\ncustomer: "[[Dana Whitfield]]"');
  typed('Call.md', 'types: [call]\nabout: "[[Acme]]"');
  const before = everything();
  const clients = await merge('customer', 'client');
  expect(clients).toMatchObject({ already_there: 1, differing: { count: 1, nodes: [{ title: 'Other', from: 'Dana Whitfield' }] } });
  for (const path of ['Two.md', 'Other.md']) expect(file(path)).toContain('client:\n  - "[[Acme]]"\n  - "[[Northwind]]"');
  await undo(clients.operation_id);
  expect(everything()).toEqual(before);
  await merge('about', 'client');
  expect(lines('Call.md')).toEqual(['client: "[[Acme]]"']);
});

it('compares and stores the kept field’s own values as its type takes them', async () => {
  createGlobalField(db, { name: 'scores', field_type: 'list', list_item_type: 'number' });
  createGlobalField(db, { name: 'marks', field_type: 'list', list_item_type: 'number' });
  type('errand', 'marks');
  // No type had "scores", so its values stand as they were typed.
  const same = typed('Same.md', 'types: [errand]\nscores:\n  - "7"\nmarks:\n  - 7');
  const more = typed('More.md', 'types: [errand]\nscores:\n  - "7"\nmarks:\n  - 7\n  - 8');
  const odd = typed('Odd.md', 'types: [errand]\nscores:\n  - many\nmarks:\n  - 8');
  const before = everything();
  const { operation_id, ...done } = await merge('marks', 'scores');
  // Nothing can be joined with a value the field doesn't allow, so that one stays and the other is listed.
  expect(done).toMatchObject({ already_there: 1, joined: 1, preview: [{ title: 'More', to: [7, 8] }], differing: { count: 1, nodes: [{ title: 'Odd', from: [8], to: ['many'] }] } });
  expect([same, more, odd].map(id => value(id, 'scores'))).toEqual([[7], [7, 8], ['many']]);
  await undo(operation_id);
  expect(everything()).toEqual(before);
});

it('stores a number as the text the preview shows, also beside a link', async () => {
  createGlobalField(db, { name: 'labels', field_type: 'list', list_item_type: 'string' });
  const id = typed('Tags.md', 'marks:\n  - 7\n  - "[[Acme]]"');
  expect(await merge('marks', 'labels')).toMatchObject({ moved: 1, preview: [{ to: ['7', 'Acme'] }] });
  expect(value(id, 'labels')).toEqual(['7', 'Acme']);
  expect(lines('Tags.md')).toEqual(['labels:', '  - "7"', '  - "[[Acme]]"']);
});

it('refuses to remove a value the kept field can’t hold until the caller agrees', async () => {
  createGlobalField(db, { name: 'stage', field_type: 'enum', enum_values: ['open', 'closed'], overrides_allowed: { enum_values: true } });
  createSchemaDefinition(db, { name: 'meeting', field_claims: [{ field: 'stage', enum_values_override: ['planned', 'held'] }] });
  type('page');
  typed('A.md', 'types: [meeting]\nstate: Planned');
  typed('B.md', 'types: [meeting]\nstate: open');
  typed('C.md', 'types: [page]\nstate: open');
  typed('D.md', 'types: [page]\nstate:\n  - open\n  - closed');
  typed('E.md', 'types: [page]\nstate:\n  - closed');
  const before = everything();
  const refused = await reply('rename-global-field', { old_name: 'state', new_name: 'stage', merge: true, dry_run: false });
  expect(refused).toMatchObject({ ok: false, error: { code: 'CONFIRMATION_REQUIRED', details: { moved: 3, uncoercible: { count: 2, nodes: [{ title: 'B', from: 'open', to: null }, { title: 'D', reason: "It has 2 values, and 'stage' takes one" }] } } } });
  expect(everything()).toEqual(before);

  const { operation_id } = await merge('state', 'stage', { discard_uncoercible: true });
  expect(['A', 'B', 'C', 'D', 'E'].map(name => lines(`${name}.md`).join())).toEqual(['stage: planned', '', 'stage: open', '', 'stage: closed']);
  await undo(operation_id);
  expect(everything()).toEqual(before);
});

it('keeps a link typed into a text, and finds no link in a text with other words beside one', async () => {
  createGlobalField(db, { name: 'summary', field_type: 'string' });
  createGlobalField(db, { name: people, field_type: 'list', list_item_type: 'reference' });
  type('meeting', 'summary');
  type('page');
  typed('A.md', 'types: [meeting]\nabout: "With [[Dana Whitfield]]"');
  typed('B.md', 'types: [page]\nabout: "[[Dana Whitfield]], [[Lee Ortiz]]"');
  const first = await call('rename-global-field', { old_name: 'about', new_name: people, merge: true });
  expect(first).toMatchObject({ moved: 1, preview: [{ title: 'B', to: ['Dana Whitfield', 'Lee Ortiz'] }], uncoercible: { count: 1, nodes: [{ title: 'A' }] } });
  await merge('about', 'summary');
  expect(lines('A.md')).toEqual(['summary: With [[Dana Whitfield]]']);
  expect(lines('B.md')).toEqual(['summary: "[[Dana Whitfield]], [[Lee Ortiz]]"']);
});

it('merges a node with problems of its own, which stay as they are', async () => {
  createGlobalField(db, { name: 'stage', field_type: 'enum', enum_values: ['open', 'closed'] });
  createGlobalField(db, { name: 'owner', field_type: 'string', required: true });
  createGlobalField(db, { name: 'tags', field_type: 'list', list_item_type: 'string' });
  type('page');
  const id = typed('A.md', 'types: [page]\nstage: someday\ntags: [roof]\nlabels: [spring]');
  type('meeting', 'stage', 'owner', 'tags');
  db.prepare("UPDATE node_types SET schema_type = 'meeting' WHERE node_id = ?").run(id);
  await merge('labels', 'tags');
  expect(value(id, 'tags')).toEqual(['roof', 'spring']);
  expect(value(id, 'stage')).toBe('someday');
  expect(value(id, 'owner')).toBeUndefined();
});

it('changes nothing while one of the files holds a save the Engine has not read', async () => {
  createGlobalField(db, { name: 'tags', field_type: 'list', list_item_type: 'string' });
  createGlobalField(db, { name: 'labels', field_type: 'list', list_item_type: 'string' });
  type('meeting', 'labels');
  typed('A.md', 'types: [meeting]\nlabels: [spring]');
  typed('B.md', 'types: [meeting]\nlabels: [roof]');
  const [a, before] = [file('A.md'), everything()];
  appendFileSync(join(vaultPath, 'B.md'), 'Just typed.\n');
  const refused = await reply('rename-global-field', { old_name: 'labels', new_name: 'tags', merge: true, dry_run: false });
  expect(refused).toMatchObject({ ok: false, error: { code: 'CONTENT_HASH_MISMATCH', details: { unread_file_change: true } } });
  expect(file('A.md')).toBe(a);
  expect(file('B.md')).toContain('Just typed.');
  expect((everything() as { fields: unknown }).fields).toEqual((before as { fields: unknown }).fields);
});

it('leaves settings nodes and the Engine’s own nodes alone', async () => {
  createGlobalField(db, { name: 'tags', field_type: 'list', list_item_type: 'string' });
  type('page');
  typed('A.md', 'types: [page]\nlabels: [spring]');
  const own = typed('Journal.md', 'types: [page]\nlabels: [spring]\nvault_engine_projection: journal');
  expect(await merge('labels', 'tags')).toMatchObject({ affected_nodes: 1, left_alone: 1 });
  expect(value(own, 'labels')).toEqual(['spring']);
});

it('says what still uses the old name', async () => {
  createGlobalField(db, { name: people, field_type: 'list', list_item_type: 'reference' });
  createGlobalField(db, { name: 'company', field_type: 'reference' });
  type('page');
  typed('A.md', 'types: [page]\nattendees: [Dana Whitfield]');
  const view = (query: object, more: object = {}): never => [{ card_id: 'c', layout: { order: 0 }, spec: { kind: 'table', title: 'attendees', query, display_fields: [], ...more } }] as never;
  saveBoard(db, { name: 'Columns', cards: view({}, { display_fields: ['attendees'] }) }, 1);
  saveBoard(db, { name: 'Filters', cards: view({ where: { any: [{ types: ['page'] }, { all: [{ fields: { attendees: { exists: true } } }] }] } }) }, 1);
  saveBoard(db, { name: 'Sorted', cards: view({}, { column_sort: { field: 'attendees', order: 'asc' } }) }, 1);
  saveBoard(db, { name: 'Title only', cards: view({ query: 'attendees' }) }, 1);
  const preview = await call('rename-global-field', { old_name: 'attendees', new_name: people, merge: true });
  expect(preview.old_name_used_by.boards.map((board: { name: string }) => board.name)).toEqual(['Columns', 'Filters', 'Sorted']);
  expect(preview.old_name_used_by.vault_map).toEqual([]);
  const mapped = await call('rename-global-field', { old_name: 'company', new_name: people, merge: true });
  expect(mapped.old_name_used_by.vault_map).toEqual(['companyField']);
});

it('leaves a node changed since the merge as it is, unless the undo is told to', async () => {
  createGlobalField(db, { name: 'tags', field_type: 'list', list_item_type: 'string' });
  type('page');
  const id = typed('A.md', 'types: [page]\nlabels: [spring]');
  const { operation_id } = await merge('labels', 'tags');
  await call('update-node', { node_id: id, set_fields: { tags: ['roof'] } });
  const undone = await call('undo-operations', { operation_ids: [operation_id], dry_run: false });
  expect(new Set(undone.conflicts.map((conflict: { node_id: string }) => conflict.node_id))).toEqual(new Set([id]));
  expect(value(id, 'tags')).toEqual(['roof']);
});

it('says how to merge when a rename meets a name in use, and never takes a preview for a rename', async () => {
  createGlobalField(db, { name: 'tags', field_type: 'list', list_item_type: 'string' });
  createGlobalField(db, { name: 'labels', field_type: 'list', list_item_type: 'string' });
  const message = async (args: object): Promise<string> => (await reply('rename-global-field', { old_name: 'labels', new_name: 'tags', ...args })).error.message;
  expect(await message({})).toMatch(/already a field named 'tags'.*merge: true/);
  expect(await message({ new_name: 'names', dry_run: true })).toMatch(/A plain rename has no preview/);
  expect(await message({ new_name: 'names', merge: true })).toMatch(/only be merged into one that is defined/);
  expect(await message({ old_name: 'nothing', merge: true })).toMatch(/No field is named 'nothing'/);
  expect(await message({ new_name: 'labels', merge: true })).toMatch(/into itself/);
  expect(await message({ old_name: 'types', merge: true })).toMatch(/holds a note's types/);
  expect(existsSync(join(vaultPath, '.schemas/_fields.yaml'))).toBe(false);
});
