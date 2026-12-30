// @vitest-environment jsdom
/** Moving through the views by key (#1015): the arrows, Enter, Space and F2, and where the focus is after each. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { Client, Schema, TypeSummary } from '@vault/query-core';
import type { TitleClick } from '../src/viz-client-context.js';
import type { VizRow, VizSpec } from '../src/viz-spec.js';

let rows: VizRow[] = [];
vi.mock('../src/use-viz-data.js', () => ({ useVizData: vi.fn(() => ({ rows, total: rows.length, loading: false, error: null, refresh: vi.fn() })) }));
vi.mock('../src/use-viz-refs.js', () => ({ useVizRefFields: vi.fn(() => new Set(['project'])) }));

import { _resetCachesForTest } from '../src/use-viz-schema.js';
import { VizCard } from '../src/VizCard.js';
import { VizClientProvider } from '../src/viz-client-context.js';

const field = (name: string, type: string, more: object = {}) => ({ name, type, required: false, default_value: null, ui: null, ...more });
const TASK = {
  name: 'task', display_name: null,
  fields: [field('status', 'enum', { enum_values: ['open', 'done'] }), field('note', 'string'), field('urgent', 'boolean'), field('project', 'reference', { reference_target: 'project' })],
} as unknown as Schema;
const task = (id: string, status = 'open', more: object = {}): VizRow => ({ id, title: `Task ${id}`, file_path: `${id}.md`, types: ['task'], fields: { status, note: `about ${id}`, urgent: false, ...more }, version: 1 });

const ok = (data: unknown) => ({ ok: true, data, warnings: [] });
let updateNode: ReturnType<typeof vi.fn>;
let renameNode: ReturnType<typeof vi.fn>;
const client = (): Client => ({
  describeSchema: vi.fn(async () => ok(TASK)), listTypes: vi.fn(async () => ok([{ name: 'task', display_name: null, count: 3 } as unknown as TypeSummary])),
  getNode: vi.fn(async () => ok({ version: 1, fields: {} })), updateNode, renameNode, queryNodes: vi.fn(async () => ok({ nodes: [], total: 0 })),
}) as unknown as Client;

const SPEC: VizSpec = { kind: 'table', title: '', query: { types: ['task'], limit: 50 }, display_fields: ['status', 'note', 'urgent'] };
const onOpen = vi.fn();

async function show(spec: Partial<VizSpec> = {}, { titleClick = 'open', phone, readOnly }: { titleClick?: TitleClick; phone?: boolean; readOnly?: boolean } = {}) {
  const api = client();
  const onSpecChange = vi.fn();
  const view = () => <VizClientProvider client={api} titleClick={titleClick}><VizCard spec={{ ...SPEC, ...spec }} onOpenPreview={onOpen} {...(phone ? { phone } : {})} {...(readOnly ? {} : { onSpecChange })} /></VizClientProvider>;
  const { rerender } = render(view());
  await act(async () => {});
  return { onSpecChange, reread: async (next: VizRow[]) => { rows = next; rerender(view()); await act(async () => {}); } };
}

const at = (): HTMLElement => document.activeElement as HTMLElement;
const press = (key: string, more: object = {}): boolean => fireEvent.keyDown(at(), { key, ...more });
const cell = (id: string, name?: string): HTMLElement => document.querySelector<HTMLElement>(`tr[data-row-id="${id}"] ${name ? `td[data-field="${name}"]` : 'td.c-title'}`)!;
const go = (...keys: string[]): void => { for (const key of keys) press(key); };

beforeEach(() => {
  _resetCachesForTest();
  rows = [task('a'), task('b'), task('c')];
  onOpen.mockReset();
  updateNode = vi.fn(async (asked: { set_fields: Record<string, unknown>; dry_run: boolean }) => {
    const coerced_state = Object.fromEntries(Object.entries(asked.set_fields).map(([name, value]) => [name, { field: name, value, original: value, source: 'provided', changed: false }]));
    return ok(asked.dry_run ? { dry_run: true, preview: { coerced_state, fixable: [], orphan_fields: [] } } : { version: 2, coerced_state });
  });
  renameNode = vi.fn(async (asked: { new_title: string }) => ok({ title: asked.new_title, version: 2 }));
});
afterEach(cleanup);

describe('a table', () => {
  it('goes from cell to cell, and stops at its edges', async () => {
    await show();
    cell('a').focus();
    go('ArrowDown', 'ArrowRight', 'ArrowRight');
    expect(at()).toBe(cell('b', 'note'));
    go('ArrowUp');
    expect(at()).toBe(cell('a', 'note'));
    // Nowhere to go: the key is the page's again.
    expect(press('ArrowUp')).toBe(true);
    expect(at()).toBe(cell('a', 'note'));
    go('End');
    expect(at().closest('tr')!.textContent).toContain('New task');
    go('ArrowUp');
    expect(at()).toBe(cell('c', 'note'));
    go('Home');
    expect(at()).toBe(cell('a', 'note'));
    // The box that picks the row is to the left of its name.
    go('ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowDown');
    expect(at()).toBe(document.querySelector('tr[data-row-id="b"] input[type="checkbox"]'));
    expect(press('ArrowDown', { ctrlKey: true })).toBe(true);
    expect(at().closest('tr')!.dataset['rowId']).toBe('b');
  });

  it('opens a node from its name, renames it with F2, and opens it from any cell with Ctrl', async () => {
    await show();
    cell('b').focus();
    expect(press('Enter')).toBe(false);
    expect(onOpen).toHaveBeenLastCalledWith({ nodeId: 'b' });
    go('ArrowDown', 'ArrowRight');
    press('Enter', { ctrlKey: true });
    expect(onOpen).toHaveBeenLastCalledWith({ nodeId: 'c' });
    expect(document.querySelector('.cell-inner[data-editing]')).toBeNull();
    go('ArrowLeft', 'F2');
    expect((at() as HTMLInputElement).value).toBe('Task c');
    fireEvent.change(at(), { target: { value: 'Task d' } });
    await act(async () => { press('Enter'); });
    expect(renameNode).toHaveBeenCalledWith(expect.objectContaining({ node_id: 'c', new_title: 'Task d' }));
    expect(at()).toBe(cell('c'));
  });

  it('leaves a cell of a field the type doesn’t have alone', async () => {
    rows = [task('a', 'open', { place: 'Shed' })];
    await show({ display_fields: ['place'] });
    cell('a', 'place').focus();
    go('Enter');
    fireEvent.click(cell('a', 'place').querySelector('.cell-inner')!);
    expect(document.querySelector('.cell-inner[data-editing]')).toBeNull();
    expect(at()).toBe(cell('a', 'place'));
  });

  it('renames with Enter where a click on a name does, as in the plugin', async () => {
    await show({}, { titleClick: 'rename' });
    cell('b').focus();
    go('Enter');
    expect((at() as HTMLInputElement).value).toBe('Task b');
    expect(onOpen).not.toHaveBeenCalled();
    go('Escape');
    expect(at()).toBe(cell('b'));
    press('Enter', { metaKey: true });
    expect(onOpen).toHaveBeenCalledWith({ nodeId: 'b' });
  });

  it('changes a value and is back on the cell, whether it was saved or not', async () => {
    await show();
    cell('a', 'status').focus();
    go('Enter');
    expect(at().getAttribute('role')).toBe('listbox');
    // The menu's own arrows.
    go('ArrowDown');
    await act(async () => { press('Enter'); });
    await waitFor(() => expect(cell('a', 'status').textContent).toContain('done'));
    expect(updateNode).toHaveBeenLastCalledWith(expect.objectContaining({ node_id: 'a', set_fields: { status: 'done' }, dry_run: false }));
    expect(at()).toBe(cell('a', 'status'));
    go('ArrowRight', 'Enter');
    expect(at().tagName).toBe('INPUT');
    // In the box, the arrows move the cursor.
    go('ArrowRight', 'ArrowDown');
    expect(at().tagName).toBe('INPUT');
    go('Escape');
    expect(at()).toBe(cell('a', 'note'));
  });

  it('changes a yes or no by key', async () => {
    await show();
    cell('a', 'urgent').focus();
    go('Enter');
    expect(at().textContent).toBe('false');
    go('ArrowLeft', 'ArrowLeft');
    expect(at().textContent).toBe('true');
    go('Escape');
    expect(at()).toBe(cell('a', 'urgent'));
    go('Enter', 'ArrowLeft');
    await act(async () => { fireEvent.click(at()); });
    await waitFor(() => expect(updateNode).toHaveBeenLastCalledWith(expect.objectContaining({ set_fields: { urgent: true }, dry_run: false })));
    expect(at()).toBe(cell('a', 'urgent'));
  });

  it('can try again after a refusal, or leave it', async () => {
    updateNode.mockResolvedValue({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Not that.', details: { field: 'note' } }, warnings: [] });
    await show();
    cell('a', 'note').focus();
    go('Enter');
    const box = at() as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'wrong' } });
    await act(async () => { press('Enter'); });
    expect(document.querySelector('.cell-error-msg')!.textContent).toBe('Not that.');
    expect(at()).toBe(box);
    fireEvent.change(box, { target: { value: 'still wrong' } });
    await act(async () => { press('Enter'); });
    expect(updateNode).toHaveBeenCalledTimes(2);
    go('Escape');
    expect(at()).toBe(cell('a', 'note'));
    expect(document.querySelector('.cell-error-msg')).toBeNull();
  });

  it('asks to confirm with a key of its own, never the Enter that made the change', async () => {
    updateNode.mockImplementation(async (asked: { set_fields: Record<string, unknown>; dry_run: boolean }) => ok(asked.dry_run
      ? { dry_run: true, preview: { coerced_state: { note: { field: 'note', value: 'x', original: 'y', source: 'provided', changed: true, coercion_code: 'STRING_COERCE' } }, fixable: [], orphan_fields: [] } }
      : { version: 2, coerced_state: { note: { value: 'x' } } }));
    await show();
    cell('a', 'note').focus();
    const change = async (): Promise<void> => { go('Enter'); fireEvent.change(at(), { target: { value: 'y' } }); await act(async () => { press('Enter'); }); };
    await change();
    expect(document.querySelector('.promote-pill')).not.toBeNull();
    expect(at()).toBe(cell('a', 'note'));
    go('Escape');
    expect(document.querySelector('.promote-pill')).toBeNull();
    await change();
    go('Enter');
    expect(at().textContent).toBe('Confirm');
    // The arrows stay in what is being decided.
    go('ArrowDown');
    expect(at().textContent).toBe('Confirm');
    expect(updateNode).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.click(at()); });
    expect(updateNode).toHaveBeenLastCalledWith(expect.objectContaining({ dry_run: false }));
    expect(at()).toBe(cell('a', 'note'));
  });

  it('picks rows with Space, and Escape goes to what can be done with them', async () => {
    await show();
    cell('a', 'note').focus();
    expect(press('Escape')).toBe(true);
    expect(press(' ')).toBe(false);
    go('ArrowDown');
    press(' ');
    expect(document.querySelector('.bulk-bar')!.textContent).toContain('2 selected');
    expect(at()).toBe(cell('b', 'note'));
    go('Escape');
    expect(at().closest('.bulk-bar')).not.toBeNull();
  });

  it('keeps its column past a section’s heading, and folds the section from there', async () => {
    rows = [task('a'), task('b', 'done')];
    const { onSpecChange } = await show({ group_by: 'status', display_fields: ['status', 'note'] });
    cell('a', 'note').focus();
    go('ArrowDown');
    expect(at().getAttribute('aria-label')).toBe('done section');
    go('ArrowDown');
    expect(at()).toBe(cell('b', 'note'));
    go('ArrowUp');
    fireEvent.click(at());
    expect(onSpecChange).toHaveBeenCalledWith(expect.objectContaining({ collapsed_groups: ['done'] }));
  });

  it('starts a new row from the line under the last', async () => {
    await show();
    cell('c').focus();
    go('ArrowDown', 'Enter');
    expect(at().closest('tr')!.className).toBe('draft-row');
    go('Escape');
    expect(at().className).toBe('draft-add-cell');
  });

  it('goes on from the row in its place when its own is gone, and by its node when it moved', async () => {
    const { reread } = await show();
    cell('b', 'note').focus();
    await reread([task('a'), task('c')]);
    expect(at()).toBe(cell('c', 'note'));
    await reread([task('c'), task('a')]);
    expect(at()).toBe(cell('c', 'note'));
    // Clicked away from: a later read takes nothing back.
    at().blur();
    await reread([task('a')]);
    expect(at()).toBe(document.body);
  });

  it('that can’t be changed goes through its names and links', async () => {
    rows = [task('a', 'open', { project: 'Project Alpha' }), task('b')];
    await show({ display_fields: ['status', 'project'] }, { readOnly: true });
    document.querySelector<HTMLElement>('td.c-title button')!.focus();
    go('ArrowRight');
    expect(at().textContent).toBe('Project Alpha');
    go('ArrowDown');
    expect(at().textContent).toBe('Task b');
    go('ArrowUp');
    expect(at().textContent).toBe('Project Alpha');
  });
});

describe('a list', () => {
  const names = (): Array<string | null> => [...document.querySelectorAll('.vtask')].map((row) => row.textContent);

  it('goes from task to task, and ticks with Space', async () => {
    const { reread } = await show({ kind: 'list', display_fields: ['status'] });
    document.querySelector<HTMLElement>('.vtask .viz-ref')!.focus();
    go('ArrowDown');
    expect(at().textContent).toBe('Task b');
    await act(async () => { expect(press(' ')).toBe(false); fireEvent.keyUp(at(), { key: ' ' }); });
    expect(updateNode).toHaveBeenCalledTimes(1);
    expect(updateNode).toHaveBeenCalledWith(expect.objectContaining({ node_id: 'b', set_fields: { status: 'done' } }));
    expect(onOpen).not.toHaveBeenCalled();
    // The list shows open tasks: the ticked one goes, and the next is where it was.
    await reread([task('a'), task('c')]);
    expect(names()).toHaveLength(2);
    expect(at().textContent).toBe('Task c');
    go('ArrowLeft', 'ArrowUp');
    expect(at().getAttribute('aria-label')).toBe('toggle Task a');
  });

  it('goes from a section’s heading to a task’s name, not its tick box', async () => {
    rows = [task('a'), task('b', 'done')];
    await show({ kind: 'list', group_by: 'status', display_fields: ['status'] });
    document.querySelector<HTMLElement>('.vsection-toggle')!.focus();
    go('ArrowDown');
    expect(at().textContent).toBe('Task a');
    go('ArrowLeft', 'ArrowDown', 'ArrowDown');
    expect(at().getAttribute('aria-label')).toBe('toggle Task b');
  });

  it('of a phone has its rows to go through too', async () => {
    await show({}, { phone: true });
    document.querySelector<HTMLElement>('.viz-prow')!.focus();
    go('ArrowDown');
    expect(at().textContent).toContain('Task b');
  });
});

describe('a kanban', () => {
  it('goes up and down in a column, across to the next, and moves a card with Shift', async () => {
    rows = [task('a'), task('b'), task('c', 'done')];
    await show({ kind: 'kanban', group_by: 'status', display_fields: ['status'] });
    const card = (id: string): HTMLElement => document.querySelector<HTMLElement>(`.kcard[data-row-id="${id}"] .kc-title button`)!;
    card('a').focus();
    go('ArrowDown');
    expect(at()).toBe(card('b'));
    // The end of the column, not on to the next.
    go('ArrowDown');
    expect(at()).toBe(card('b'));
    go('ArrowRight');
    expect(at()).toBe(card('c'));
    go('ArrowRight', 'ArrowLeft');
    expect(at()).toBe(card('a'));
    await act(async () => { press('ArrowRight', { shiftKey: true }); });
    expect(updateNode).toHaveBeenCalledWith(expect.objectContaining({ node_id: 'a', set_fields: { status: 'done' } }));
    expect(card('a').closest('.kcol')!.textContent).toContain('done');
    expect(at()).toBe(card('a'));
  });
});
