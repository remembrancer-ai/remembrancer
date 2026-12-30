// @vitest-environment jsdom
/** The menu on a table's column headers (#1014), through the real card: header, toolbar and saved view. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VizRow, VizSpec } from '../src/viz-spec.js';

vi.mock('../src/use-viz-data.js', () => ({ useVizData: vi.fn(() => ({ rows: ROWS, total: 2, ranked: false, loading: false, error: null, refresh: vi.fn() })) }));
vi.mock('../src/use-viz-refs.js', () => ({ useVizRefFields: vi.fn(() => new Set<string>()) }));

import { fieldsMoved } from '../src/ColumnMenu.js';
import { FieldMenuProvider, type FieldMenu } from '../src/field-menu.js';
import { renameBackInView, renameInView } from '../src/rename-in-view.js';
import { schemasChanged } from '../src/schemas-changed.js';
import { _resetCachesForTest } from '../src/use-viz-schema.js';
import { VizCard } from '../src/VizCard.js';
import { VizClientProvider } from '../src/viz-client-context.js';

const field = (name: string, type: string, more: object = {}) => ({ name, type, required: false, default_value: null, ui: null, ...more });
let fields = [field('status', 'enum', { enum_values: ['open', 'done'] }), field('due', 'date'), field('effort', 'number'), field('place', 'string')];
const ROWS: VizRow[] = ['Alpha', 'Bravo'].map((title, i) => ({ id: title, title, file_path: `${title}.md`, types: ['task'], fields: { status: ['open', 'done'][i], place: 'x', leftover: 'y' }, version: 3, link_counts: { incoming: 1, outgoing: 0, unresolved: 0 } }));
const client = {
  describeSchema: vi.fn(async () => ({ ok: true, data: { name: 'task', display_name: 'Task', fields }, warnings: [] })), listTypes: vi.fn(async () => ({ ok: true, data: [], warnings: [] })),
  queryNodes: vi.fn(), describeGlobalField: vi.fn(), listFieldValues: vi.fn(), updateNode: vi.fn(), renameNode: vi.fn(), getNode: vi.fn(), createNode: vi.fn(), deleteNode: vi.fn(), batchMutate: vi.fn(),
};
const TASKS: VizSpec = { kind: 'table', title: 'Tasks', query: { types: ['task'], sort_by: 'file_mtime', sort_order: 'desc', limit: 50 }, display_fields: ['status', 'due', 'effort', 'place'] };

/** jsdom has no pointer events. */
class Pointer extends MouseEvent {
  readonly pointerId: number; readonly pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; this.pointerType = init.pointerType ?? ''; }
}

const given = [...fields];
beforeEach(() => { vi.stubGlobal('PointerEvent', Pointer); fields = [...given]; _resetCachesForTest(); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.clearAllMocks(); });

async function show(over: Partial<VizSpec> = {}, menu: FieldMenu | null = null, readOnly = false) {
  const saves: VizSpec[] = [];
  function Host() {
    const [spec, setSpec] = useState<VizSpec>({ ...TASKS, ...over });
    return <VizCard spec={spec} {...(readOnly ? {} : { onSpecChange: (next: VizSpec) => { saves.push(next); setSpec(next); } })} />;
  }
  render(<VizClientProvider client={client as never}><FieldMenuProvider value={menu}><Host /></FieldMenuProvider></VizClientProvider>);
  if ((over.query ?? TASKS.query)['types']) await waitFor(() => expect(client.describeSchema).toHaveBeenCalled());
  await act(async () => { await Promise.resolve(); });
  return { saves, last: () => saves.at(-1)! };
}
const head = (label: string) => screen.getAllByRole('columnheader').find((th) => th.querySelector('.vth-label')?.textContent === label)!;
const heads = () => screen.getAllByRole('columnheader').flatMap((th) => th.querySelector('.vth-label')?.textContent ?? []);
const open = (label: string) => {
  const arrow = within(head(label)).getByRole('button', { name: `${label} column menu` });
  if (arrow.getAttribute('aria-expanded') === 'false') fireEvent.click(arrow);
  return screen.getByRole('menu', { name: `${label} column` });
};
const says = (menu: HTMLElement) => [...menu.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
const pick = (label: string, item: string) => fireEvent.click(within(open(label)).getByText(item));
/** Each header 100 px wide, in the order shown: the picking box, Name, then the fields. */
const measure = () => screen.getAllByRole('columnheader').forEach((th, i) => { th.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, width: 100, top: 0, bottom: 30, height: 30, x: i * 100, y: 0, toJSON: () => ({}) }); });

