import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { engine } from '../src/lib/server.js';
import { FieldPage } from '../src/schema/field-page.js';
import { choose } from '../../chat-ui/test/choose.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** What Engine makes of the lists: each value as it is, and joined with commas or on lines of their own. */
const lists = (values: unknown[][]) => (args: Record<string, unknown>) => ({ preview: true, affected_nodes: values.length, uncoercible: [], would_orphan: 0,
  coercible: values.map((value, i) => ({ node_id: `n${i}`, old_value: value, new_value: value.length === 0 ? null : value.join(args['join_lists'] === 'lines' ? '\n' : ', ') })) });

/** Opens "Change the field type…" for a field, and gives what is sent to change it. */
async function changing(field: Record<string, unknown>, reply: (args: Record<string, unknown>) => unknown) {
  const sent: Array<Record<string, unknown>> = [];
  vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
    if (name === 'update-global-field') { sent.push(args as never); return { data: ((args as { confirm?: true }).confirm ? { operation_id: 'op' } : reply(args as never)) as never, warnings: [] }; }
    return { data: (name === 'list-field-values' ? { values: [], total_nodes: 0, total_distinct: 0 }
      : { name: 'points', enum_values: null, enum_groups: null, claimed_by_types: [], node_count: 3, orphan_count: 0, required: false, default_value: null, ...field }) as never, warnings: [] };
  });
  render(<FieldPage name="points" onMoved={() => {}} onGone={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'More' }));
  fireEvent.click(await screen.findByText('Change the field type…'));
  return sent;
}
const examples = (): Array<string | null> => [...document.querySelectorAll('.wa-becomes li')].map((item) => item.textContent);

it('shows what lists of several items become, joined with commas or one on each line, and changes them so (#1075)', async () => {
  const sent = await changing({ field_type: 'list', list_item_type: 'string' }, lists([['Rent'], [], ['Call Sam', 'Ask Ada']]));
  choose(screen.getByLabelText('New field type'), 'string');
  fireEvent.click(screen.getByText('Preview'));
  expect(await screen.findByText('3 values of 3 can be converted to text.')).toBeTruthy();
  // One with several items first: it is what the choice is about.
  expect(examples()).toEqual(['Call Sam, Ask Ada', 'Rent']);
  expect((screen.getByLabelText('With commas between them') as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByLabelText('Each on a line of its own'));
  await waitFor(() => expect(examples()).toEqual(['Call Sam\nAsk Ada', 'Rent']));
  fireEvent.click(screen.getByText('Change it'));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ name: 'points', field_type: 'string', join_lists: 'lines', confirm: true }));
  expect(sent.map((args) => args['join_lists'])).toEqual(['commas', 'lines', 'lines']);
});

it('does not ask how to join when every node has one item', async () => {
  await changing({ field_type: 'list', list_item_type: 'string' }, lists([['Rent'], ['Call Sam']]));
  choose(screen.getByLabelText('New field type'), 'string');
  fireEvent.click(screen.getByText('Preview'));
  await screen.findByText('2 values of 2 can be converted to text.');
  expect(document.querySelector('input[type=radio]')).toBeNull();
  expect(examples()).toEqual(['Rent', 'Call Sam']);
});

it('shows how other values change, and only those that do', async () => {
  const sent = await changing({ field_type: 'string', list_item_type: null }, () => ({ preview: true, affected_nodes: 2, uncoercible: [], would_orphan: 0,
    coercible: [{ node_id: 'a', old_value: '2026-01-02', new_value: '2026-01-02' }, { node_id: 'b', old_value: 'Jan 5 2026', new_value: '2026-01-05' }] }));
  choose(screen.getByLabelText('New field type'), 'date');
  fireEvent.click(screen.getByText('Preview'));
  await screen.findByText('2 values of 2 can be converted to date.');
  expect(examples()).toEqual(['Jan 5 2026 becomes 2026-01-05']);
  expect(sent[0]).not.toHaveProperty('join_lists');
});

it('shows what defaults become, and asks before it removes one that can’t be converted (#1108)', async () => {
  const sent = await changing({ field_type: 'string', list_item_type: null, default_value: 'soon' }, () => ({ preview: true, affected_nodes: 0, coercible: [], uncoercible: [], would_orphan: 0,
    defaults: { coercible: [{ type: 'task', old_value: 'Jan 5 2026', new_value: '2026-01-05' }], uncoercible: [{ type: null, value: 'soon', reason: 'no date' }] } }));
  choose(screen.getByLabelText('New field type'), 'date');
  fireEvent.click(screen.getByText('Preview'));
  expect(await screen.findByText('The default, soon, can’t be converted.')).toBeTruthy();
  expect(screen.getByText('The default of task, Jan 5 2026, becomes 2026-01-05.')).toBeTruthy();
  const apply = screen.getByText('Change it').closest('button')!;
  expect(apply.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/Remove the default that can’t be converted/));
  expect(apply.disabled).toBe(false);
  fireEvent.click(apply);
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ field_type: 'date', confirm: true, discard_uncoercible: true }));
});
