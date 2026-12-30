import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DEFAULT_VIEW_VOCABULARY, noteTypesByName, RefValue, TaskChipProvider, VizClientProvider } from '@vault/viz-ui';
import { AGAIN_MS, chips } from '../src/lib/chips.js';
import { dataChanged, forgetAnswers } from '../src/lib/data.js';
import { engine, ToolError } from '../src/lib/server.js';
import { dismiss, useToasts } from '../src/lib/toasts.js';
import { Links } from '../src/note/links.js';
import type { FullNote } from '../src/note/note.js';
import { ReadNote } from '../src/note/read.js';
import { ChipMenu } from '../src/ui/chip-menu.js';

interface Task { title: string; types: string[]; version: number; fields: Record<string, unknown> }
let vault: Record<string, Task>;
let asked: Array<{ tool: string; args: Record<string, unknown> }>;
/** What an update does instead, once. */
let instead: (() => void) | null;
let hold: Promise<void> | null;

const byName = (link: string): string | null => Object.keys(vault).find((id) => vault[id]!.title === link.split('#')[0]) ?? null;
async function answer(tool: string, args: Record<string, unknown>): Promise<unknown> {
  asked.push({ tool, args });
  const row = (id: string) => ({ id, ...structuredClone(vault[id]!), content_hash: `h${vault[id]!.version}` });
  if (tool === 'query-nodes' && args.links) {
    const targets = (args.links as string[]).map((link) => ({ link, node_id: byName(link) }));
    const nodes = [...new Set(targets.flatMap((target) => target.node_id ?? []))].map(row);
    if (hold) await hold;
    return { nodes, link_targets: targets };
  }
  if (tool === 'query-nodes' && !args.select) return {};
  if (tool === 'query-nodes') return { nodes: (args.node_ids as string[]).filter((id) => vault[id]).map(row) };
  if (tool === 'describe-schema') return { fields: [{ name: 'priority', type: 'enum', enum_values: ['high', 'low'] }] };
  if (tool === 'list-field-values') return { values: [{ value: 'waiting', count: 1 }, { value: 'open', count: 4 }] };
  if (tool === 'update-node') {
    if (instead) { const act = instead; instead = null; act(); }
    const node = vault[args.node_id as string]!;
    if (args.expected_version !== node.version) throw new ToolError('STALE_NODE', 'was modified');
    Object.assign(node.fields, args.set_fields); node.version++;
    return { operation_id: 'op1' };
  }
  if (tool === 'get-node') { const node = row(args.node_id as string); return { ...node, file_path: 'P.md', body: '', relationships: { outgoing: {}, incoming: {} }, fields: Object.fromEntries(Object.entries(node.fields).map(([name, value]) => [name, { value }])) }; }
  return {};
}
/** Two types with a schema, and one whose pages the Engine writes. */
const field = (name: string, type: string, more: object = {}) => ({ name, type, required: false, default_value: null, ...more });
const SCHEMAS: Record<string, object> = {
  project: { display_name: 'Project', icon: '▣', metadata: null, fields: [
    field('owner', 'reference', { reference_target: 'person' }), field('status', 'enum', { enum_values: ['active', 'on-hold', 'done'], required: true }),
    field('start', 'date'), field('billable', 'boolean'), field('areas', 'list', { list_item_type: 'enum', enum_values: ['store', 'web'] }),
  ] },
  wiki: { display_name: 'Wiki', icon: null, metadata: { engine_managed: true }, fields: [field('status', 'enum', { enum_values: ['a'] })] },
};
const TYPES = noteTypesByName([{ name: 'project', label: 'Project', icon: '▣' }, { name: 'wiki', label: 'Wiki', icon: null }]);
const updates = () => asked.filter(({ tool }) => tool === 'update-node').map(({ args }) => args);
const reads = () => asked.filter(({ args }) => args.links).map(({ args }) => args.links);

let said: Array<{ id: number; text: string }> = [];
function Said() { said = [...useToasts()]; return null; }

