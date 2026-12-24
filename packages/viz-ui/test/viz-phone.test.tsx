// @vitest-environment jsdom
/** VizCard's `phone`: a table's rows as a list, the toolbar's menus as sheets, and picking rows by a tap. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Envelope, QueryArgs, Schema, TypeSummary } from '@vault/query-core';

vi.mock('../src/use-viz-refs.js', () => ({ useVizRefFields: vi.fn(() => new Set<string>()) }));

import { _resetCachesForTest } from '../src/use-viz-schema.js';
import { composeFromState, initVizQueryState, reduceVizQuery } from '../src/use-viz-query.js';
import { VizCardView } from '../src/VizCard.js';
import { VizClientProvider } from '../src/viz-client-context.js';
import type { VizRow, VizSpec } from '../src/viz-spec.js';

const field = (name: string, type: string, more: object = {}) => ({ name, type, required: false, default_value: null, ...more });
const TASK = { name: 'task', display_name: 'Task', fields: [field('due', 'date'), field('priority', 'enum', { enum_values: ['low', 'high'] }), field('status', 'enum', { enum_values: ['open', 'done'] }), field('notes', 'string')] } as unknown as Schema;
const ok = <T,>(data: T): Envelope<T> => ({ ok: true, data, warnings: [] });
const client = {
  describeSchema: vi.fn(async () => ok(TASK)), listTypes: vi.fn(async () => ok<TypeSummary[]>([{ type: 'task', count: 5, has_schema: true, claim_count: null }])),
  queryNodes: vi.fn(), describeGlobalField: vi.fn(), listFieldValues: vi.fn(), updateNode: vi.fn(), renameNode: vi.fn(), getNode: vi.fn(), createNode: vi.fn(), deleteNode: vi.fn(), batchMutate: vi.fn(),
};
beforeEach(() => { _resetCachesForTest(); vi.useFakeTimers({ now: new Date('2026-12-23T15:00:00Z'), toFake: ['Date'] }); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const ROWS: VizRow[] = [['Alpha', { status: 'open', priority: 'high', due: '2026-12-24' }], ['Bravo', { status: 'done', due: '2027-01-05T09:00' }]].map(([id, fields]) => ({ id, title: id, file_path: `${id as string}.md`, types: ['task'], fields }) as VizRow);
const SPEC: VizSpec = { kind: 'table', title: 'Tasks', query: { types: ['task'], limit: 50 }, display_fields: ['status', 'priority', 'due'], group_by: 'status' };

function card(over: { selecting?: boolean; total?: number; spec?: VizSpec; kind?: VizSpec['kind'] } = {}) {
  const onSpecChange = vi.fn<(next: VizSpec) => void>(), onOpenPreview = vi.fn();
  const view = (selecting = over.selecting) => createElement(VizClientProvider, { client, timeZone: 'UTC', children: (
    <VizCardView spec={over.spec ?? { ...SPEC, group_by: undefined }} kind={over.kind ?? 'table'} rows={ROWS} total={over.total ?? 2} loading={false} error={null} onKind={vi.fn()} onRefresh={vi.fn()}
      onSpecChange={onSpecChange} onOpenPreview={onOpenPreview} presentation="pane" phone selecting={selecting} />) as ReactNode });
  const shown = render(view());
  return { onSpecChange, onOpenPreview, select: (on: boolean) => shown.rerender(view(on)) };
}

it('lists rows by name with one line of what the view shows, and opens one with a tap', async () => {
  const { onOpenPreview } = card();
  expect(screen.queryByRole('table')).toBeNull();
  const row = await screen.findByRole('button', { name: /^Alpha/ });
  await waitFor(() => expect(row.textContent).toContain('high · due Dec 24'));
  expect(screen.getByRole('button', { name: /^Bravo/ }).textContent).toContain('due Jan 5, 2027');
  fireEvent.click(row);
  expect(onOpenPreview).toHaveBeenCalledWith({ nodeId: 'Alpha' });
});

it('picks rows by a tap while selecting, and forgets them after', async () => {
  const { onOpenPreview, select } = card({ selecting: true });
  fireEvent.click(await screen.findByRole('checkbox', { name: /^Alpha/ }));
  expect(screen.getByRole('checkbox', { name: /Alpha/ }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText('1 selected')).toBeTruthy();
  expect(onOpenPreview).not.toHaveBeenCalled();
  select(false);
  expect(screen.queryByText('1 selected')).toBeNull();
  select(true);
  expect(screen.getByRole('checkbox', { name: /Alpha/ }).getAttribute('aria-checked')).toBe('false');
});

it.each(['table', 'list', 'kanban', 'calendar'] as const)('asks for more where the limit cut a %s off', async (kind) => {
  const { onSpecChange } = card({ total: 120, kind });
  fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
  expect(onSpecChange.mock.lastCall![0].query).toMatchObject({ types: ['task'], limit: 100 });
});

it('sorts by a field of the view, which a table has its column headings for', async () => {
  const { onSpecChange } = card();
  fireEvent.click(await screen.findByRole('button', { name: /^Sort/ }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Sort' })).getByText('due'));
  expect(onSpecChange.mock.lastCall![0]).toMatchObject({ column_sort: { field: 'due' } });
});

it('gives the toolbar back while a search stays on', async () => {
  card({ spec: { ...SPEC, group_by: undefined, query: { ...SPEC.query, query: 'boat' } } });
  // A saved search doesn't start with the other buttons hidden.
  fireEvent.click(await screen.findByRole('button', { name: 'Search: boat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
  fireEvent.click(screen.getByRole('button', { name: 'Search: boat' }));
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  expect(screen.getByRole('button', { name: 'Search: boat' })).toBeTruthy();
});

it('opens Filter as a sheet that offers the fields of the view, and says how many results are left', async () => {
  const { onSpecChange } = card();
  fireEvent.click(await screen.findByRole('button', { name: /^Filter/ }));
  const sheet = within(screen.getByRole('dialog', { name: 'Filters' }));
  await sheet.findByText('Any status');
  expect([...document.querySelectorAll('.fchip-offer-any')].map((offer) => offer.textContent)).toEqual(['Any status', 'Any priority', 'Any date']);
  expect((sheet.getByRole('button', { name: 'Clear all' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(sheet.getByText('Any status'));
  fireEvent.click(await sheet.findByRole('button', { name: 'done' }));
  expect(JSON.stringify(onSpecChange.mock.lastCall![0].query)).toContain('done');
  fireEvent.click(sheet.getByRole('button', { name: 'Clear all' }));
  expect(onSpecChange.mock.lastCall![0].query).toMatchObject({ types: ['task'], limit: 50 });
  expect(JSON.stringify(onSpecChange.mock.lastCall![0].query)).not.toContain('done');
  fireEvent.click(sheet.getByRole('button', { name: 'Show 2 results' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('clears the filters and keeps the types, the search and the limit', () => {
  const args = { where: { any: [{ types: ['task'] }, { types: ['meeting'] }] }, query: 'boat', title_contains: 'x', path_prefix: 'Projects/', fields: { status: { eq: 'open' } }, limit: 20 } as unknown as QueryArgs;
  const cleared = composeFromState(reduceVizQuery(initVizQueryState(args), { type: 'clearFilters' }), null);
  expect(cleared).toMatchObject({ where: { any: [{ types: ['task'] }, { types: ['meeting'] }] }, query: 'boat', limit: 20 });
  for (const gone of ['title_contains', 'path_prefix', 'fields']) expect(cleared).not.toHaveProperty(gone);
});
