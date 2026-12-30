import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { registerAllTools } from '../../src/mcp/tools/index.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { SyncLogger } from '../../src/sync/sync-logger.js';
import { processFileChange } from '../../src/sync/watcher.js';

/** A list field whose type changes to one that takes a single value (#1075), under the link rules of older vaults and of new ones. */
describe.each(['1', '2'])('changing a list field to a single value (link rules %s)', (policy) => {
  let db: Database.Database;
  let vault: { vaultPath: string; cleanup: () => void };
  let writeLock: WriteLockManager;
  let server: McpServer;

  beforeEach(() => {
    vault = createTempVault();
    db = createTestDb();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('reference_resolution_policy_version', ?)").run(policy);
    writeLock = new WriteLockManager();
    server = new McpServer({ name: 'test', version: '0' });
    registerAllTools(server, db, { writeLock, vaultPath: vault.vaultPath, syncLogger: new SyncLogger(db) });
  });
  afterEach(() => { db.close(); vault.cleanup(); });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Reply = any;
  async function call(name: string, args: Record<string, unknown>): Promise<Reply> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((await (server as any)._registeredTools[name].handler(args)).content[0].text);
  }
  /** A field `points` of lists, on one node for each of `values`, called n0, n1, … */
  async function listsOf(itemType: string, ...values: unknown[][]): Promise<void> {
    expect((await call('create-global-field', { name: 'points', field_type: 'list', list_item_type: itemType })).ok).toBe(true);
    expect((await call('create-schema', { name: 'thing', field_claims: [{ field: 'points' }] })).ok).toBe(true);
    for (const [i, value] of values.entries())
      expect((await call('create-node', { title: `n${i}`, types: ['thing'], fields: { points: value } })).ok).toBe(true);
  }
  const change = (to: string, more: Record<string, unknown> = {}): Promise<Reply> => call('update-global-field', { name: 'points', field_type: to, ...more });
  const value = async (title: string): Promise<unknown> => (await call('get-node', { title })).data.fields.points?.value;
  /** The links of the field in the graph. The older rules have none for a text field, however it was written. */
  const linked = (): unknown[] => db.prepare("SELECT target FROM relationships WHERE rel_type = 'points' ORDER BY target").pluck().all();
  const file = (title: string): string => readFileSync(join(vault.vaultPath, `${title}.md`), 'utf-8');

  it.each([
    ['string', 'string', 'a, b and c', 'a, b and c'],
    ['number', 'string', 5, '5'],
    ['string', 'number', '12.5', 12.5],
    ['string', 'date', '2026-01-02', '2026-01-02'],
    ['string', 'boolean', 'yes', true],
    ['string', 'reference', '[[Acme]]', 'Acme'],
    ['reference', 'reference', '[[Acme]]', 'Acme'],
  ])('converts the one item of a list of %s to %s as a single value', async (itemType, to, item, becomes) => {
    await listsOf(itemType, [item]);
    expect((await change(to)).data).toMatchObject({ preview: true, uncoercible: [], coercible: [{ new_value: becomes }] });
    expect((await change(to, { confirm: true })).ok).toBe(true);
    expect(await value('n0')).toEqual(becomes);
  });

  it('refuses several items until it is told how to join them, and says how', async () => {
    await listsOf('string', ['a', 'b'], ['c']);
    const preview = (await change('string')).data;
    expect(preview.coercible).toEqual([expect.objectContaining({ new_value: 'c' })]);
    expect(preview.uncoercible).toEqual([expect.objectContaining({ value: ['a', 'b'], reason: expect.stringMatching(/2 items.*join_lists/) })]);
    const refused = await change('string', { confirm: true });
    expect(refused.error).toMatchObject({ code: 'CONFIRMATION_REQUIRED', message: expect.stringMatching(/join_lists: "commas".*"lines"/) });
    expect(await value('n0')).toEqual(['a', 'b']);
  });

  it.each([['commas', 'Call Sam, then Ada, 7'], ['lines', 'Call Sam\nthen Ada\n7']])('joins several items with %s, in the file and after it is read again', async (join_lists, text) => {
    await listsOf('string', ['Call Sam', ' then Ada ', '', '7']);
    expect((await change('string', { join_lists })).data).toMatchObject({ coercible: [{ old_value: ['Call Sam', ' then Ada ', '', '7'], new_value: text }], uncoercible: [] });
    expect((await change('string', { join_lists, confirm: true })).ok).toBe(true);
    expect(await value('n0')).toBe(text);
    // The file is edited by hand: the text comes back from it as it was written.
    const path = join(vault.vaultPath, 'n0.md');
    writeFileSync(path, `${file('n0')}\nA new line.\n`);
    processFileChange(path, 'n0.md', db, writeLock, vault.vaultPath);
    const read = (await call('get-node', { title: 'n0' })).data;
    expect(read.body).toContain('A new line.');
    expect(read.fields.points.value).toBe(text);
  });

  it('keeps the brackets of links, as items and inside them, and the links in the graph', async () => {
    await listsOf('reference', ['[[Acme]]', '[[Birch]]'], ['[[Cedar]]']);
    expect((await change('string', { join_lists: 'commas', confirm: true })).ok).toBe(true);
    expect([await value('n0'), await value('n1')]).toEqual(['[[Acme]], [[Birch]]', '[[Cedar]]']);
    expect(file('n0')).toContain('points: "[[Acme]], [[Birch]]"');
    expect(linked()).toEqual(policy === '1' ? [] : ['Acme', 'Birch', 'Cedar']);
  });

  it('keeps the links of lists typed into a file, and what they are shown as', async () => {
    await listsOf('string');
    const typed = (title: string, points: string): void => {
      const path = join(vault.vaultPath, `${title}.md`);
      writeFileSync(path, `---\ntypes:\n  - thing\npoints:\n${points}---\n`);
      processFileChange(path, `${title}.md`, db, writeLock, vault.vaultPath);
    };
    typed('n0', '  - see [[Acme|the firm]]\n  - then rest\n');
    typed('n1', '  - "[[Birch]]"\n');
    typed('n2', '  - "[[Cedar]]"\n  - "[[Elm|the valley]]"\n');
    expect((await change('string', { join_lists: 'commas' })).data.coercible.map((one: Reply) => one.new_value).sort())
      .toEqual(['[[Birch]]', '[[Cedar]], [[Elm|the valley]]', 'see [[Acme|the firm]], then rest']);
    const done = await change('string', { join_lists: 'commas', confirm: true });
    expect(file('n0')).toContain('points: see [[Acme|the firm]], then rest\n');
    expect(file('n1')).toContain('points: "[[Birch]]"\n');
    expect(file('n2')).toContain('points: "[[Cedar]], [[Elm|the valley]]"\n');
    // Another write of the node leaves the text alone.
    expect((await call('update-node', { title: 'n0', set_body: 'More.' })).ok).toBe(true);
    expect(file('n0')).toContain('points: see [[Acme|the firm]], then rest\n');
    expect(linked()).toEqual(policy === '1' ? [] : ['Acme', 'Birch', 'Cedar', 'Elm']);
    expect((await call('undo-operations', { operation_ids: [done.data.operation_id], dry_run: false })).ok).toBe(true);
    expect(file('n2')).toContain('points:\n  - "[[Cedar]]"\n  - "[[Elm|the valley]]"\n');
  });

  it('reads one link of a list typed into a file as a link', async () => {
    await listsOf('string');
    const path = join(vault.vaultPath, 'n0.md');
    writeFileSync(path, '---\ntypes:\n  - thing\npoints:\n  - "[[Acme]]"\n---\n');
    processFileChange(path, 'n0.md', db, writeLock, vault.vaultPath);
    expect((await change('reference', { confirm: true })).ok).toBe(true);
    expect(file('n0')).toContain('points: "[[Acme]]"\n');
    expect(await value('n0')).toBe('Acme');
  });

  it('has the links a text written by hand would have', async () => {
    await listsOf('reference', ['[[Acme]]']);
    await change('string', { confirm: true });
    const after = linked();
    expect((await call('create-node', { title: 'made', types: ['thing'], fields: { points: '[[Acme]]' } })).ok).toBe(true);
    expect(linked()).toEqual([...after, ...after]);
  });

  it('refuses several items for anything but text, however they would be joined', async () => {
    await listsOf('string', ['2026-01-02', '2026-01-03']);
    for (const [to, more] of [['date', {}], ['reference', {}], ['number', {}], ['enum', { enum_values: ['2026-01-02,2026-01-03'] }]] as const) {
      const { uncoercible, coercible } = (await change(to, { ...more, join_lists: 'commas' })).data;
      expect(coercible).toEqual([]);
      expect(uncoercible).toEqual([expect.objectContaining({ reason: expect.not.stringContaining('join_lists') })]);
    }
    expect((await change('date', { confirm: true })).error.message).not.toContain('join_lists');
  });

  it('takes an empty list for no value, not for one that would be lost', async () => {
    await listsOf('string', [], ['a']);
    expect((await change('string')).data).toMatchObject({ affected_nodes: 2, uncoercible: [], would_orphan: 0 });
    expect((await change('string', { confirm: true })).ok).toBe(true);
    expect(await value('n0')).toBeUndefined();
    expect(file('n0')).not.toContain('points');
    expect(await value('n1')).toBe('a');
  });

  it('undo puts back every list as it was', async () => {
    await listsOf('string', ['a', ' b '], ['[[Acme]]'], []);
    const before = ['n0', 'n1', 'n2'].map(file);
    const done = await change('string', { join_lists: 'lines', confirm: true });
    expect(['n0', 'n1', 'n2'].map(file)).not.toEqual(before);
    expect((await call('undo-operations', { operation_ids: [done.data.operation_id], dry_run: false })).ok).toBe(true);
    expect([await value('n0'), await value('n1'), await value('n2')]).toEqual([['a', ' b '], ['[[Acme]]'], []]);
    expect(['n0', 'n1', 'n2'].map(file)).toEqual(before);
  });

  it('still refuses a list written to a text field', async () => {
    await listsOf('string', ['a']);
    await change('string', { confirm: true });
    const written = await call('update-node', { title: 'n0', set_fields: { points: ['x', 'y'] } });
    expect(written.ok).toBe(false);
    expect((await call('update-node', { title: 'n0', set_fields: { points: ['x'] } })).ok).toBe(false);
    expect(await value('n0')).toBe('a');
  });
});
