/**
 * #1085: a type's own text field can hold a link. The database keeps the bare name of it and,
 * beside it, the text it was written from. A tool write used neither that text nor kept it, so any
 * write to such a node (an edit of its body, a field added to its type, an undo) took the brackets
 * out of its file. Only fields that no type of the node has kept theirs (#663).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { setMeta } from '../../src/db/meta.js';
import { createGlobalField } from '../../src/global-fields/crud.js';
import { fullIndex } from '../../src/indexer/indexer.js';
import { backfillWrittenLinks } from '../../src/indexer/written-links-backfill.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { parseFrontmatterMapping } from '../../src/parser/frontmatter.js';
import { createSchemaDefinition } from '../../src/schema/crud.js';
import { runNormalizerSweep } from '../../src/sync/normalizer.js';
import { processFileChange } from '../../src/sync/watcher.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';

let db: Database.Database;
let vaultPath: string;
let cleanup: () => void;
let writeLock: WriteLockManager;
let server: McpServer;

interface Envelope {
  ok: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}
async function call(name: string, args: Record<string, unknown>): Promise<Envelope> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tool = (server as any)._registeredTools[name];
  const result = await (tool.callback ? tool.callback(args) : tool.handler(args));
  const envelope = JSON.parse(result.content[0].text) as Envelope;
  expect(envelope, JSON.stringify(envelope)).toMatchObject({ ok: true });
  return envelope;
}

const read = (path: string): string => readFileSync(join(vaultPath, path), 'utf8');
function save(path: string, content: string): void {
  mkdirSync(dirname(join(vaultPath, path)), { recursive: true });
  writeFileSync(join(vaultPath, path), content);
}
/** Save a node's file as an editor would, and let the watcher read it. Returns the node's id. */
function typed(path: string, content: string): string {
  save(path, content);
  processFileChange(join(vaultPath, path), path, db, writeLock, vaultPath);
  return idOf(path);
}
const idOf = (path: string): string => (db.prepare('SELECT id FROM nodes WHERE file_path = ?').get(path) as { id: string }).id;
const links = (id: string): string[] => (db.prepare(`SELECT rel_type || ' > ' || target AS link FROM relationships WHERE source_id = ? ORDER BY link`).all(id) as Array<{ link: string }>).map(row => row.link);
const raws = (id: string) => Object.fromEntries((db.prepare('SELECT field_name, value_raw_text AS raw FROM node_fields WHERE node_id = ? AND value_raw_text IS NOT NULL ORDER BY field_name').all(id) as Array<{ field_name: string; raw: string }>)
  .map(row => [row.field_name, row.raw]));

const CALL = 'Notes/Call.md';
const FIELDS = [
  'about: Ask [[Dana W]] about the hall',
  'boss: "[[Dana W]]"',
  'contact: "[[Dana W|Dana]]"',
  'day: "[[2026-03-01]]"',
  'stage: "[[Open]]"',
  'topics:',
  '  - "[[Dana W]]"',
  '  - Plain words',
  '  - The [[Hall 2|big hall]]',
];
/** The file as the Engine writes it, so that it can be compared whole. */
const callFile = (body = 'Body.', extra: string[] = []) => `---\ntypes:\n  - meeting\n${[...FIELDS, ...extra].join('\n')}\n---\n${body}\n`;

function setUp(policy: '1' | '2'): void {
  db = createTestDb();
  ({ vaultPath, cleanup } = createTempVault());
  writeLock = new WriteLockManager();
  setMeta(db, 'reference_resolution_policy_version', policy);
  createGlobalField(db, { name: 'about', field_type: 'string' });
  createGlobalField(db, { name: 'boss', field_type: 'reference' });
  createGlobalField(db, { name: 'contact', field_type: 'string' });
  createGlobalField(db, { name: 'day', field_type: 'date' });
  createGlobalField(db, { name: 'stage', field_type: 'enum', enum_values: ['Open', 'Closed'] });
  createGlobalField(db, { name: 'topics', field_type: 'list', list_item_type: 'string' });
  createGlobalField(db, { name: 'place', field_type: 'string' });
  createSchemaDefinition(db, { name: 'meeting', field_claims: ['about', 'boss', 'contact', 'day', 'stage', 'topics'].map((field, sort_order) => ({ field, sort_order })) });
  createSchemaDefinition(db, { name: 'visit', field_claims: [{ field: 'about' }] });
  server = new McpServer({ name: 'links-in-text-fields', version: '0' });
  registerAllTools(server, db, { writeLock, vaultPath });
  typed('People/Dana W.md', '---\ntypes:\n---\n');
  typed('Places/Hall 2.md', '---\ntypes:\n---\n');
}
afterEach(() => {
  writeLock.clearRecentWrites();
  db.close();
  cleanup();
});

