import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { engine } from '../src/lib/server.js';
import { useToasts } from '../src/lib/toasts.js';
import { VaultProvider } from '../src/lib/vault.js';
import { FieldPage } from '../src/schema/field-page.js';
import { TypePage } from '../src/schema/type-page.js';
import { choose } from '../../chat-ui/test/choose.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const NOTHING = { affected_nodes: 0, moved: 0, joined: 0, already_there: 0, empty: 0, also_written: 0, left_alone: 0, differing: { count: 0, nodes: [] }, uncoercible: { count: 0, nodes: [] }, preview: [], types: [], stops_working: [], old_name_used_by: { boards: [], vault_map: [] } };
const node = (title: string, from: unknown, to: unknown) => ({ node_id: title, title, from, to });

/** A type with leftover fields, the shared fields, and what a merge would do. */
function vault({ leftovers = [], fields, merge }: { leftovers?: string[]; fields: string[]; merge: object }): object[] {
  const calls: object[] = [];
  vi.spyOn(engine, 'run').mockImplementation(async (name, given) => {
    const args = (given ?? {}) as { name?: string; dry_run?: boolean };
    const reply = (data: unknown) => ({ data: data as never, warnings: [] });
    switch (name) {
      case 'describe-schema': return reply({ name: 'meeting', fields: [], node_count: 9, default_directory: null, filename_template: null, field_coverage: {}, orphan_field_names: leftovers.map((field) => ({ field, count: 3 })), relationship_views: { state: 'none', relations: [], rollups: [] }, relationship_views_hash: 'h' });
      case 'list-global-fields': return reply(fields.map((field) => ({ name: field })));
      case 'describe-global-field': return reply({ name: args.name, field_type: args.name === 'people involved' ? 'list' : 'string', list_item_type: args.name === 'people involved' ? 'reference' : null, description: null, enum_values: null, enum_groups: null, claimed_by_types: [], node_count: 3, orphan_count: 0, required: false, default_value: null, reference_target: null, overrides_allowed: {} });
      case 'list-field-values': return reply({ values: [], total_nodes: 0, total_distinct: 0 });
      case 'get-settings': return reply({ settingsDir: 'Settings', attachmentDir: '', typeKey: 'types', domains: {} });
      case 'rename-global-field': calls.push(args); return reply({ ...NOTHING, ...merge, ...(args.dry_run === false ? { operation_id: 'merged' } : {}) });
      default: return reply([]);
    }
  });
  return calls;
}
function Toasts() { return <>{useToasts().map((toast) => <p key={toast.id} role="note">{toast.text}{toast.undo && ' Undo'}</p>)}</>; }
const show = (page: React.ReactNode) => render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}>{page}<Toasts /></VaultProvider>);
const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name, hidden: true }) as HTMLButtonElement;
const press = (name: string): void => { fireEvent.click(button(name)); };
const text = (): string => document.querySelector('dialog')!.textContent!;

it('merges a leftover field into one the owner picks, after showing what goes where (#1013)', async () => {
  const calls = vault({ leftovers: ['attendees'], fields: ['due', 'people involved'], merge: {
    affected_nodes: 3, moved: 2, joined: 1, also_written: 2, preview: [node('Review', ['Dana Whitfield'], ['Lee Ortiz', 'Dana Whitfield']), node('Kickoff', ['Lee Ortiz'], ['Lee Ortiz'])],
    old_name_used_by: { boards: [{ id: '1', name: 'This week' }], vault_map: ['peopleField'] },
  } });
  show(<TypePage name="meeting" onGone={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Merge into…' }));
  choose(await screen.findByLabelText('Merge into'), 'people involved');
  press('Next');
  expect(await screen.findByText('On 2 nodes the value moves to “people involved”.')).toBeTruthy();
  expect(text()).toContain('each value becomes a link');
  expect(text()).toContain('Lee Ortiz, Dana Whitfield');
  expect(text()).toContain('2 more nodes have only “people involved”. It becomes a field of their type, so each value becomes a link.');
  expect(text()).toContain('The board “This week” and the vault map keep the old name until you change it there.');
  expect(calls).toEqual([{ old_name: 'attendees', new_name: 'people involved', merge: true, dry_run: true }]);
  press('Merge fields');
  await waitFor(() => expect(screen.getAllByRole('note').map((toast) => toast.textContent)).toContain('attendees merged into people involved. Undo'));
  expect(calls[1]).toEqual({ old_name: 'attendees', new_name: 'people involved', merge: true, dry_run: false });
});

it('offers no merge for a leftover field that is a shared field of other types', async () => {
  vault({ leftovers: ['status'], fields: ['status', 'stage'], merge: {} });
  show(<TypePage name="meeting" onGone={() => {}} />);
  await waitFor(() => expect(button('Remove…').disabled).toBe(false));
  expect(screen.queryByRole('button', { name: 'Merge into…' })).toBeNull();
});

it('offers a merge when a field is renamed to a name in use, and removes a value that doesn’t fit only when told to', async () => {
  const calls = vault({ fields: ['state', 'stage'], merge: {
    affected_nodes: 4, moved: 1, uncoercible: { count: 1, nodes: [node('Odd', 'someday', null)] }, differing: { count: 2, nodes: [node('Late', 'open', 'closed'), node('Later', 'open', 'closed')] },
    types: [{ type: 'errand', had_both: false, dropped_settings: ['required'] }, { type: 'task', had_both: true, dropped_settings: [] }],
    stops_working: [{ type: 'project', saved: 'rollup', name: 'open_tasks', label: 'Open tasks', reason: '' }, { type: 'project', saved: 'relation', name: 'tasks', label: null, reason: '' }],
  } });
  const moved = vi.fn();
  show(<FieldPage name="state" onMoved={moved} onGone={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
  fireEvent.change(screen.getByLabelText('New name'), { target: { value: 'stage' } });
  expect(await screen.findByText('There is already a field with that name. Merge “state” into it?')).toBeTruthy();
  press('Merge into it…');
  expect(await screen.findByText(/^1 node has a value that doesn’t fit “stage”/)).toBeTruthy();
  expect(text()).toContain('2 nodes have a different value in each field. They keep the one in “stage”, and the one in “state” is removed:');
  expect(text()).toContain('keeps closed, loses open');
  expect(text()).toContain('errand gets “stage” in place of “state”.');
  expect(text()).toContain('task keeps “stage” and loses “state”.');
  expect(text()).toContain('errand’s own settings for “state” are lost: required.');
  expect(text()).toContain('The figure “Open tasks” of project stops working, because it can’t be worked out from “stage”.');
  expect(text()).not.toContain('“tasks”');
  expect(button('Merge fields').disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Remove the value that doesn’t fit'));
  press('Merge fields');
  await waitFor(() => expect(moved).toHaveBeenCalledWith('stage'));
  expect(calls.at(-1)).toEqual({ old_name: 'state', new_name: 'stage', merge: true, dry_run: false, discard_uncoercible: true });
});
