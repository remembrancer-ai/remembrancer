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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = any;

/** What a change of a field's type does to its defaults and to links (#1108). */
describe('changing the type of a field', () => {
  let db: Database.Database;
  let vault: { vaultPath: string; cleanup: () => void };
  let writeLock: WriteLockManager;
  let server: McpServer;

  beforeEach(() => {
    vault = createTempVault();
    db = createTestDb();
    writeLock = new WriteLockManager();
    server = new McpServer({ name: 'test', version: '0' });
    registerAllTools(server, db, { writeLock, vaultPath: vault.vaultPath, syncLogger: new SyncLogger(db) });
  });
  afterEach(() => { db.close(); vault.cleanup(); });

  async function call(name: string, args: Record<string, unknown>): Promise<Reply> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return JSON.parse((await (server as any)._registeredTools[name].handler(args)).content[0].text);
  }
  async function done(name: string, args: Record<string, unknown>): Promise<Reply> {
    const reply = await call(name, args);
    expect(reply).toMatchObject({ ok: true });
    return reply.data;
  }
  /** The field `about`, on the type `thing`, whose claim may have settings of its own. */
  async function field(definition: Record<string, unknown>, claim: Record<string, unknown> = {}): Promise<void> {
    await done('create-global-field', { name: 'about', overrides_allowed: { default_value: true, enum_values: true }, ...definition });
    await done('create-schema', { name: 'thing', field_claims: [{ field: 'about', ...claim }] });
  }
  const change = (to: string, more: Record<string, unknown> = {}): Promise<Reply> => call('update-global-field', { name: 'about', field_type: to, ...more });
  const make = (title: string, about?: unknown): Promise<Reply> => done('create-node', { title, types: ['thing'], fields: about === undefined ? {} : { about } });
  const value = async (title: string): Promise<unknown> => (await done('get-node', { title })).fields.about?.value;
  const file = (title: string): string => readFileSync(join(vault.vaultPath, `${title}.md`), 'utf-8');
  const defaultOf = async (): Promise<unknown> => (await done('describe-global-field', { name: 'about' })).default_value;
  /** The type's own default: null for "none", undefined when it goes by the field's. */
  const ownDefault = (): unknown => {
    const row = db.prepare("SELECT default_value_override AS own, default_value_overridden AS has FROM schema_field_claims WHERE field = 'about'").get() as { own: string | null; has: number };
    return row.has === 1 ? JSON.parse(row.own ?? 'null') : undefined;
  };
  function typed(title: string, about: string): void {
    const path = join(vault.vaultPath, `${title}.md`);
    writeFileSync(path, `---\ntypes:\n  - thing\nabout: ${about}\n---\n`);
    processFileChange(path, `${title}.md`, db, writeLock, vault.vaultPath);
  }

  describe('its default', () => {
    it('is converted, so a new node gets a value that fits and the next change is not refused', async () => {
      await field({ field_type: 'list', list_item_type: 'string', required: true, default_value: ['a'] });
      const changed = { coercible: [{ type: null, old_value: ['a'], new_value: 'a' }], uncoercible: [] };
      expect((await change('string')).data).toMatchObject({ preview: true, defaults: changed });
      expect(await defaultOf()).toEqual(['a']);
      expect((await change('string', { confirm: true })).data).toMatchObject({ applied: true, defaults: changed });
      expect(await defaultOf()).toBe('a');
      await make('New');
      expect(await value('New')).toBe('a');
      expect((await change('list', { list_item_type: 'string', confirm: true })).ok).toBe(true);
      expect(await defaultOf()).toEqual(['a']);
    });

    it('is not mentioned when there is none', async () => {
      await field({ field_type: 'string' });
      expect((await change('number')).data).not.toHaveProperty('defaults');
    });

    it('of a type is converted too, and undo puts both back', async () => {
      await field({ field_type: 'string', default_value: '5' }, { default_value: '7', default_value_overridden: true });
      const { data } = await change('number', { confirm: true });
      expect(data.defaults.coercible).toEqual([{ type: null, old_value: '5', new_value: 5 }, { type: 'thing', old_value: '7', new_value: 7 }]);
      expect([await defaultOf(), ownDefault()]).toEqual([5, 7]);
      await done('undo-operations', { operation_ids: [data.operation_id], dry_run: false });
      expect([await defaultOf(), ownDefault()]).toEqual(['5', '7']);
    });

    it('that cannot be converted is named and refused, and removed when told to', async () => {
      await field({ field_type: 'string', default_value: 'soon' }, { default_value: 'later', default_value_overridden: true });
      const uncoercible = [expect.objectContaining({ type: null, value: 'soon' }), expect.objectContaining({ type: 'thing', value: 'later' })];
      expect((await change('number')).data).toMatchObject({ uncoercible: [], defaults: { coercible: [], uncoercible } });
      const refused = await change('number', { confirm: true });
      expect(refused.error).toMatchObject({ code: 'CONFIRMATION_REQUIRED', message: expect.stringMatching(/2 default.*default_value/), details: { defaults: { uncoercible } } });
      expect([await defaultOf(), ownDefault()]).toEqual(['soon', 'later']);
      expect((await change('number', { confirm: true, discard_uncoercible: true })).ok).toBe(true);
      // The type had a default of its own, so it does not start to use the field's.
      expect([await defaultOf(), ownDefault()]).toEqual([null, null]);
    });

    it('can be given with the change, and has to fit', async () => {
      await field({ field_type: 'string', default_value: 'soon' });
      expect((await change('number', { confirm: true, default_value: 'later' })).error).toMatchObject({ code: 'INVALID_PARAMS', message: expect.stringContaining('default_value') });
      expect((await change('number', { default_value: 3 })).data.defaults).toBeUndefined();
      expect((await change('number', { confirm: true, default_value: 3 })).ok).toBe(true);
      expect(await defaultOf()).toBe(3);
    });

    it('of several items is joined as the values are', async () => {
      await field({ field_type: 'list', list_item_type: 'reference', default_value: ['Acme', 'Birch'] });
      expect((await change('string', { confirm: true })).error.message).toContain('join_lists');
      expect((await change('string', { confirm: true, join_lists: 'commas' })).ok).toBe(true);
      expect(await defaultOf()).toBe('[[Acme]], [[Birch]]');
    });

    it('that is an empty list becomes no default', async () => {
      await field({ field_type: 'list', list_item_type: 'string', default_value: [] });
      expect((await change('string', { confirm: true })).ok).toBe(true);
      expect(await defaultOf()).toBeNull();
    });

    it('is checked against the choices of its own type', async () => {
      await field({ field_type: 'enum', enum_values: ['open'], default_value: 'open' }, { default_value: 'waiting', default_value_overridden: true, enum_values_override: ['waiting'] });
      // The type keeps its choices while the field is text.
      expect((await change('string', { confirm: true })).ok).toBe(true);
      expect((await change('enum')).data.defaults).toMatchObject({ uncoercible: [], coercible: [{ new_value: 'open' }, { new_value: 'waiting' }] });
    });

    it.each([['date', '$now', true], ['string', '$ctime', true], ['reference', '$now', true], ['date', '$now:HH:mm', false], ['number', '$now:YYYY', false], ['list', '$now', false]])('to %s with the date token %s: kept is %s', async (to, token, kept) => {
      await field({ field_type: to === 'string' ? 'date' : 'string', default_value: token });
      const { defaults } = (await change(to, to === 'list' ? { list_item_type: 'string' } : {})).data;
      if (kept) expect(defaults).toEqual({ coercible: [{ type: null, old_value: token, new_value: token }], uncoercible: [] });
      else expect(defaults).toMatchObject({ coercible: [], uncoercible: [{ type: null, value: token }] });
    });
  });

  describe('from text to a link', () => {
    it.each(['see [[Acme]]', '[[Acme]] and [[Birch]]', '[[Acme]], [[Birch]]', 'Call Sam\nthen Ada'])('cannot convert %j', async (text) => {
      await field({ field_type: 'string' });
      await make('n0', text);
      expect((await change('reference')).data).toMatchObject({ coercible: [], uncoercible: [{ value: text }] });
      expect((await change('list', { list_item_type: 'reference' })).data).toMatchObject({ coercible: [], uncoercible: [{ value: text }] });
      expect((await change('reference', { confirm: true })).error.code).toBe('CONFIRMATION_REQUIRED');
    });

    it('goes by what the file says, where the value has lost the brackets', async () => {
      await field({ field_type: 'string' });
      typed('n0', 'see [[Acme]]');
      expect(await value('n0')).toBe('see Acme');
      expect((await change('reference')).data).toMatchObject({ coercible: [], uncoercible: [expect.anything()] });
    });

    it('goes by it for the one item of a list too', async () => {
      await field({ field_type: 'list', list_item_type: 'string' });
      typed('n0', '\n  - see [[Acme]]');
      await make('n1', ['and [[Birch]]']);
      expect((await change('reference')).data).toMatchObject({ coercible: [], uncoercible: [expect.anything(), expect.anything()] });
    });

    it.each([['[[Acme]]'], ['[[Acme|the firm]]'], ['Acme']])('converts %s, which is one link or a name', async (text) => {
      await field({ field_type: 'string' });
      await make('n0', text);
      typed('n1', `"${text}"`);
      expect((await change('reference', { confirm: true })).ok).toBe(true);
      expect([await value('n0'), await value('n1')]).toEqual(['Acme', 'Acme']);
      expect(file('n0')).toContain('about: "[[Acme]]"\n');
    });
  });

  describe('from a link to text', () => {
    it('keeps the brackets, in the file and back', async () => {
      await field({ field_type: 'reference' });
      await make('n0', '[[Acme]]');
      typed('n1', '"[[Birch]]"');
      const { data } = await change('string', { confirm: true });
      expect([await value('n0'), await value('n1')]).toEqual(['[[Acme]]', '[[Birch]]']);
      expect(file('n0')).toContain('about: "[[Acme]]"\n');
      expect(file('n1')).toContain('about: "[[Birch]]"\n');
      await done('update-node', { title: 'n0', set_body: 'More.' });
      expect(file('n0')).toContain('about: "[[Acme]]"\n');
      await done('undo-operations', { operation_ids: [data.operation_id], dry_run: false });
      expect([await value('n0'), await value('n1')]).toEqual(['Acme', 'Birch']);
      expect(file('n0')).toContain('about: "[[Acme]]"\n');
    });

    it('keeps them in a list of text, and in a default', async () => {
      await field({ field_type: 'reference', default_value: 'Cedar' });
      await make('n0', '[[Acme]]');
      expect((await change('list', { list_item_type: 'string', confirm: true })).ok).toBe(true);
      expect(await value('n0')).toEqual(['[[Acme]]']);
      expect(file('n0')).toContain('  - "[[Acme]]"\n');
      expect(await defaultOf()).toEqual(['[[Cedar]]']);
    });

    it('still gives another type the bare name', async () => {
      await field({ field_type: 'reference' });
      await make('n0', '[[Acme]]');
      expect((await change('enum', { enum_values: ['Acme'] })).data).toMatchObject({ coercible: [{ new_value: 'Acme' }], uncoercible: [] });
    });
  });

  /** What a list holds is part of its type (#1113). */
  describe('of the items of a list', () => {
    const items = (to: string, more: Record<string, unknown> = {}): Promise<Reply> => call('update-global-field', { name: 'about', list_item_type: to, ...more });

    it('is previewed first, and writes nothing until confirmed', async () => {
      await field({ field_type: 'list', list_item_type: 'reference', default_value: ['Cedar'] });
      await make('n0', ['[[Acme]]', '[[Birch]]']);
      expect((await items('string')).data).toMatchObject({
        preview: true, affected_nodes: 1, uncoercible: [],
        coercible: [{ old_value: ['Acme', 'Birch'], new_value: ['[[Acme]]', '[[Birch]]'] }],
        defaults: { coercible: [{ type: null, old_value: ['Cedar'], new_value: ['[[Cedar]]'] }], uncoercible: [] },
      });
      expect((await done('describe-global-field', { name: 'about' })).list_item_type).toBe('reference');
      expect(await value('n0')).toEqual(['Acme', 'Birch']);
    });

    it('from links to text keeps the brackets, through a later edit and back', async () => {
      await field({ field_type: 'list', list_item_type: 'reference' });
      await make('n0', ['[[Acme]]']);
      typed('n1', '\n  - "[[Birch]]"\n  - "[[Cedar]]"');
      const { data } = await items('string', { confirm: true });
      expect(data).toMatchObject({ applied: true, affected_nodes: 2 });
      expect(await value('n0')).toEqual(['[[Acme]]']);
      for (const title of ['n0', 'n1']) await done('update-node', { title, set_body: 'More.' });
      expect(file('n0')).toContain('  - "[[Acme]]"\n');
      expect(file('n1')).toContain('  - "[[Birch]]"\n  - "[[Cedar]]"\n');
      expect((await items('reference', { confirm: true })).ok).toBe(true);
      expect([await value('n0'), await value('n1')]).toEqual([['Acme'], ['Birch', 'Cedar']]);
      expect(file('n0')).toContain('  - "[[Acme]]"\n');
    });

    it('is undone with its values and defaults', async () => {
      await field({ field_type: 'list', list_item_type: 'reference', default_value: ['Cedar'] }, { default_value: ['Elder'], default_value_overridden: true });
      await make('n0', ['[[Acme]]']);
      const before = file('n0');
      const { data } = await items('string', { confirm: true });
      expect([await defaultOf(), ownDefault()]).toEqual([['[[Cedar]]'], ['[[Elder]]']]);
      await done('undo-operations', { operation_ids: [data.operation_id], dry_run: false });
      expect([await value('n0'), await defaultOf(), ownDefault()]).toEqual([['Acme'], ['Cedar'], ['Elder']]);
      expect(file('n0')).toBe(before);
    });

    it('from text to links refuses a list with a text that is not one link', async () => {
      await field({ field_type: 'list', list_item_type: 'string' });
      await make('n0', ['Acme', '[[Birch]]']);
      typed('n1', '\n  - Acme\n  - see [[Birch]]');
      expect((await items('reference')).data).toMatchObject({ coercible: [{ new_value: ['Acme', 'Birch'] }], uncoercible: [{ reason: expect.stringContaining('see [[Birch]]') }] });
      expect((await items('reference', { confirm: true })).error.code).toBe('CONFIRMATION_REQUIRED');
      expect((await items('reference', { confirm: true, discard_uncoercible: true })).ok).toBe(true);
      expect(file('n0')).toContain('  - "[[Acme]]"\n  - "[[Birch]]"\n');
      expect(await value('n1')).toBeUndefined();
    });

    it('converts items of other types, writes the files, and names what cannot be', async () => {
      await field({ field_type: 'list', list_item_type: 'string' });
      await make('n0', ['5', '7']);
      await make('n1', ['5', 'soon']);
      await make('n2', []);
      const { data } = await items('number');
      expect(data.uncoercible).toEqual([expect.objectContaining({ value: ['5', 'soon'], reason: expect.stringContaining('soon') })]);
      expect((await items('number', { confirm: true, discard_uncoercible: true })).data).toMatchObject({ applied: true, nodes_rerendered: expect.any(Number) });
      expect([await value('n0'), await value('n2')]).toEqual([[5, 7], []]);
      expect(file('n0')).toContain('  - 5\n  - 7\n');
    });

    it('needs no confirming when it is the type the list has', async () => {
      await field({ field_type: 'list', list_item_type: 'string' });
      expect((await items('string', { description: 'Same.' })).data).toMatchObject({ preview: false });
    });

    it('cannot be lists', async () => {
      await field({ field_type: 'list', list_item_type: 'string' });
      expect((await items('list')).error).toMatchObject({ code: 'INVALID_PARAMS', message: expect.stringContaining('Nested lists') });
    });
  });

  it.each([['the field', { field_type: 'date' }], ['its items', { list_item_type: 'date' }]])('of %s takes the other settings given with it', async (_what, to) => {
    await field({ field_type: 'list', list_item_type: 'string' });
    await done('update-global-field', { name: 'about', ...to, confirm: true, description: 'When.', required: true, overrides_allowed: { required: true, enum_values: false } });
    expect(await done('describe-global-field', { name: 'about' })).toMatchObject({ description: 'When.', required: true, overrides_allowed: { required: true, enum_values: false, default_value: true } });
  });
});
