import { createRef, useState, type RefObject } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EditorView } from '@codemirror/view';
import { startCompletion } from '@codemirror/autocomplete';
import type { TypedLine } from '@vault/client-core/lines';
import { engine, ToolError } from '../src/lib/server.js';
import { dismiss, useToasts } from '../src/lib/toasts.js';
import { VaultProvider } from '../src/lib/vault.js';
import { chips } from '../src/lib/chips.js';
import { MarkdownEditor } from '../src/note/editor.js';
import { GiveType } from '../src/note/give-type.js';

type Args = Record<string, unknown>;
// jsdom has the element without its methods.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };

Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;

const SOURCE = { id: 'n1', title: 'Plan', path: 'Notes/Plan.md' };
/** A field as `describe-schema` gives it. */
const field = (name: string, type: string, more: Args = {}) => ({ name, type, required: false, enum_values: null, reference_target: null, list_item_type: null, default_value: null, global_field: { required: false }, ...more });
const FIELDS: Record<string, unknown[]> = {
  meeting: [field('project', 'reference', { reference_target: 'project' }), field('tags', 'list', { list_item_type: 'string' })],
  project: [field('status', 'enum', { enum_values: ['active', 'done'], default_value: 'active' })],
  task: [field('status', 'enum', { enum_values: ['open', 'done'], default_value: 'open' }), field('owner', 'string', { required: true, required_override: true })],
};
const NODES: Record<string, { id: string; title: string; types: string[]; version: number; fields: Args; written_fields?: Args }> = { Acme: { id: 'a1', title: 'Acme', types: ['company'], version: 7, fields: {} } };
let sent: Array<[string, Args]>;
let refuse: ToolError | null;
/** What a node of this name was made as, unless another has the name. */
let made: string | null;
const writes = () => sent.filter(([tool, args]) => ['create-node', 'update-node', 'create-schema', 'undo-operations'].includes(tool) && args['dry_run'] !== true);

function answer(tool: string, args: Args): unknown {
  sent.push([tool, args]);
  switch (tool) {
    case 'list-schemas': return ['meeting', 'project'].map((name) => ({ name, display_name: null, node_count: 1, has_schema: true, claim_count: 1, default_directory: null }));
    case 'describe-schema': return { name: args['name'], display_name: args['name'] === 'meeting' ? 'Meeting' : null, icon: null, metadata: null, fields: FIELDS[args['name'] as string] ?? [] };
    case 'query-nodes': return { nodes: args['links'] ? (args['links'] as string[]).flatMap((link) => NODES[link] ?? []) : [], total: 0, link_targets: ((args['links'] ?? []) as string[]).map((link) => ({ link, node_id: NODES[link]?.id ?? (link === made ? 'new' : null) })) };
    case 'create-node': if (refuse) throw refuse; made = args['title'] as string; return { node_id: 'new', title: args['title'], file_path: `Meetings/${args['title'] as string}.md`, operation_id: 'op1' };
    case 'update-node': return { operation_id: 'op2' };
    case 'undo-operations': return { operations: [{ operation_id: 'op1', node_count: 1, schema_count: 0, global_field_count: 0 }], conflicts: [] };
    case 'create-schema': return { operation_id: 'op3' };
    default: return {};
  }
}

beforeEach(() => {
  sent = []; refuse = null; made = null;
  vi.spyOn(engine, 'run').mockImplementation(async (tool: string, args: object = {}) => ({ data: answer(tool, args as Args) as never, warnings: [] }));
  vi.spyOn(engine, 'call').mockImplementation(async ({ name, arguments: args = {} }) => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data: answer(name, args) }) }] }) as never);
});
afterEach(() => { cleanup(); chips.forget(); vi.restoreAllMocks(); });