let stop: () => void;
beforeEach(() => {
  vault = {
    t1: { title: 'Order paint', types: ['task'], version: 3, fields: { status: 'open', priority: 'high', due: '2020-01-02', blocked_by: ['[[Pick a color]]'] } },
    t2: { title: 'Pick a color', types: ['task'], version: 1, fields: { status: 'open' } },
    p1: { title: 'Dana Whitfield', types: ['person'], version: 1, fields: {} },
  };
  asked = []; instead = null; hold = null;
  vi.spyOn(engine, 'run').mockImplementation(async (tool: string, args: object = {}) => ({ data: await answer(tool, args as Record<string, unknown>) as never, warnings: [] }));
  vi.spyOn(engine, 'call').mockImplementation(async ({ name, arguments: args }) => {
    const found = name === 'describe-schema' ? SCHEMAS[args!.name as string] : { schemas: [] };
    return { content: [{ type: 'text', text: JSON.stringify(found ? { ok: true, data: found } : { ok: false, error: { code: 'NOT_FOUND', message: 'no' } }) }] };
  });
  chips.useTypes(new Map());
  chips.use({ vocabulary: { ...DEFAULT_VIEW_VOCABULARY, taskBlockedByField: 'blocked_by' }, timeZone: 'UTC', wikiType: 'wiki', typeKey: 'types' });
  stop = chips.follow();
});
afterEach(() => { cleanup(); stop(); chips.forget(); for (const toast of said) dismiss(toast.id); forgetAnswers(); vi.useRealTimers(); vi.restoreAllMocks(); });

const page = (text: string, onOpen = vi.fn()) => render(
  <TaskChipProvider source={chips}><ReadNote text={text} path="Notes/A.md" onOpen={onOpen} /><RefValue raw={['Order paint']} isRef onOpenPreview={onOpen} /><ChipMenu /><Said /></TaskChipProvider>,
);
const box = (name: string) => screen.findAllByRole('checkbox', { name });

it('draws the links to tasks as chips, and leaves the others links', async () => {
  page('See [[Order paint|the paint]] with [[Dana Whitfield]] and [[Nobody]].');
  const [chip] = await box('Mark the paint done');
  expect((chip as HTMLInputElement).checked).toBe(false);
  expect(screen.getAllByRole('img', { name: 'Priority high' })).toHaveLength(2);
  // What blocks it is read too.
  expect((await screen.findAllByText('blocked'))[0]!.title).toBe('Blocked by: Pick a color');
  expect(screen.getByRole('button', { name: 'Dana Whitfield' }).className).toBe('wl-ref');
  expect(screen.getByRole('button', { name: 'Nobody' }).className).toBe('wl-ref');
  // Every link of the page in one call, each asked about once.
  expect(reads()).toEqual([['Order paint', 'Dana Whitfield', 'Nobody'], ['Pick a color']]);
});

it('ticks through update-node with what was just read, moving every chip at once', async () => {
  page('[[Order paint]]');
  const boxes = await box('Mark Order paint done');
  expect(boxes).toHaveLength(2);
  vault.t1!.version = 7; // An edit of its text since, which is nothing to the tick.
  fireEvent.click(boxes[0]!);
  expect(screen.getAllByRole('checkbox', { name: 'Mark Order paint not done' })).toHaveLength(2);
  await waitFor(() => expect(said.map((toast) => toast.text)).toEqual(['“Order paint”: status is now “done”.']));
  expect(updates()).toEqual([{ node_id: 't1', set_fields: { status: 'done' }, dry_run: false, expected_version: 7, expected_content_hash: 'h7' }]);
  // Read again after the write, which may have brought more (its completed day).
  await waitFor(() => { const at = asked.map(({ tool }) => tool).lastIndexOf('update-node'); expect(asked.slice(at).some(({ args }) => (args.links as string[] | undefined)?.includes('Order paint'))).toBe(true); });
  expect(screen.getAllByRole('checkbox', { name: 'Mark Order paint not done' })).toHaveLength(2);
});

it('leaves a value alone that changed since the chip was drawn', async () => {
  page('[[Order paint]]');
  const [first] = await box('Mark Order paint done');
  vault.t1!.fields.status = 'blocked';
  fireEvent.click(first!);
  await waitFor(() => expect(said[0]?.text).toBe('“Order paint” changed elsewhere: status is “blocked” now. Nothing was changed.'));
  expect(updates()).toEqual([]);
  await waitFor(() => expect(screen.getAllByTitle('Order paint: blocked')).toHaveLength(2));
});

