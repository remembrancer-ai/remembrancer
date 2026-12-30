import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { engine } from '../src/lib/server.js';
import { useToasts } from '../src/lib/toasts.js';
import { VaultProvider } from '../src/lib/vault.js';
import Explore, { viewFromAddress } from '../src/pages/explore.js';
import { ColumnFields } from '../src/ui/column-fields.js';
import { choose, optionsOf } from '../../chat-ui/test/choose.js';

const field = (name: string, type = 'string') => ({ name, type, required: false, default_value: null, ui: null });
let has: string[] = [];
const calls: object[] = [];
/** The vault: a type with the fields in `has`, and the tools the dialogs use. */
function answer(name: string, args: Record<string, unknown>): unknown {
  switch (name) {
    case 'describe-schema': return { name: args['name'], display_name: null, fields: has.map((one) => field(one)) };
    case 'query-nodes': return { nodes: [{ id: 'n1', title: 'Pay Northwind', file_path: 'Pay Northwind.md', types: ['errand'], version: 1, fields: { due: '2026-12-30', place: 'x', shelf: 'y' } }], total: 1 };
    case 'list-global-fields': return has.map((one) => ({ name: one, field_type: 'string', description: null }));
    case 'describe-global-field': return { name: args['name'], field_type: 'string', list_item_type: null, description: null, enum_values: null, enum_groups: null, claimed_by_types: ['errand'], node_count: 3, orphan_count: 0, required: false, default_value: null, reference_target: null };
    case 'rename-global-field': {
      calls.push(args);
      if (args['dry_run'] !== true) has = has.filter((one) => one !== args['new_name']).map((one) => (one === args['old_name'] ? args['new_name'] as string : one));
      return { operation_id: args['dry_run'] === true ? undefined : 'op', affected_nodes: 3, moved: 3, joined: 0, already_there: 0, empty: 0, also_written: 0, left_alone: 0, differing: { count: 0, nodes: [] }, uncoercible: { count: 0, nodes: [] }, preview: [], types: [], stops_working: [], old_name_used_by: { boards: [{ id: '1', name: 'This week' }], vault_map: [] } };
    }
    case 'undo-operations': {
      if (args['dry_run'] === false) has = ['due', 'place'];
      return { operations: [{ operation_id: 'op', node_count: 3, schema_count: 1, global_field_count: 1 }], conflicts: [] };
    }
    case 'get-settings': return { settingsDir: 'Settings', attachmentDir: '', typeKey: 'types', domains: {} };
    default: return [];
  }
}
const VIEW = { kind: 'table', title: '', query: { types: ['errand'], limit: 50, fields: { due: { exists: true } } }, display_fields: ['due', 'place', 'shelf', 'wiki_kind'] };
function Undo() { return <>{useToasts().map((toast) => toast.undo && <button key={toast.id} type="button" onClick={() => void toast.undo!()}>Undo: {toast.text}</button>)}</>; }
const shown = () => viewFromAddress(new URLSearchParams(location.search).get('view'))!;

beforeEach(() => {
  has = ['due', 'place'];
  calls.length = 0;
  vi.spyOn(engine, 'call').mockImplementation(async ({ name, arguments: args }) => {
    const reply = { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: answer(name, (args ?? {}) as Record<string, unknown>), warnings: [] }) }] };
    for (const listener of [...engine.answered]) listener(name, {});
    return reply as never;
  });
  history.replaceState(null, '', `/app/explore?view=${encodeURIComponent(JSON.stringify(VIEW))}`);
  render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><ColumnFields><Explore /></ColumnFields><Undo /></VaultProvider>);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const menu = async (column: string): Promise<HTMLElement> => {
  fireEvent.click(await screen.findByRole('button', { name: `${column} column menu` }));
  return screen.getByRole('menu', { name: `${column} column` });
};
const press = async (name: string): Promise<void> => { fireEvent.click(await screen.findByRole('button', { name, hidden: true })); };
const heads = () => [...document.querySelectorAll('th .vth-label')].map((label) => label.textContent);

it('renames a field from its column, and the view shows the new name with its filter', async () => {
  fireEvent.click(within(await menu('due')).getByText('Rename the field…'));
  fireEvent.change(await screen.findByLabelText('New name'), { target: { value: 'deadline' } });
  await press('Next');
  expect(await screen.findByText('The vault map and boards keep the old name until you change it there. Only this view changes by itself.')).toBeTruthy();
  await press('Rename field');
  await waitFor(() => expect(heads()).toEqual(['Name', 'deadline', 'place', 'shelf', 'wiki_kind']));
  expect(calls).toEqual([{ old_name: 'due', new_name: 'deadline' }]);
  expect(shown().query).toMatchObject({ fields: { deadline: { exists: true } } });
  expect(document.querySelector('dialog')).toBeNull();
  // The type's fields were read again: the column can be filtered by under its new name.
  await waitFor(async () => expect(within(screen.queryByRole('menu') ?? await menu('deadline')).queryByText('Filter by this field…')).toBeTruthy());
  await press('Undo: “due” is now “deadline”.');
  await waitFor(() => expect(heads()).toEqual(['Name', 'due', 'place', 'shelf', 'wiki_kind']));
  expect(shown().query).toMatchObject({ fields: { due: { exists: true } } });
});

it('merges a field into one the view shows already, which is then shown once', async () => {
  fireEvent.click(within(await menu('due')).getByText('Merge it into another field…'));
  const into = await screen.findByLabelText('Merge into');
  // Not into itself.
  expect(optionsOf(into).map((option) => option.value)).toEqual(['place']);
  choose(into, 'place');
  await press('Next');
  expect(await screen.findByText('The board “This week” keeps the old name until you change it there. Only this view changes by itself.')).toBeTruthy();
  await press('Merge fields');
  await waitFor(() => expect(heads()).toEqual(['Name', 'place', 'shelf', 'wiki_kind']));
  await press('Undo: due merged into place.');
  await waitFor(() => expect(heads()).toEqual(['Name', 'due', 'place', 'shelf', 'wiki_kind']));
});

it('offers a merge for a column of a field that was never set up, and nothing for one of Remembrancer’s own', async () => {
  fireEvent.click(within(await menu('shelf')).getByText('Rename the field…'));
  expect(await screen.findByText(/it isn’t one of your fields, so it can’t be renamed/)).toBeTruthy();
  await press('Merge into a field…');
  expect(optionsOf(await screen.findByLabelText('Merge into')).map((option) => option.value)).toEqual(['due', 'place']);
  await press('Cancel');
  expect(within(await menu('wiki_kind')).queryByText('In every node')).toBeNull();
});