let toasts: ReturnType<typeof useToasts>;
/** The editor with the dialog beside it, as on the page. */
function Page({ handle }: { handle: RefObject<EditorView | null> }) {
  const [typed, setTyped] = useState<TypedLine | null>(null);
  toasts = useToasts();
  return <>
    <MarkdownEditor id={SOURCE.id} path={SOURCE.path} text="" plain={false} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}}
      types={{ offered: [{ name: 'meeting', label: 'Meeting' }, { name: 'project', label: 'Project' }, { name: 'task', label: 'Task' }], onPick: setTyped }} />
    {typed && <GiveType line={typed} source={SOURCE} onClose={() => setTyped(null)} />}
  </>;
}
async function write(marked: string): Promise<{ view: EditorView; text: () => string; pick: (label: string | RegExp) => Promise<void> }> {
  for (const toast of toasts ?? []) dismiss(toast.id);
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] } as never}><Page handle={handle} /></VaultProvider>);
  const view = handle.current!, at = marked.indexOf('|');
  act(() => { view.focus(); view.dispatch({ changes: { from: 0, insert: marked.replace('|', '') }, selection: { anchor: at } }); startCompletion(view); });
  const pick = async (label: string | RegExp): Promise<void> => {
    const option = await waitFor(() => { const found = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find((one) => (typeof label === 'string' ? one.textContent === label : label.test(one.textContent!))); expect(found).toBeTruthy(); return found!; });
    await act(async () => { fireEvent.mouseDown(option); });
  };
  return { view, text: () => view.state.doc.toString(), pick };
}
const press = async (name: string) => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name })); }); };

it('makes a node of the line and what is under it, and leaves a link (#1030)', async () => {
  const { text, pick } = await write('- a\n- Kickoff with Acme #tags-later #mee|\n  - Agenda\n- b');
  await pick('Meeting');
  expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Title' })).value).toBe('Kickoff with Acme');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Text' }).value).toBe('- Agenda');
  // Nothing is made or changed before it is confirmed.
  expect(writes()).toEqual([]);
  expect(text()).toContain('#mee');
  await press('Create node');
  await waitFor(() => expect(text()).toBe('- a\n- [[Kickoff with Acme]]\n- b'));
  const [[tool, args]] = writes() as [[string, Args]];
  expect(tool).toBe('create-node');
  expect(args).toMatchObject({ title: 'Kickoff with Acme', types: ['meeting'], body: '- Agenda', fields: { tags: ['tags-later'] } });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('sends the text with the indent its first line has', async () => {
  const { pick } = await write('- Kickoff #mee|');
  await pick('Meeting');
  fireEvent.change(await screen.findByRole('textbox', { name: 'Text' }), { target: { value: '\n    code\n      more\n\n' } });
  await press('Create node');
  await waitFor(() => expect(writes()[0]?.[1]['body']).toBe('    code\n      more'));
});

it('gives the text back before it undoes the node', async () => {
  const { text, pick } = await write('- Kickoff #mee|\n  - Agenda');
  await pick('Meeting');
  await press('Create node');
  await waitFor(() => expect(text()).toBe('- [[Kickoff]]'));
  await act(async () => { await toasts.at(-1)!.undo!(); });
  expect(text()).toBe('- Kickoff\n  - Agenda');
  expect(writes().at(-1)).toEqual(['undo-operations', { operation_ids: ['op1'], dry_run: false }]);
});

it('keeps the node when its link is gone, so that no text is lost', async () => {
  const { view, text, pick } = await write('- Kickoff #mee|\n  - Agenda');
  await pick('Meeting');
  await press('Create node');
  await waitFor(() => expect(text()).toBe('- [[Kickoff]]'));
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length } }));
  await expect(toasts.at(-1)!.undo!()).rejects.toThrow(/was kept/);
  expect(writes().map(([tool]) => tool)).toEqual(['create-node']);
});