it('checks again when the task is saved between the read and the write', async () => {
  page('[[Order paint]]');
  const [first] = await box('Mark Order paint done');
  instead = () => { vault.t1!.version++; };
  fireEvent.click(first!);
  await waitFor(() => expect(vault.t1!.fields.status).toBe('done'));
  expect(updates().map((args) => args.expected_version)).toEqual([3, 4]);
  await waitFor(() => expect(said).toHaveLength(1));

  instead = () => { vault.t1!.version++; vault.t1!.fields.status = 'dropped'; };
  fireEvent.click((await box('Mark Order paint not done'))[0]!);
  await waitFor(() => expect(said.at(-1)!.text).toContain('changed elsewhere: status is “dropped” now'));
  expect(vault.t1!.fields.status).toBe('dropped');
});

it('makes two quick ticks one after the other', async () => {
  page('[[Order paint]]');
  fireEvent.click((await box('Mark Order paint done'))[0]!);
  fireEvent.click(screen.getAllByRole('checkbox', { name: 'Mark Order paint not done' })[0]!);
  await waitFor(() => expect(updates()).toHaveLength(2));
  await waitFor(() => expect(said).toHaveLength(2));
  expect(updates().map((args) => args.set_fields)).toEqual([{ status: 'done' }, { status: 'open' }]);
  expect(screen.getAllByRole('checkbox', { name: 'Mark Order paint done' })).toHaveLength(2);
});

it('keeps a change that lands while an older read is on its way', async () => {
  page('[[Order paint]]');
  const [first] = await box('Mark Order paint done');
  await screen.findAllByText('blocked');
  let land!: () => void;
  hold = new Promise((resolve) => { land = resolve; });
  const before = reads().length;
  act(() => chips.stale());
  await waitFor(() => expect(reads().length).toBeGreaterThan(before));
  fireEvent.click(first!);
  await waitFor(() => expect(said).toHaveLength(1));
  await act(async () => { land(); await Promise.resolve(); });
  expect(screen.getAllByRole('checkbox', { name: 'Mark Order paint not done' })).toHaveLength(2);
});

it('says so when the Engine refuses, and puts the chip back', async () => {
  page('[[Order paint]]');
  const [first] = await box('Mark Order paint done');
  instead = () => { throw new ToolError('VALIDATION_FAILED', 'refused', { issues: [{ message: 'status takes open or closed' }] }); };
  fireEvent.click(first!);
  await waitFor(() => expect(said[0]?.text).toBe('Couldn’t change “Order paint”: status takes open or closed'));
  expect(await box('Mark Order paint done')).toHaveLength(2);
});

it('shows changes made elsewhere: after a change here, and every so often', async () => {
  page('[[Order paint]]');
  await box('Mark Order paint done');
  vault.t1!.fields.status = 'done';
  act(() => dataChanged());
  expect(await box('Mark Order paint not done')).toHaveLength(2);
  vi.useFakeTimers();
  stop(); stop = chips.follow();
  vault.t1!.fields.status = 'open';
  await act(async () => { await vi.advanceTimersByTimeAsync(AGAIN_MS + 100); });
  expect(screen.getAllByRole('checkbox', { name: 'Mark Order paint done' })).toHaveLength(2);
});

it('does not ask again and again when the Engine is away', async () => {
  vi.mocked(engine.run).mockRejectedValue(new Error('away'));
  page('[[Order paint]]');
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(engine.run).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('button', { name: 'Order paint' })).toHaveLength(2);
});

it('sets the status and the priority from its menu, by right-click or by the button', async () => {
  page('[[Order paint]]');
  await box('Mark Order paint done');
  fireEvent.contextMenu(screen.getAllByTitle('Order paint: open')[0]!, { clientX: 40, clientY: 40 });
  const menu = await screen.findByRole('menu', { name: 'Order paint' });
  const status = await within(menu).findByRole('group', { name: 'Status' });
  // The vault map's statuses, then any other in use.
  expect(within(status).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['open', 'in-progress', 'blocked', 'backlog', 'done', 'dropped', 'waiting']);
  expect(within(status).getByRole('menuitemradio', { checked: true }).textContent).toBe('open');
  // The choices the type gives, lowest first.
  expect(within(within(menu).getByRole('group', { name: 'Priority' })).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['low', 'high']);
  fireEvent.click(within(status).getByText('waiting'));
  expect(screen.queryByRole('menu')).toBeNull();
  await waitFor(() => expect(vault.t1!.fields.status).toBe('waiting'));

  const more = screen.getAllByRole('button', { name: 'Change Order paint' })[0]!;
  more.focus();
  fireEvent.click(more);
  await screen.findByRole('group', { name: 'Priority' });
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(more);
});