describe.each(['1', '2'] as const)('links in a type\'s text fields, reference policy %s', (policy) => {
  beforeEach(() => setUp(policy));

  it.each([
    ['its body', { set_body: 'New body.\n' }, () => callFile('New body.')],
    ['another field', { set_fields: { place: 'Hall 2' } }, () => callFile('Body.', ['place: Hall 2'])],
    ['its types', { add_types: ['visit'] }, () => callFile().replace('  - meeting\n', '  - meeting\n  - visit\n')],
    ['its text fields, to what they are', { set_fields: { about: 'Ask Dana W about the hall', contact: 'Dana W', topics: ['Dana W', 'Plain words', 'The Hall 2'] }, set_body: 'New body.\n' }, () => callFile('New body.')],
  ])('stay when a tool changes %s', async (_, change, expected) => {
    const id = typed(CALL, callFile());
    const before = links(id), texts = raws(id);
    expect(before).toContain('boss > Dana W');

    await call('update-node', { node_id: id, ...change });
    expect(read(CALL)).toBe(expected());
    expect(raws(id)).toEqual(texts);
    // Under policy 2 the links in them are the node's links as well; they were lost with the brackets.
    expect(links(id)).toEqual(before);
    expect(before.includes('contact > Dana W')).toBe(policy === '2');
  });

  /** What the readers say the file has where a value has only a link's bare name (#1107). */
  const WRITTEN = {
    about: 'Ask [[Dana W]] about the hall',
    contact: '[[Dana W|Dana]]',
    topics: ['[[Dana W]]', 'Plain words', 'The [[Hall 2|big hall]]'],
    room: '[[Hall 2]] or none',
  };

  it('are shown by every tool that reads the node, for each field but the link fields of its type', async () => {
    const id = typed(CALL, callFile('Body.', ['room: "[[Hall 2]] or none"', 'floor: Two', 'seats: null']));
    typed('Agenda.md', '---\ntypes:\n---\nFor [[Call]].\n');
    const node = (await call('get-node', { node_id: id })).data;
    expect(node.fields.about).toEqual({ value: 'Ask Dana W about the hall', type: 'text', source: 'frontmatter', written: WRITTEN.about });
    const written = (fields: Record<string, { written?: unknown }>) => Object.fromEntries(Object.entries(fields).flatMap(([name, field]) => ('written' in field ? [[name, field.written]] : [])));
    // A date and a choice show theirs too: it is what their lines say.
    const all = { ...WRITTEN, day: '[[2026-03-01]]', stage: '[[Open]]' };
    expect(written(node.fields)).toEqual(all);
    const [near] = Object.values((await call('get-node', { title: 'Agenda', expand: { types: ['meeting'], direction: 'outgoing', max_nodes: 10 } })).data.expanded) as Array<{ fields: Record<string, { written?: unknown }> }>;
    expect(written(near!.fields)).toEqual(all);

    const rows = async (include_fields: string[]) => (await call('query-nodes', { node_ids: [id], include_fields })).data.nodes[0];
    expect(await rows(['*'])).toMatchObject({ fields: { about: 'Ask Dana W about the hall' }, written_fields: all });
    expect((await rows(['*'])).written_fields).toEqual(all);
    expect((await rows(['about', 'boss'])).written_fields).toEqual({ about: WRITTEN.about });
    expect(await rows(['boss', 'floor'])).not.toHaveProperty('written_fields');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const stale = JSON.parse((await (server as any)._registeredTools['update-node'].handler({ node_id: id, set_fields: { floor: 'Three' }, expected_version: 99 })).content[0].text);
    expect(stale.error).toMatchObject({ code: 'STALE_NODE', details: { current_node: { fields: { contact: 'Dana W' }, written_fields: all } } });
  });

  it('stay when a text is changed as it was shown to be written, and not in a value put back as read', async () => {
    const id = typed(CALL, callFile());
    const { about, topics } = (await call('get-node', { node_id: id })).data.fields;
    await call('update-node', { node_id: id, set_fields: { about: `${about.written}, soon`, topics: [...topics.written.slice(0, 2), 'The [[Hall 2|great hall]]'] } });
    expect(read(CALL)).toBe(callFile().replace('about the hall', 'about the hall, soon').replace('big hall', 'great hall'));
    // The text of a tool write is the value itself until its file is read again.
    const now = (await call('get-node', { node_id: id })).data.fields.about;
    expect(now.written ?? now.value).toBe(`${WRITTEN.about}, soon`);
    typed(CALL, `${read(CALL)}More.\n`);
    expect((await call('get-node', { node_id: id })).data.fields.about).toMatchObject({ value: 'Ask Dana W about the hall, soon', written: `${WRITTEN.about}, soon` });
  });

  it('stay on a node the start-up index read, in many nodes at once and in a batch', async () => {
    save(CALL, callFile());
    fullIndex(vaultPath, db);
    const id = idOf(CALL);
    await call('update-node', { query: { types: ['meeting'] }, set_fields: { place: 'Hall 2' }, dry_run: false });
    expect(read(CALL)).toBe(callFile('Body.', ['place: Hall 2']));
    await call('batch-mutate', { operations: [{ op: 'update', params: { node_id: id, set_body: 'Again.\n' } }] });
    expect(read(CALL)).toBe(callFile('Again.', ['place: Hall 2']));
  });

  it('stay when a field is added to the type or taken off it, and come back with an undo', async () => {
    const id = typed(CALL, callFile('Body.', ['place: Hall 2']));
    await call('update-schema', { name: 'meeting', add_field_claims: [{ field: 'place', sort_order: 9 }] });
    expect(read(CALL)).toBe(callFile('Body.', ['place: Hall 2']));

    await call('update-schema', { name: 'meeting', remove_field_claims: ['topics'], confirm_large_change: true });
    for (const line of FIELDS) expect(read(CALL)).toContain(`${line}\n`);

    const before = links(id);
    const cleared = await call('update-node', { node_id: id, set_fields: { about: null, topics: ['Other'], contact: 'Lee Okafor' } });
    expect(read(CALL)).not.toContain('Ask');
    await call('undo-operations', { operation_ids: [cleared.data.operation_id], dry_run: false });
    for (const line of FIELDS) expect(read(CALL)).toContain(`${line}\n`);
    expect(links(id)).toEqual(before);

    const removed = await call('delete-node', { node_id: id, confirm: true, referencing_nodes_limit: 20 });
    await call('undo-operations', { operation_ids: [removed.data.operation_id], dry_run: false });
    for (const line of FIELDS) expect(read(CALL)).toContain(`${line}\n`);
  });

  it('stay when a node they lead to moves, and follow it when it is renamed', async () => {
    const id = typed(CALL, callFile());
    await call('update-node', { title: 'Dana W', set_directory: 'Friends' });
    expect(read(CALL)).toBe(callFile());
    await call('update-node', { title: 'Dana W', set_title: 'Dana Whitfield' });
    expect(read(CALL)).toContain('boss: "[[Dana Whitfield]]"\n');
    expect(read(CALL)).toContain('contact: "[[Dana Whitfield|Dana]]"\n');
    expect(read(CALL)).toContain('topics:\n  - "[[Dana Whitfield]]"\n  - Plain words\n  - The [[Hall 2|big hall]]\n');
    expect(raws(id).contact).toBe('[[Dana Whitfield|Dana]]');
  });

  it('stay when the field gets another name or another type', async () => {
    typed(CALL, callFile());
    await call('rename-global-field', { old_name: 'contact', new_name: 'met with' });
    expect(read(CALL)).toContain('met with: "[[Dana W|Dana]]"\n');
    await call('update-global-field', { name: 'met with', field_type: 'list', list_item_type: 'string', confirm: true });
    expect(read(CALL)).toContain('met with:\n  - "[[Dana W|Dana]]"\n');
  });

  it('are no reason for the normalizer to write the file', () => {
    const id = typed(CALL, callFile());
    expect(runNormalizerSweep(vaultPath, db, writeLock)).toMatchObject({ rewritten: 0, errored: 0, skipped_canonical: 3 });
    expect(read(CALL)).toBe(callFile());
    expect(raws(id)).toMatchObject({ contact: '[[Dana W|Dana]]' });
  });

  it('are gone when the text is changed, and new ones are the caller\'s', async () => {
    const id = typed(CALL, callFile());
    await call('update-node', { node_id: id, set_fields: { about: 'Ask Lee Okafor', contact: '[[Lee Okafor]]', topics: ['Plain words', 'Dana W', 'More'], day: '2026-03-02', stage: 'Closed' } });
    const file = read(CALL);
    expect(file).toContain('about: Ask Lee Okafor\n');
    expect(file).toContain('contact: "[[Lee Okafor]]"\n');
    expect(file).toContain('topics:\n  - Plain words\n  - "[[Dana W]]"\n  - More\n');
    expect(file).toContain('day: 2026-03-02\n');
    expect(file).toContain('stage: Closed\n');
  });

  it('stay where a link or its text reads as JSON too', async () => {
    // A link to a year's node, in a type's field and in one no type has.
    const lines = ['about: "[[2024]]"', 'contact: "[\\"[[Dana W]]\\"]"', 'topics:', '  - "[[2024]]"', 'year: "[[2024]]"'];
    const file = (body: string) => `---\ntypes:\n  - meeting\n${lines.join('\n')}\n---\n${body}\n`;
    const id = typed(CALL, file('Body.'));
    await call('update-node', { node_id: id, set_body: 'New.\n' });
    expect(parseFrontmatterMapping(read(CALL)).data).toEqual(parseFrontmatterMapping(file('New.')).data);
    expect(links(id)).toContain('year > 2024');
    expect(runNormalizerSweep(vaultPath, db, writeLock)).toMatchObject({ rewritten: 0 });
  });

  it('keep the shape the field gives its value', async () => {
    const id = typed(CALL, '---\ntypes:\n  - meeting\ntopics: "[[Dana W]]"\n---\nBody.\n');
    await call('update-node', { node_id: id, set_body: 'New.\n' });
    expect(read(CALL)).toBe('---\ntypes:\n  - meeting\ntopics:\n  - "[[Dana W]]"\n---\nNew.\n');
    // A number in a list of texts is stored as a text; the link beside it stays a link.
    const other = typed('Notes/Other.md', '---\ntypes:\n  - meeting\ntopics:\n  - 2024\n  - "[[Dana W]]"\n---\nBody.\n');
    await call('update-node', { node_id: other, set_body: 'New.\n' });
    expect(read('Notes/Other.md')).toContain('topics:\n  - "2024"\n  - "[[Dana W]]"\n');
  });
});

