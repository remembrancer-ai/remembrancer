import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VizClientProvider } from '@vault/viz-ui';
import { setCurrentNote } from '../src/lib/current-note.js';
import { go } from '../src/lib/router.js';
import { engine } from '../src/lib/server.js';
import { NewNote } from '../src/note/dialogs.js';
import { EditFields } from '../src/ui/chip-menu.js';

type Args = Record<string, unknown>;
// jsdom has the element without its methods.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };

const field = (name: string, target: string, more: Args = {}) => ({ name, type: 'list', list_item_type: 'reference', reference_target: target, required: false, enum_values: null, default_value: null, ui: null, global_field: { required: false }, ...more });
const FIELDS: Record<string, unknown[]> = { task: [field('project', 'project'), field('blocked_by', 'task')], meeting: [field('project', 'project', { type: 'reference', list_item_type: null })], project: [] };
const NODES = [
  { id: 'p1', title: 'Kitchen remodel', types: ['project'], file_path: 'Projects/Kitchen remodel.md', version: 1, fields: {} },
  { id: 'p2', title: 'Garden', types: ['project'], file_path: 'Projects/Garden.md', version: 1, fields: {} },
  { id: 't1', title: 'Measure the sink', types: ['task'], file_path: 'Tasks/Measure the sink.md', version: 1, fields: { project: ['[[Kitchen remodel]]'] } },
  { id: 'm1', title: 'Kickoff', types: ['meeting'], file_path: 'Meetings/Kickoff.md', version: 1, fields: {} },
];
let made: Args[];
function answer(tool: string, args: Args): unknown {
  switch (tool) {
    case 'list-schemas': return Object.keys(FIELDS).map((name) => ({ name, display_name: null, node_count: 1, has_schema: true, claim_count: 1, default_directory: null }));
    case 'describe-schema': return { name: args['name'], display_name: null, icon: null, metadata: null, fields: FIELDS[args['name'] as string] ?? [] };
    case 'get-node': return { ...NODES.find(({ id }) => id === args['node_id']), relationships: { incoming: {}, outgoing: {} } };
    case 'query-nodes': {
      const links = args['links'] as string[] | undefined, ids = args['node_ids'] as string[] | undefined, types = args['types'] as string[] | undefined;
      const nodes = NODES.filter((node) => (links ? links.includes(node.title) : ids ? ids.includes(node.id) : !types || types.every((type) => node.types.includes(type))));
      return { nodes: nodes.sort((a, b) => a.title.localeCompare(b.title)), total: nodes.length, link_targets: (links ?? []).map((link) => ({ link, node_id: NODES.find(({ title }) => title === link)?.id ?? null })) };
    }
    case 'create-node': made.push(args); return { node_id: 'new', operation_id: 'op1' };
    default: return {};
  }
}
beforeEach(() => {
  made = [];
  vi.spyOn(engine, 'run').mockImplementation(async (tool: string, args: object = {}) => ({ data: answer(tool, args as Args) as never, warnings: [] }));
  vi.spyOn(engine, 'call').mockImplementation(async ({ name, arguments: args = {} }) => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data: answer(name, args) }) }] }) as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); setCurrentNote(null); });

/** The page of a node, with this node as the one last opened. */
const at = (id: string, page = `/app/note/${id}`): void => {
  const node = NODES.find((one) => one.id === id)!;
  act(() => { go(page); setCurrentNote({ id, title: node.title, path: node.file_path }); });
};
const newTask = () => { const onCreated = vi.fn(); render(<NewNote task="task" onClose={() => {}} onCreated={onCreated} />); return onCreated; };
const create = async (): Promise<Args> => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Buy tiles' } });
  fireEvent.click(screen.getByRole('button', { name: /^Create/ }));
  await waitFor(() => expect(made).toHaveLength(1));
  return made[0]!;
};

it('gives a new task the project that is open (#1060)', async () => {
  at('p1');
  newTask();
  await screen.findByRole('button', { name: 'Remove Kitchen remodel' });
  expect(await create()).toMatchObject({ title: 'Buy tiles', types: ['task'], fields: { project: ['[[Kitchen remodel]]'] } });
});

it('gives it the project of the task that is open, and leaves it out once it is cleared', async () => {
  at('t1');
  newTask();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Kitchen remodel' }));
  expect(screen.queryByText('Blocked by')).toBeNull();
  expect(await create()).toEqual({ title: 'Buy tiles', types: ['task'], dry_run: false });
});

it('writes a field that holds one link as one, and another where it was changed', async () => {
  at('p1');
  render(<NewNote type="meeting" onClose={() => {}} onCreated={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Kitchen remodel' }));
  const box = screen.getByRole('combobox', { name: 'Project' });
  fireEvent.focus(box);
  fireEvent.mouseDown(await screen.findByRole('option', { name: /Garden/ }));
  expect(await create()).toMatchObject({ types: ['meeting'], fields: { project: '[[Garden]]' } });
});

it('guesses for a link to nothing yet from the node it was in, and for no other page', async () => {
  at('p1', '/app/note?title=Buy%20tiles');
  newTask();
  await screen.findByRole('button', { name: 'Remove Kitchen remodel' });
  cleanup();
  for (const page of ['/app/boards', '/app/note']) {
    at('p1', page);
    newTask();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    cleanup();
  }
});

it('offers the open project first when the fields of another node are edited, and fills nothing in', async () => {
  at('p1');
  render(<VizClientProvider call={engine.call}><EditFields id="m1" title="Kickoff" onClose={() => {}} /></VizClientProvider>);
  const value = await screen.findByRole('button', { name: 'Edit project' });
  expect(value.textContent).toBe('Empty');
  fireEvent.click(value);
  const dialog = screen.getByRole('dialog');
  await waitFor(() => expect([...dialog.querySelectorAll('.ref-autocomplete-title')].map((row) => row.textContent)).toEqual(['Kitchen remodel', 'Garden']));
  expect(within(dialog).queryByText(/Save/)).toBeNull();
});