it('opens the node its chip is of, where two share a name', async () => {
  page('[[Order paint]]');
  await box('Mark Order paint done');
  expect(chips.opens({ title: 'Order paint' })).toEqual({ nodeId: 't1' });
  expect(chips.opens({ title: 'Nobody' })).toEqual({ title: 'Nobody' });
  expect(chips.opens({ nodeId: 'x' })).toEqual({ nodeId: 'x' });
});

it('keeps the focus on a chip while the page around it is read again', async () => {
  const onOpen = vi.fn();
  const view = (n: number) => <TaskChipProvider source={chips}><p>{n}</p><ReadNote text="[[Order paint]]" path="Notes/A.md" onOpen={onOpen} /></TaskChipProvider>;
  const { rerender } = render(view(1));
  const [first] = await box('Mark Order paint done');
  first!.focus();
  rerender(view(2));
  expect(document.activeElement).toBe(first);
});

it('reads a long text in parts the Engine takes', async () => {
  page(Array.from({ length: 450 }, (_, i) => `[[Page ${i}]]`).join(' '));
  await waitFor(() => expect(reads().map((links) => (links as string[]).length).sort()).toEqual([200, 200, 51]));
});

const project = (fields: Record<string, unknown> = {}): void => {
  vault.p2 = { title: 'Project Alpha', types: ['project'], version: 5, fields: { status: 'active', owner: '[[Dana Whitfield]]', start: '2026-03-04T09:30', areas: ['web'], billable: true, ...fields } };
  vault.w1 = { title: 'Alpha wiki', types: ['project', 'wiki'], version: 1, fields: { status: 'active' } };
  chips.useTypes(TYPES);
};
const openMenu = async (name: string) => {
  fireEvent.contextMenu(await screen.findByRole('button', { name }), { clientX: 10, clientY: 10 });
  const menu = await screen.findByRole('menu', { name });
  await waitFor(() => expect(menu.getAttribute('aria-busy')).toBe('false'));
  return menu;
};

it('draws a link to a node of any type the vault defines as its chip', async () => {
  project();
  page('[[Project Alpha]] by [[Dana Whitfield]]');
  const chip = () => screen.getByRole('button', { name: 'Project Alpha' }).parentElement!;
  await waitFor(() => expect(chip().className).toBe('vz-note-chip'));
  expect(chip().dataset).toMatchObject({ icon: '▣', detail: 'active' });
  // No schema defines a person here.
  expect(screen.getByRole('button', { name: 'Dana Whitfield' }).parentElement!.className).not.toContain('vz-note-chip');
});

it("changes the fields of a node's type from its menu", async () => {
  project();
  page('[[Project Alpha]]');
  await waitFor(() => expect(document.querySelector('.vz-note-chip')).not.toBeNull());
  let menu = await openMenu('Project Alpha');
  expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['active', 'on-hold', 'done']);
  // A link takes more than a click: it is in the dialog.
  expect(within(within(menu).getByRole('group', { name: 'Fields' })).getAllByText(/./, { selector: 'button > span' }).map((item) => item.textContent)).toEqual(['Start', 'Billable', 'Areas', 'Edit fields…']);
  fireEvent.click(within(menu).getByText('on-hold'));
  expect(document.querySelector<HTMLElement>('.vz-note-chip')!.dataset.detail).toBe('on-hold');
  await waitFor(() => expect(said.at(-1)?.text).toBe('“Project Alpha”: status is now “on-hold”.'));
  expect(updates().at(-1)).toMatchObject({ node_id: 'p2', set_fields: { status: 'on-hold' }, expected_version: 5 });

  menu = await openMenu('Project Alpha');
  fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'Billable' }));
  await waitFor(() => expect(said.at(-1)?.text).toBe('“Project Alpha”: billable is now off.'));
  expect(vault.p2!.fields.billable).toBe(false);

  menu = await openMenu('Project Alpha');
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Areas' }));
  fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: 'store' }));
  await waitFor(() => expect(vault.p2!.fields.areas).toEqual(['web', 'store']));

  menu = await openMenu('Project Alpha');
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Start' }));
  fireEvent.change(within(menu).getByLabelText('Start'), { target: { value: '2026-05-06' } });
  fireEvent.click(within(menu).getByText('Set'));
  // The time written after the day stays.
  await waitFor(() => expect(vault.p2!.fields.start).toBe('2026-05-06T09:30'));
});