describe('nodes stored before their links were kept', () => {
  const asBefore = (): void => { db.prepare(`UPDATE node_fields SET value_raw_text = NULL WHERE field_name IN ('about', 'contact', 'day', 'stage', 'topics')`).run(); };

  it.each(['1', '2'] as const)('get them back from their files once, reference policy %s', async (policy) => {
    setUp(policy);
    const id = typed(CALL, callFile());
    const texts = raws(id), before = links(id), row = db.prepare('SELECT version, content_hash, indexed_at FROM nodes WHERE id = ?').get(id);
    asBefore();
    // As a tool write left them under policy 2: without the links too.
    db.prepare(`DELETE FROM relationships WHERE source_id = ? AND rel_type != 'boss'`).run(id);

    // A file saved since the database read it is left to the watcher.
    const unread = typed('Notes/Unread.md', callFile());
    asBefore();
    save('Notes/Unread.md', callFile('Saved since.'));

    expect(backfillWrittenLinks(vaultPath, db)).toEqual({ fields: 5, nodes: 1 });
    expect(raws(id)).toEqual(texts);
    expect(links(id)).toEqual(before);
    expect(db.prepare('SELECT version, content_hash, indexed_at FROM nodes WHERE id = ?').get(id)).toEqual(row);
    expect(raws(unread)).toEqual({});
    expect(read(CALL)).toBe(callFile());

    await call('update-node', { node_id: id, set_body: 'New body.\n' });
    expect(read(CALL)).toBe(callFile('New body.'));
    asBefore();
    expect(backfillWrittenLinks(vaultPath, db)).toBeNull();
  });

  it('are looked at again at the next start while a file can\'t be read', () => {
    setUp('1');
    const id = typed(CALL, callFile());
    asBefore();
    const hidden = join(vaultPath, 'People/Dana W.md');
    chmodSync(hidden, 0o000);
    try {
      expect(backfillWrittenLinks(vaultPath, db)).toEqual({ fields: 5, nodes: 1 });
      expect(Object.keys(raws(id))).toHaveLength(5);
    } finally {
      chmodSync(hidden, 0o644);
    }
    expect(backfillWrittenLinks(vaultPath, db)).toEqual({ fields: 0, nodes: 0 });
    expect(backfillWrittenLinks(vaultPath, db)).toBeNull();
  });

  it('take no text that doesn\'t read as the stored value', () => {
    setUp('1');
    const id = typed(CALL, callFile());
    db.prepare(`UPDATE node_fields SET value_text = 'Something else', value_raw_text = NULL WHERE node_id = ? AND field_name = 'contact'`).run(id);
    backfillWrittenLinks(vaultPath, db);
    expect(raws(id).contact).toBeUndefined();
  });
});