it('leaves the text alone when it is cancelled, or when the Engine refuses', async () => {
  const before = '- Kickoff #mee|\n  - Agenda';
  const { text, pick } = await write(before);
  await pick('Meeting');
  refuse = new ToolError('VALIDATION_FAILED', 'File path "Meetings/Kickoff.md" already exists');
  await press('Create node');
  expect((await screen.findByRole('alert')).textContent).toMatch(/There is a node named “Kickoff” already/);
  await press('Cancel');
  expect(text()).toBe(before.replace('|', ''));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('asks before it drops what was changed in the form', async () => {
  const { text, pick } = await write('- Kickoff #mee|');
  await pick('Meeting');
  fireEvent.change(await screen.findByRole('textbox', { name: 'Title' }), { target: { value: 'Kickoff with Acme' } });
  await press('Close');
  await screen.findByRole('alertdialog', { name: 'Discard changes?' });
  await press('Keep editing');
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' }).value).toBe('Kickoff with Acme');
  await press('Cancel');
  await press('Discard');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(writes()).toEqual([]);
  expect(text()).toBe('- Kickoff #mee');
});

it('gives the type to the node a line links to, and leaves the bullets where they are', async () => {
  const { text, pick } = await write('- [[Acme]] #pro|\n  - Terms');
  await pick('Project');
  await screen.findByRole('heading', { name: 'Give “Acme” the type project' });
  expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
  await press('Give the type');
  await waitFor(() => expect(text()).toBe('- [[Acme]]\n  - Terms'));
  expect(writes()).toEqual([['update-node', { node_id: 'a1', add_types: ['project'], set_fields: { status: 'active' }, expected_version: 7, dry_run: false }]]);
});

it('asks for what the type requires, and takes the checkbox off a line whose node becomes a task until that is undone', async () => {
  const { text, pick } = await write('- [ ] [[Acme]] #tas|\n  - Terms');
  await pick('Task');
  await press('Give the type');
  expect((await screen.findByRole('alert')).textContent).toBe('Owner needs a value.');
  expect(writes()).toEqual([]);
  fireEvent.change(screen.getByRole('textbox', { name: 'Owner' }), { target: { value: 'Avery' } });
  await press('Give the type');
  await waitFor(() => expect(text()).toBe('- [[Acme]]\n  - Terms'));
  expect(writes()[0]![1]).toMatchObject({ add_types: ['task'], set_fields: { status: 'open', owner: 'Avery' } });
  await act(async () => { await toasts.at(-1)!.undo!(); });
  expect(text()).toBe('- [ ] [[Acme]]\n  - Terms');
});

it('keeps the links in a text the node has already, when that text is changed and when it is not', async () => {
  NODES['Birch'] = { id: 'b1', title: 'Birch', types: ['company'], version: 2, fields: { owner: 'Avery or Sam Holt' }, written_fields: { owner: 'Avery or [[Sam Holt]]' } };
  const give = async (change?: string) => {
    const { pick } = await write('- [[Birch]] #tas|');
    await pick('Task');
    const owner = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Owner' });
    expect(owner.value).toBe('Avery or [[Sam Holt]]');
    if (change) fireEvent.change(owner, { target: { value: change } });
    await press('Give the type');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    cleanup();
  };
  await give();
  await give('[[Sam Holt]]');
  expect(writes().map(([, args]) => args['set_fields'])).toEqual([{ status: 'open' }, { status: 'open', owner: '[[Sam Holt]]' }]);
  delete NODES['Birch'];
});

it('makes the node a link names when there is none yet', async () => {
  const { text, pick } = await write('- [[Northwind]] #pro|\n  - Terms');
  await pick('Project');
  expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Title' })).value).toBe('Northwind');
  await press('Create node');
  await waitFor(() => expect(text()).toBe('- [[Northwind]]'));
  expect(writes()[0]![1]).toMatchObject({ title: 'Northwind', types: ['project'], body: '- Terms' });
});

it('keeps a link to a heading here leading here when another node has the title', async () => {
  NODES['Plan'] = { id: 'other', title: 'Plan', types: [], version: 1, fields: {} };
  const { pick } = await write('- Kickoff #mee|\n  - See [[#Terms]]');
  await pick('Meeting');
  expect((await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Text' })).value).toBe('- See [[Notes/Plan#Terms]]');
  delete NODES['Plan'];
});

it('links by the path when the title leads to another node', async () => {
  NODES['Kickoff'] = { id: 'other', title: 'Kickoff', types: [], version: 1, fields: {} };
  const { text, pick } = await write('- Kickoff #mee|');
  await pick('Meeting');
  await press('Create node');
  await waitFor(() => expect(text()).toBe('- [[Meetings/Kickoff]]'));
  delete NODES['Kickoff'];
});

it('makes a type nobody has yet first', async () => {
  const { text, pick } = await write('- Soup #recipe|');
  await pick(/^Create type/);
  expect((await screen.findByPlaceholderText<HTMLInputElement>('recipe')).value).toBe('recipe');
  await press('Add type');
  await screen.findByRole('heading', { name: 'New recipe' });
  await press('Create node');
  await waitFor(() => expect(text()).toBe('- [[Soup]]'));
  expect(writes().map(([tool, args]) => [tool, args['name'] ?? args['types']])).toEqual([['create-schema', 'recipe'], ['create-node', ['recipe']]]);
});

it('leaves Enter a new line after a word that is no type', async () => {
  const { view, text } = await write('Soup #recipe|');
  await waitFor(() => expect(document.querySelector('.cm-tooltip-autocomplete li')?.textContent).toMatch(/^#recipe/));
  // The menu takes no key in its first moment.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
  fireEvent.keyDown(view.contentDOM, { key: 'Enter', code: 'Enter', keyCode: 13 });
  expect(text()).toBe('Soup #recipe\n');
  expect(screen.queryByRole('dialog')).toBeNull();
});