it('goes back from a field to the menu with Escape, and clears what may be empty', async () => {
  project();
  page('[[Project Alpha]]');
  await waitFor(() => expect(document.querySelector('.vz-note-chip')).not.toBeNull());
  const menu = await openMenu('Project Alpha');
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Start' }));
  expect(within(menu).queryByText('Edit fields…')).toBeNull();
  fireEvent.keyDown(menu, { key: 'Escape' });
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Start' }));
  fireEvent.click(within(menu).getByText('Clear'));
  await waitFor(() => expect(updates().at(-1)?.set_fields).toEqual({ start: null }));
});

it('leaves a node alone whose type changed under its menu', async () => {
  project();
  page('[[Project Alpha]]');
  await waitFor(() => expect(document.querySelector('.vz-note-chip')).not.toBeNull());
  const menu = await openMenu('Project Alpha');
  vault.p2!.types = ['wiki'];
  fireEvent.click(within(menu).getByText('done'));
  await waitFor(() => expect(said.at(-1)?.text).toBe('“Project Alpha” has another type now. Nothing was changed.'));
  expect(updates()).toEqual([]);
});

it('only opens a page the Engine writes', async () => {
  project();
  page('[[Alpha wiki]]');
  await waitFor(() => expect(document.querySelector('.vz-note-chip')).not.toBeNull());
  const menu = await openMenu('Alpha wiki');
  expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Open node', 'Open in new tab']);
  expect(within(menu).queryAllByRole('menuitemradio')).toEqual([]);
});

it('opens the menu of a held chip, and does not open the node when the finger lifts', async () => {
  const onOpen = vi.fn();
  page('[[Order paint]]', onOpen);
  await box('Mark Order paint done');
  const [title] = screen.getAllByRole('button', { name: 'Order paint' });
  vi.useFakeTimers();
  const touch = (type: string, x = 20) => title!.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 20 }), { pointerType: 'touch' }));
  touch('pointerdown');
  touch('pointermove', 60); // Scrolling.
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(screen.queryByRole('menu')).toBeNull();
  touch('pointerdown');
  act(() => { vi.advanceTimersByTime(600); });
  expect(screen.getByRole('menu', { name: 'Order paint' })).toBeTruthy();
  touch('pointerup');
  fireEvent.click(title!);
  expect(onOpen).not.toHaveBeenCalled();
  touch('pointerdown'); touch('pointerup');
  fireEvent.click(title!);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it('puts the menu in the dialog its chip is in', async () => {
  render(<TaskChipProvider source={chips}><dialog open aria-label="Compare"><ReadNote text="[[Order paint]]" path="A.md" onOpen={() => {}} /></dialog><ChipMenu /></TaskChipProvider>);
  await box('Mark Order paint done');
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Order paint' }));
  expect((await screen.findByRole('menu')).closest('dialog')).toBe(screen.getByRole('dialog', { name: 'Compare' }));
});