describe('what the menu offers', () => {
  it('sorts, filters, moves and hides a field, and says the orders in words that fit it', async () => {
    await show();
    expect(says(open('due'))).toEqual(['Sort earliest first', 'Sort latest first', 'Filter by this field…', 'Move left', 'Move right', 'Hide this column']);
    fireEvent.click(document.body);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(says(open('effort')).slice(0, 2)).toEqual(['Sort lowest first', 'Sort highest first']);
    expect(says(open('place')).slice(0, 2)).toEqual(['Sort A to Z', 'Sort Z to A']);
    expect(says(open('status')).slice(0, 2)).toEqual(['Sort ascending', 'Sort descending']);
    expect(screen.getAllByRole('menu')).toHaveLength(1);
  });

  it('keeps the name where it is, and has the link counts and the version hidden as the Layout menu does', async () => {
    const { last } = await show({ show_link_counts: true, show_version: true });
    expect(says(open('Name'))).toEqual(['Sort A to Z', 'Sort Z to A', 'Filter by name…']);
    expect(says(open('Links in'))).toEqual(['Sort fewest first', 'Sort most first', 'Filter by this count…', 'Hide the link counts']);
    pick('Links in', 'Hide the link counts');
    expect(last().show_link_counts).toBe(false);
    expect(says(open('version'))).toEqual(['Hide this column']);
    pick('version', 'Hide this column');
    expect(last().show_version).toBe(false);
    expect(heads()).toEqual(['Name', 'status', 'due', 'effort', 'place']);
  });

  it('is not on a table that can only be read', async () => {
    await show({}, null, true);
    expect(screen.queryByRole('button', { name: /column menu$/ })).toBeNull();
    fireEvent.contextMenu(head('due'));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('sorting', () => {
  it('sorts the way picked, however often, and ticks it', async () => {
    const { last } = await show();
    pick('place', 'Sort Z to A');
    expect(last().column_sort).toEqual({ field: 'place', order: 'desc' });
    pick('place', 'Sort Z to A');
    expect(last().column_sort).toEqual({ field: 'place', order: 'desc' });
    expect(within(open('place')).getByRole('menuitemradio', { checked: true }).textContent).toBe('Sort Z to A');
    pick('Name', 'Sort A to Z');
    expect(last().column_sort).toBeUndefined();
    expect(last().query).toMatchObject({ sort_by: 'title', sort_order: 'asc' });
  });
});

describe('columns', () => {
  it('hides one, with a sort by it', async () => {
    const { last } = await show({ column_sort: { field: 'due', order: 'asc' } });
    pick('due', 'Hide this column');
    expect(last().display_fields).toEqual(['status', 'effort', 'place']);
    expect(last().column_sort).toBeUndefined();
    expect(heads()).toEqual(['Name', 'status', 'effort', 'place']);
    // Its header is gone, so the keyboard goes on from the first one.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Name column menu');
  });

  // Of two types a node must have both, the first one's columns come back.
  it.each([[['task']], [['task', 'note']]])('keeps the last one of a view of %j, which would bring its usual columns back', async (types) => {
    const { saves } = await show({ query: { types, limit: 50 }, display_fields: ['due'] });
    const item = within(open('due')).getByText('Hide this column').closest('button')!;
    expect(item.disabled).toBe(true);
    expect(item.title).toBe('A table keeps at least one column beside the name.');
    fireEvent.click(item);
    expect(saves).toEqual([]);
  });

  it('hides the last one of a view of no type', async () => {
    const { last } = await show({ query: { limit: 25 }, display_fields: ['due'] });
    pick('due', 'Hide this column');
    expect(last().display_fields).toEqual([]);
    expect(heads()).toEqual(['Name']);
  });

  it('moves one left and right, but not past the ends', async () => {
    const { last } = await show();
    pick('effort', 'Move left');
    expect(last().display_fields).toEqual(['status', 'effort', 'due', 'place']);
    expect(document.activeElement).toBe(within(head('effort')).getByRole('button'));
    pick('effort', 'Move right');
    expect(last().display_fields).toEqual(['status', 'due', 'effort', 'place']);
    expect(within(open('status')).getByText('Move left').closest('button')!.disabled).toBe(true);
    expect(within(open('place')).getByText('Move right').closest('button')!.disabled).toBe(true);
  });

  it.each([
    ['to the right', 'status', 150 + 100, 460, ['due', 'effort', 'status', 'place']],
    ['to the left end', 'place', 550, 20, ['place', 'status', 'due', 'effort']],
    ['to the right end', 'status', 250, 900, ['due', 'effort', 'place', 'status']],
  ])('takes one dragged %s', async (_where, label, from, to, order) => {
    const { saves, last } = await show();
    measure();
    fireEvent.pointerDown(head(label), { pointerId: 1, pointerType: 'mouse', button: 0, clientX: from });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: from + 3 });
    expect(head(label).dataset['dragging']).toBeUndefined();
    fireEvent.pointerMove(window, { pointerId: 1, clientX: to });
    expect(head(label).dataset['dragging']).toBe('');
    expect(document.querySelectorAll('[data-drop]')).toHaveLength(1);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: to });
    // The click that ends the drag doesn't sort.
    fireEvent.click(head(label), { detail: 1 });
    expect(last().display_fields).toEqual(order);
    expect(saves).toHaveLength(1);
    expect(document.querySelector('[data-drop], [data-dragging]')).toBeNull();
    fireEvent.pointerDown(head(label), { pointerId: 2, pointerType: 'mouse', button: 0, clientX: 0 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 0 });
    fireEvent.click(head(label), { detail: 1 });
    expect(last().column_sort).toEqual({ field: label, order: 'asc' });
  });

  it('leaves the order alone when a drag ends where it began, or is called off', async () => {
    const { saves } = await show();
    measure();
    const drag = (to: number) => { fireEvent.pointerDown(head('due'), { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 350 }); fireEvent.pointerMove(window, { pointerId: 1, clientX: to }); };
    drag(380);
    expect(document.querySelector('[data-drop]')).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 380 });
    drag(530);
    expect(head('place').dataset['drop']).toBe('before');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('[data-drop], [data-dragging]')).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 560 });
    // The name stays first, and is not dragged.
    fireEvent.pointerDown(head('Name'), { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 150 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 560 });
    expect(document.querySelector('[data-dragging]')).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 560 });
    expect(saves).toEqual([]);
  });
});

