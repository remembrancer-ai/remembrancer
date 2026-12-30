// @vitest-environment jsdom
/**
 * A text with a link in it is edited as its file has it (#1107). The Engine gives the value with the
 * link's bare name and, beside it, the text as written: changing the first and saving it took the
 * brackets out of the file, and with them the link.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CurrentNode, Schema } from '@vault/query-core';
import { makeClient } from '@vault/query-core';
import { plainFields } from '../src/node-values.js';
import { NoteFields } from '../src/NoteEditor.js';
import { useVizCellEdit, type VizCellEditAPI } from '../src/use-viz-cell-edit.js';
import { VizClientProvider } from '../src/viz-client-context.js';
import { nodeRowToVizRow } from '../src/use-viz-expand.js';
import { VizCard } from '../src/VizCard.js';
import { VizTable } from '../src/VizTable.js';
import type { VizRow } from '../src/viz-spec.js';

afterEach(() => cleanup());

const field = (name: string, type: string, more: object = {}) => ({ name, type, required: false, default_value: null, ui: null, ...more });
const SCHEMA = { name: 'plan', display_name: 'Plan', fields: [field('points', 'string'), field('stage', 'enum', { enum_values: ['Open', 'Closed'] }), field('topics', 'list', { list_item_type: 'string' })] } as Schema;
const VALUES = { points: 'Ask Ada for Garden plan', stage: 'Open', topics: ['see Garden plan', 'pots'] };
const WRITTEN = { points: 'Ask Ada for [[Garden plan|the plan]]', stage: '[[Open]]', topics: ['see [[Garden plan]]', 'pots'] };

/** An Engine that takes every change as it is given, and refuses one while `stale` holds what to say of it. */
function engine() {
  const state = { sent: [] as unknown[], stale: null as object | null, node: null as object | null };
  const answer = (args: Record<string, unknown>): object => {
    if (state.stale) return { ok: false, error: { code: 'STALE_NODE', message: 'changed', details: state.stale } };
    const [[name, value]] = Object.entries(args.set_fields as object) as [[string, unknown]];
    const coerced_state = { [name]: { field: name, value, original: value, source: 'provided', changed: false } };
    if (args.dry_run) return { ok: true, data: { dry_run: true, preview: { node_id: 'n1', file_path: '', title: '', types: ['plan'], coerced_state, fixable: [], orphan_fields: [] } } };
    state.sent.push(args.set_fields);
    return { ok: true, data: { node_id: 'n1', file_path: '', title: '', types: ['plan'], coerced_state, orphan_fields: [], version: (args.expected_version as number) + 1 } };
  };
  const call = vi.fn(async ({ name, arguments: args = {} }: { name: string; arguments?: Record<string, unknown> }): Promise<CallToolResult> => {
    const reply = name === 'update-node' ? answer(args) : name === 'get-node' ? { ok: true, data: state.node }
      : name === 'query-nodes' ? { ok: true, data: { nodes: [ROW], total: 1 } } : name === 'describe-schema' ? { ok: true, data: SCHEMA } : name === 'list-field-values' ? { ok: true, data: { values: [] } } : { ok: false, error: { code: 'UNKNOWN', message: name } };
    return { content: [{ type: 'text', text: JSON.stringify({ warnings: [], ...reply }) }] };
  });
  return { state, call };
}

function Table({ row, call, api }: { row: VizRow; call: ReturnType<typeof engine>['call']; api: { now?: VizCellEditAPI } }) {
  const [client] = React.useState(() => makeClient(call));
  api.now = useVizCellEdit(client);
  return <VizTable rows={[row]} displayFields={['points', 'stage', 'topics']} schema={SCHEMA} editable edit={api.now} />;
}
const ROW: VizRow = { id: 'n1', title: 'Monday call', file_path: 'Monday call.md', types: ['plan'], version: 4, fields: VALUES, written_fields: WRITTEN };
const box = () => document.querySelector<HTMLInputElement>('.cell-input')!;
/** Changes what the open box says and leaves it. */
async function write(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  await act(async () => { fireEvent.blur(box()); });
}

