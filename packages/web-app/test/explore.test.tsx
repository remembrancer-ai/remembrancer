import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import { neighbours } from '../src/note/links.js';
import { engine } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import Explore, { queryText, viewFromAddress } from '../src/pages/explore.js';
import { useBoardPicker } from '../src/ui/board-picker.js';
import { choose } from '../../chat-ui/test/choose.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const VIEW = { kind: 'table', title: '', query: { types: ['task'], limit: 50 }, display_fields: ['status'] };

it('reads a view from its address, and nothing from a broken or foreign one', () => {
  expect(viewFromAddress(JSON.stringify(VIEW))).toMatchObject(VIEW);
  expect(viewFromAddress(null)).toBeNull();
  expect(viewFromAddress('{not json')).toBeNull();
  expect(viewFromAddress(JSON.stringify({ kind: 'stats', title: 'Overview' }))).toBeNull();
});

it('writes the query as a call an AI client can make', () => {
  const text = queryText(viewFromAddress(JSON.stringify(VIEW))!, DEFAULT_VIEW_VOCABULARY);
  expect(text.startsWith('query-nodes {')).toBe(true);
  expect(JSON.parse(text.slice('query-nodes '.length))).toMatchObject({ types: ['task'], limit: 50 });
});

it("asks for the vault's own fields, as the view does", () => {
  const calendar = viewFromAddress(JSON.stringify({ ...VIEW, kind: 'calendar', display_fields: [] }))!;
  expect(queryText(calendar, { ...DEFAULT_VIEW_VOCABULARY, dueField: 'deadline' })).toContain('"deadline"');
});

it('lists a note linked several ways, or both ways, once', () => {
  expect(neighbours({
    incoming: {
      'wiki-link': [{ source_id: 'a', source_title: 'Acme', context: 'with [[Dana Whitfield]]' }, { source_id: 'b', source_title: 'Northwind', context: 'asked [[Dana Whitfield]]' }],
      contact: [{ source_id: 'b', source_title: 'Northwind' }],
    },
    outgoing: {
      'wiki-link': [{ target_id: 'a', target_title: 'Clients/Acme', context: 'met [[Acme]]' }, { target_id: null, target_title: 'Not yet' }],
      company: [{ target_id: 'a', target_title: 'Acme' }],
    },
  })).toEqual([
    { id: 'a', title: 'Acme', from: [], to: ['company'], context: 'with [[Dana Whitfield]]' },
    { id: 'b', title: 'Northwind', from: ['contact'], to: null, context: 'asked [[Dana Whitfield]]' },
    { id: null, title: 'Not yet', from: null, to: [], context: '' },
  ]);
});

function Picker({ onChoice }: { onChoice: (choice: unknown) => void }) {
  const { choose, dialog } = useBoardPicker();
  const board = { id: 'b1', name: 'Studio week', updated_at: '' };
  return <><button onClick={() => void choose([board] as never).then(onChoice)}>Ask</button>{dialog}</>;
}

it('picks a board that exists, or names a new one', async () => {
  const onChoice = vi.fn();
  render(<Picker onChoice={onChoice} />);
  fireEvent.click(screen.getByText('Ask'));
  const name = await screen.findByLabelText('Board name');
  fireEvent.change(name, { target: { value: 'studio' } });
  fireEvent.submit(name);
  await waitFor(() => expect(onChoice).toHaveBeenCalledWith({ kind: 'existing', id: 'b1', name: 'Studio week' }));
  fireEvent.click(screen.getByText('Ask'));
  fireEvent.change(await screen.findByLabelText('Board name'), { target: { value: 'Garden' } });
  fireEvent.submit(screen.getByLabelText('Board name'));
  await waitFor(() => expect(onChoice).toHaveBeenLastCalledWith({ kind: 'new', name: 'Garden' }));
});

it('has one set of layouts and one New button, and Back returns to the last layout', async () => {
  vi.spyOn(engine, 'run').mockResolvedValue({ data: { domains: {} } as never, warnings: [] });
  vi.spyOn(engine, 'call').mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { nodes: [], total: 0, schemas: [] } }) }] } as never);
  history.replaceState(null, '', '/app/explore?type=task');
  render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><Explore /></VaultProvider>);
  const kinds = await screen.findAllByRole('button', { name: /^(Table|Kanban|List|Calendar)$/ });
  expect(kinds).toHaveLength(4);
  expect(screen.getAllByRole('button', { name: /^New/ }).map((button) => button.textContent)).toEqual(['New task']);
  const before = history.length;
  fireEvent.click(screen.getByRole('button', { name: 'Kanban' }));
  // A kanban groups by the vault's status field, which a table had no use for.
  await waitFor(() => expect(viewFromAddress(new URLSearchParams(location.search).get('view'))).toMatchObject({ kind: 'kanban', group_by: 'status', query: { types: ['task'] } }));
  expect(history.length).toBe(before + 1);
});

it('makes a node that belongs in the view it was made from', async () => {
  const made: object[] = [];
  vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
    if (name === 'create-node') made.push(args as object);
    const data = name === 'list-schemas' ? [{ name: 'task', has_schema: true }, { name: 'event', has_schema: true }] : name === 'create-node' ? { node_id: 'n9' } : { domains: {} };
    return { data: data as never, warnings: [] };
  });
  const schema = { name: 'task', display_name: null, fields: [{ name: 'status', type: 'enum', field_type: 'enum', required: false, enum_values: ['open', 'done'], global_field: 'status' }] };
  vi.spyOn(engine, 'call').mockImplementation(async ({ name }) => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data: name === 'describe-schema' ? schema : { nodes: [], total: 0, schemas: [] } }) }] }) as never);
  const view = { kind: 'table', title: '', query: { types: ['task'], fields: { status: { eq: 'open' } }, limit: 50 }, display_fields: ['status'] };
  history.replaceState(null, '', `/app/explore?view=${encodeURIComponent(JSON.stringify(view))}`);
  render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><Explore /></VaultProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'New task' }));
  expect(await screen.findByText('From this view’s filters: status open')).toBeTruthy();
  // Another type may have no such field.
  choose(screen.getByLabelText('Type'), 'event');
  expect(screen.queryByText(/From this view/)).toBeNull();
  choose(screen.getByLabelText('Type'), 'task');
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Call Dana' } });
  fireEvent.click(screen.getByText('Create node'));
  await waitFor(() => expect(made).toEqual([{ title: 'Call Dana', types: ['task'], fields: { status: 'open' }, dry_run: false }]));
});