it('drops nothing when the table goes away on the way', async () => {
  const { saves } = await show();
  measure();
  fireEvent.pointerDown(head('due'), { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 350 });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 530 });
  cleanup();
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 560 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 560 });
  expect(saves).toEqual([]);
});

describe('opening it', () => {
  it('opens on a right click, and a click on the header still sorts', async () => {
    const { last } = await show();
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => { head('due').dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole('menu', { name: 'due column' })).toBeTruthy();
    fireEvent.click(head('due'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(last().column_sort).toEqual({ field: 'due', order: 'asc' });
  });

  it('opens for a finger held on the header, and lifting it is no click', async () => {
    const { saves } = await show();
    vi.useFakeTimers();
    const press = (x: number) => { fireEvent.pointerDown(head('due'), { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 5 }); fireEvent.pointerMove(window, { pointerId: 1, clientX: x, clientY: 5 }); act(() => { vi.advanceTimersByTime(600); }); };
    press(60); // a swipe
    expect(screen.queryByRole('menu')).toBeNull();
    press(13);
    expect(screen.getByRole('menu', { name: 'due column' })).toBeTruthy();
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.click(head('due'), { detail: 1 });
    expect(screen.getByRole('menu', { name: 'due column' })).toBeTruthy();
    expect(saves).toEqual([]);
  });

  it('is worked with the keyboard', async () => {
    const { last } = await show();
    const menu = open('due');
    const on = () => document.activeElement?.textContent;
    expect(on()).toBe('Sort earliest first');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(on()).toBe('Hide this column');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(on()).toBe('Sort latest first');
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('due column menu');
    pick('due', 'Sort latest first');
    expect(last().column_sort).toEqual({ field: 'due', order: 'desc' });
  });
});

describe('filtering', () => {
  it("opens the view's filters at the field's own, a new one or the one there is", async () => {
    await show();
    pick('place', 'Filter by this field…');
    const filters = screen.getByRole('dialog', { name: 'Filters' });
    const row = filters.querySelector<HTMLElement>('.fchip[data-field="place"]')!;
    expect(row.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('place value');
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull();
    pick('place', 'Filter by this field…');
    expect(screen.getByRole('dialog', { name: 'Filters' }).querySelectorAll('.fchip[data-field="place"]')).toHaveLength(1);
  });

  it('has the name and the link counts by the filters for those, and nothing for a field the type lacks', async () => {
    await show({ show_link_counts: true, display_fields: ['status', 'leftover'] });
    pick('Name', 'Filter by name…');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('title-contains');
    pick('Links out', 'Filter by this count…');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('links out comparison');
    expect(says(open('leftover'))).toEqual(['Sort ascending', 'Sort descending', 'Move left', 'Move right', 'Hide this column']);
  });
});

describe('the field itself', () => {
  it("offers what the host can do with it, and shows the new name in the view's place of the old", async () => {
    let renamed: (name: string) => () => void = () => () => undefined;
    const run = vi.fn();
    const { last } = await show({ column_sort: { field: 'due', order: 'desc' }, group_by: 'due' }, (name, then) => { if (name === 'due') renamed = then; return [{ label: 'Rename the field…', icon: 'b-pencil', run }]; });
    expect(within(within(open('due')).getByRole('group', { name: 'In every node' })).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Rename the field…']);
    pick('due', 'Rename the field…');
    expect(run).toHaveBeenCalledOnce();
    // The dialog takes a while, and the view goes on.
    pick('effort', 'Hide this column');
    let undone = (): void => undefined;
    act(() => { undone = renamed('deadline'); });
    expect(last()).toMatchObject({ display_fields: ['status', 'deadline', 'place'], column_sort: { field: 'deadline', order: 'desc' }, group_by: 'deadline' });
    // Undone after another change to the view, which stays.
    pick('place', 'Hide this column');
    act(() => undone());
    expect(last()).toMatchObject({ display_fields: ['status', 'due'], column_sort: { field: 'due', order: 'desc' }, group_by: 'due' });
  });

  it('reads the fields of its type again when they changed', async () => {
    await show({ display_fields: ['deadline'] });
    expect(says(open('deadline'))[0]).toBe('Sort ascending');
    fields = [field('deadline', 'date')];
    await act(async () => { schemasChanged(); });
    await waitFor(() => expect(says(screen.getByRole('menu'))[0]).toBe('Sort earliest first'));
  });
});

it('puts a field in another place', () => {
  expect(fieldsMoved(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  expect(fieldsMoved(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
});

describe('a new name throughout a view', () => {
  const view: VizSpec = {
    kind: 'table', title: 'due', display_fields: ['status', 'due', 'place'], group_by: 'due', date_field: 'due', column_sort: { field: 'due', order: 'asc' },
    column_widths: { table: { due: 120, place: 90 }, kanban: { due: 300 } },
    query: {
      types: ['due'], sort_by: 'due', without_fields: ['due'], fields: { status: { eq: 'due' }, due: { gte: '$today' } },
      where: { any: [{ fields: { due: { exists: false } } }, { types: ['note'] }] }, join_filters: [{ rel_type: 'due', target: { fields: { due: { exists: true } } } }],
    },
  };
  it('is wherever the view names the field, and not where the same word is a value, a type or a title', () => {
    expect(renameInView(view, 'due', 'deadline')).toEqual({
      kind: 'table', title: 'due', display_fields: ['status', 'deadline', 'place'], group_by: 'deadline', date_field: 'deadline', column_sort: { field: 'deadline', order: 'asc' },
      column_widths: { table: { deadline: 120, place: 90 }, kanban: { due: 300 } },
      query: {
        types: ['due'], sort_by: 'deadline', without_fields: ['deadline'], fields: { status: { eq: 'due' }, deadline: { gte: '$today' } },
        where: { any: [{ fields: { deadline: { exists: false } } }, { types: ['note'] }] }, join_filters: [{ rel_type: 'deadline', target: { fields: { deadline: { exists: true } } } }],
      },
    });
    expect(renameInView(view, 'priority', 'rank')).toEqual(view);
  });
  it('shows one column for a field merged into one shown already, with both filters and its own width', () => {
    const merged = renameInView({ ...view, query: { fields: { due: { gte: '$today', exists: true }, place: { exists: false } } } }, 'due', 'place');
    expect(merged.display_fields).toEqual(['status', 'place']);
    expect(merged.column_widths).toEqual({ table: { place: 90 }, kanban: { due: 300 } });
    expect(merged.query).toEqual({ fields: { place: { gte: '$today', exists: false } } });
  });
  it('has the old name again after an undo, also in a view changed since', () => {
    const after = renameInView(view, 'due', 'deadline');
    expect(renameBackInView(after, view, 'due', 'deadline')).toEqual(view);
    expect(renameBackInView({ ...after, display_fields: ['deadline'] }, view, 'due', 'deadline').display_fields).toEqual(['due']);
  });
  it('shows both fields again after a merge of the two is undone, unless the view was changed since', () => {
    const merged = renameInView(view, 'due', 'place');
    expect(renameBackInView({ ...merged, density: undefined }, view, 'due', 'place')).toEqual(view);
    const changed = { ...merged, display_fields: ['place'] };
    expect(renameBackInView(changed, view, 'due', 'place')).toBe(changed);
  });
  it('keeps only the kept field’s filter when either is by a group of values, which Engine takes on its own', () => {
    const group = { in_group: { schema: 'task', group: 'active' } };
    const query = (due: object, place: object) => renameInView({ ...view, query: { fields: { due, place } } }, 'due', 'place').query;
    expect(query({ eq: 'open' }, group)).toEqual({ fields: { place: group } });
    expect(query(group, { eq: 'open' })).toEqual({ fields: { place: { eq: 'open' } } });
    expect(query({ is_unclassified: { schema: 'task' } }, group)).toEqual({ fields: { place: group } });
    expect(renameInView({ ...view, query: { fields: { due: group } } }, 'due', 'place').query).toEqual({ fields: { place: group } });
  });
});