describe('a text that holds a link', () => {
  it('opens in a table as it is written, is saved so, and reads as before in its cell', async () => {
    const { state, call } = engine(), api: { now?: VizCellEditAPI } = {};
    render(<VizClientProvider call={call}><Table row={ROW} call={call} api={api} /></VizClientProvider>);
    fireEvent.click(screen.getByText('Ask Ada for Garden plan'));
    expect(box().value).toBe('Ask Ada for [[Garden plan|the plan]]');
    await write('Ask Ada for [[Garden plan|the plan]] today');
    await waitFor(() => expect(state.sent).toEqual([{ points: 'Ask Ada for [[Garden plan|the plan]] today' }]));
    // Changed once more, before the table has read the node again.
    fireEvent.click(await screen.findByText('Ask Ada for Garden plan today'));
    expect(box().value).toBe('Ask Ada for [[Garden plan|the plan]] today');
    await write('Ask [[Bo Lind]]');
    await waitFor(() => expect(state.sent).toHaveLength(2));
    expect(state.sent[1]).toEqual({ points: 'Ask [[Bo Lind]]' });
  });

  it('opens as it is written in a table loaded from the Engine, and in one under a row of it', async () => {
    const { state, call } = engine();
    render(<VizClientProvider call={call}><VizCard spec={{ kind: 'table', title: 'Plans', query: { types: ['plan'] }, display_fields: ['points'] }} onSpecChange={() => {}} /></VizClientProvider>);
    fireEvent.click(await screen.findByText('Ask Ada for Garden plan'));
    await waitFor(() => { if (!box()) fireEvent.click(screen.getByText('Ask Ada for Garden plan')); expect(box().value).toBe('Ask Ada for [[Garden plan|the plan]]'); });
    await write('Ask [[Bo Lind]]');
    await waitFor(() => expect(state.sent).toEqual([{ points: 'Ask [[Bo Lind]]' }]));
    expect(nodeRowToVizRow({ ...ROW, version: 4, field_count: 3 })).toEqual(ROW);
    expect(nodeRowToVizRow({ ...ROW, version: 4, field_count: 3, written_fields: undefined })).not.toHaveProperty('written_fields');
  });

  it('keeps a map with keys named value and written whole when the refusal shows the node', async () => {
    const { state, call } = engine(), api: { now?: VizCellEditAPI } = {};
    render(<VizClientProvider call={call}><Table row={ROW} call={call} api={api} /></VizClientProvider>);
    const effort = { value: 'A', written: 'B' };
    state.stale = { current_node: { ...ROW, version: 9, body: '', fields: { ...VALUES, effort } } };
    fireEvent.click(screen.getByText('Ask Ada for Garden plan'));
    await write('Mine');
    await act(async () => { await api.now!.reloadRow(ROW); });
    expect(api.now!.cellValue(ROW, 'effort')).toEqual(effort);
    expect(api.now!.writtenValue!(ROW, 'effort')).toBeUndefined();
  });

  it('is found for a field with the name of something every object has, and only there', () => {
    const { call } = engine();
    const detail = (value: string, written?: string) => ({ value, type: 'text', source: 'frontmatter', ...(written ? { written } : {}) });
    const fields = { constructor: detail('Ask Plan', 'Ask [[Plan]]'), toString: detail('Plain') };
    const node = { id: 'n1', title: 'Monday call', file_path: 'Monday call.md', types: [], version: 4, body: '', fields } as unknown as CurrentNode;
    render(<VizClientProvider call={call}><NoteFields node={node} fields={[field('constructor', 'string'), field('toString', 'string')] as Schema['fields']} values={plainFields(node.fields)} onCommitted={() => {}} onReload={() => {}} /></VizClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Edit constructor' }));
    expect(box().value).toBe('Ask [[Plan]]');
    fireEvent.click(screen.getByRole('button', { name: 'Edit toString' }));
    expect(box().value).toBe('Plain');
  });

  it.each(['with the refusal', 'by get-node'])('opens as the node has it now once a refused change was looked at again, read %s', async (how) => {
    const { state, call } = engine(), api: { now?: VizCellEditAPI } = {};
    render(<VizClientProvider call={call}><Table row={ROW} call={call} api={api} /></VizClientProvider>);
    const now = { ...ROW, version: 9, body: '', fields: { ...VALUES, points: 'Ask Cy' }, written_fields: { points: 'Ask [[Cy]]' } };
    state.stale = how === 'by get-node' ? {} : { current_node: now };
    state.node = { ...now, written_fields: undefined, fields: { points: { value: 'Ask Cy', type: 'text', source: 'frontmatter', written: 'Ask [[Cy]]' } } };
    fireEvent.click(screen.getByText('Ask Ada for Garden plan'));
    await write('Mine');
    state.stale = null;
    await act(async () => { await api.now!.reloadRow(ROW); });
    fireEvent.click(await screen.findByText('Ask Cy'));
    expect(box().value).toBe('Ask [[Cy]]');
  });

  it('opens on the node page as it is written; a choice and a list open as they did', async () => {
    const { state, call } = engine();
    const fields = Object.fromEntries(Object.entries(VALUES).map(([name, value]) => [name, { value, type: 'text', source: 'frontmatter', written: WRITTEN[name as keyof typeof WRITTEN] }]));
    const node: CurrentNode = { id: 'n1', title: 'Monday call', file_path: 'Monday call.md', types: ['plan'], version: 4, body: '', fields };
    render(<VizClientProvider call={call}><NoteFields node={node} fields={SCHEMA.fields} values={plainFields(fields)} onCommitted={() => {}} onReload={() => {}} /></VizClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Edit topics' }));
    expect(document.querySelector('.ref-list-chip-label')!.textContent).toBe('see Garden plan');
    fireEvent.keyDown(document.querySelector('.cell-choices-find')!, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit stage' }));
    expect(document.body.textContent).not.toContain('[[');
    fireEvent.click(screen.getByRole('button', { name: 'Edit points' }));
    expect(box().value).toBe('Ask Ada for [[Garden plan|the plan]]');
    await write('Ask [[Bo Lind]]');
    await waitFor(() => expect(state.sent).toEqual([{ points: 'Ask [[Bo Lind]]' }]));
    expect(screen.getByRole('button', { name: 'Edit points' }).textContent).toBe('Ask Bo Lind');
  });
});