it('opens every field of a node in a dialog', async () => {
  project();
  render(<VizClientProvider call={engine.call}><TaskChipProvider source={chips}><ReadNote text="[[Project Alpha]]" path="A.md" onOpen={() => {}} /><ChipMenu /></TaskChipProvider></VizClientProvider>);
  await waitFor(() => expect(document.querySelector('.vz-note-chip')).not.toBeNull());
  fireEvent.click(within(await openMenu('Project Alpha')).getByText('Edit fields…'));
  const dialog = (await screen.findByRole('heading', { name: 'Project Alpha', hidden: true })).closest('dialog')!;
  expect(screen.queryByRole('menu')).toBeNull();
  expect(await within(dialog).findByRole('button', { name: 'Edit owner', hidden: true })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close', hidden: true }));
  expect(document.querySelector('dialog')).toBeNull();
});

describe('the linked nodes beside a node', () => {
  const note = (incoming: Record<string, Array<[string | null, string, string?]>>, outgoing: typeof incoming = {}, id = 'n1'): FullNote => {
    const ends = (groups: typeof incoming, end: 'source' | 'target') => Object.fromEntries(Object.entries(groups).map(([relation, links]) => [relation, links.map(([at, title, context]) => ({ [`${end}_id`]: at, [`${end}_title`]: title, context }))]));
    return { id, relationships: { incoming: ends(incoming, 'source'), outgoing: ends(outgoing, 'target') } } as unknown as FullNote;
  };
  const show = (of: FullNote, onOpen = vi.fn()) => render(<><Links note={of} onOpen={onOpen} /><ChipMenu /><Said /></>);
  const titles = (group: HTMLElement) => within(group).getAllByRole('listitem').map((row) => row.querySelector('.vz-chip-title, .wa-link')!.textContent);
  const idReads = () => asked.filter(({ args }) => args.node_ids && (args.select as string[]).length === 3).map(({ args }) => (args.node_ids as string[]).length);

  it('groups them by type, tasks first and by what is left to do', async () => {
    project();
    Object.assign(vault, {
      t3: { title: 'Sand it', types: ['task'], version: 1, fields: { status: 'backlog' } }, t4: { title: 'Buy brushes', types: ['task'], version: 1, fields: { status: 'done' } },
      t5: { title: 'Hang it', types: ['task'], version: 1, fields: { status: 'open', due: '2020-01-01' } },
    });
    chips.use({ vocabulary: { ...DEFAULT_VIEW_VOCABULARY, taskProjectField: 'project' }, timeZone: 'UTC', wikiType: 'wiki', typeKey: 'types' });
    show(note({ project: [['t1', 'Order paint'], ['t3', 'Sand it'], ['t4', 'Buy brushes']], 'wiki-link': [['t5', 'Hang it', 'then [[The hall|this]] is done'], ['p1', 'Dana Whitfield'], ['p2', 'Project Alpha']] },
      { 'wiki-link': [['p2', 'Projects/Project Alpha#Plan', 'my own words'], [null, 'Paint colors'], [null, 'hall.png']] }));
    const tasks = await screen.findByRole('group', { name: 'Tasks' });
    // Filed under it before one that is due sooner but only mentions it.
    expect(titles(tasks)).toEqual(['Order paint', 'Hang it', 'Sand it', 'Buy brushes']);
    expect(within(tasks).getByText('Done and dropped 1')).toBeTruthy();
    expect(within(tasks).getByText('then this is done')).toBeTruthy();
    expect(screen.getAllByRole('group').flatMap((group) => group.getAttribute('aria-label') ?? [])).toEqual(['Tasks', 'Project', 'Other', 'No node yet', 'Files']);
    // The nodes, without the names and files that have none.
    expect(screen.getByRole('heading', { name: 'Linked nodes · 6' })).toBeTruthy();
    // By its own title, however the link is written; and not the words of the node being read.
    expect(titles(screen.getByRole('group', { name: 'Project' }))).toEqual(['Project Alpha']);
    expect(screen.queryByText('my own words')).toBeNull();
    expect(idReads()).toEqual([6]);
  });

  it('names the field a group is linked by once, and on the rows where they differ', async () => {
    project();
    vault.p3 = { title: 'Project Beta', types: ['project'], version: 1, fields: {} };
    const { rerender } = show(note({ parent: [['p2', 'Project Alpha'], ['p3', 'Project Beta']] }));
    const group = await screen.findByRole('group', { name: 'Project' });
    expect(within(group).getByRole('heading').textContent).toBe('▣ Project 2 · parent');
    expect(within(group).getAllByText(/parent/)).toHaveLength(1);
    rerender(<Links note={note({ parent: [['p2', 'Project Alpha']], area: [['p3', 'Project Beta']] })} onOpen={() => {}} />);
    expect(within(screen.getByRole('group', { name: 'Project' })).getByRole('heading').textContent).toBe('▣ Project 2');
    expect(screen.getByText('parent')).toBeTruthy();
    expect(screen.getByText('area')).toBeTruthy();
  });

  it('marks which way each link goes, and lists a node linked both ways once', async () => {
    project();
    vault.p3 = { title: 'Project Beta', types: ['project'], version: 1, fields: {} };
    chips.use({ vocabulary: { ...DEFAULT_VIEW_VOCABULARY, taskProjectField: 'project' }, timeZone: 'UTC', wikiType: 'wiki', typeKey: 'types' });
    vault.t5 = { title: 'Hang it', types: ['task'], version: 1, fields: { status: 'open', due: '2020-01-01' } };
    show(note(
      { project: [['t1', 'Order paint']], parent: [['p3', 'Project Beta']], 'wiki-link': [['p1', 'Dana Whitfield', 'asked about [[The hall]]']] },
      { 'wiki-link': [['t5', 'Hang it'], ['p3', 'Project Beta']], people: [['p1', 'Dana Whitfield']], area: [['p2', 'Project Alpha']], children: [['p3', 'Project Beta']], project: [['t5', 'Hang it']] },
    ));
    await screen.findByRole('group', { name: 'Tasks' });
    const way = (title: string) => screen.getByRole('button', { name: title }).closest('li')!.querySelector('[role="img"].wa-linked-way')!.getAttribute('aria-label');
    expect(way('Order paint')).toBe('Links here (project)');
    expect(way('Project Alpha')).toBe('Linked from here (area)');
    expect(way('Project Beta')).toBe('Links here (parent), and is linked from here (children)');
    expect(way('Dana Whitfield')).toBe('Links here, and is linked from here (people)');
    expect(screen.getAllByText('Project Beta')).toHaveLength(1);
    // Only its text links here, so that is on the row; the field is this node's own.
    expect(screen.getByText('asked about The hall')).toBeTruthy();
    // A task this node points to by the same field is not one filed under it.
    expect(titles(screen.getByRole('group', { name: 'Tasks' }))).toEqual(['Order paint', 'Hang it']);
  });

  it('ticks and opens the node it lists, where another has its name', async () => {
    vault.t9 = { title: 'Order paint', types: ['task'], version: 9, fields: { status: 'open' } };
    const onOpen = vi.fn();
    show(note({ 'wiki-link': [['t9', 'Order paint']] }), onOpen);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mark Order paint done' }));
    await waitFor(() => expect(vault.t9!.fields.status).toBe('done'));
    expect(vault.t1!.fields.status).toBe('open');
    fireEvent.click(screen.getByRole('button', { name: 'Order paint' }));
    expect(onOpen).toHaveBeenCalledWith({ nodeId: 't9' });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Order paint' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'high' }));
    await waitFor(() => expect(vault.t9!.fields.priority).toBe('high'));
  });

  it('draws a few of a thousand, and reads only those again', async () => {
    const many: Array<[string, string]> = Array.from({ length: 1_200 }, (_, i) => [`m${i}`, `Note ${i}`]);
    for (const [id, title] of many) vault[id] = { title, types: [], version: 1, fields: {} };
    show(note({ 'wiki-link': many }));
    const other = await screen.findByRole('group', { name: 'Other' });
    expect(idReads()).toEqual([200, 200, 200, 200, 200, 200]);
    expect(within(other).getAllByRole('listitem')).toHaveLength(6);
    fireEvent.click(within(other).getByText('Show 50 more of 1,194'));
    expect(within(other).getAllByRole('listitem')).toHaveLength(56);
    act(() => chips.stale());
    await waitFor(() => expect(idReads().at(-1)).toBe(56));
  });

  it('is a plain list while the types are not known, and when they can’t be read', async () => {
    vi.mocked(engine.run).mockRejectedValue(new Error('away'));
    show(note({ 'wiki-link': [['t1', 'Order paint'], ['gone', 'Gone']] }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Order paint|Gone/ })).toHaveLength(2);
  });

  it('keeps what is on screen when a lot has been read', async () => {
    const many: Array<[string, string]> = Array.from({ length: 4_100 }, (_, i) => [`m${i}`, `Note ${i}`]);
    for (const [id, title] of many) vault[id] = { title, types: [], version: 1, fields: {} };
    show(note({ 'wiki-link': many }));
    await screen.findByRole('group', { name: 'Other' });
    for (let i = 0; i < 12; i++) act(() => chips.stale());
    expect(screen.getByRole('group', { name: 'Other' })).toBeTruthy();
  });
});
