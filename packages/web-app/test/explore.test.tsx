import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';
import { neighbours } from '../src/note/panels.js';
import { queryText, viewFromAddress } from '../src/pages/explore.js';
import { useBoardPicker } from '../src/ui/board-picker.js';

afterEach(cleanup);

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

it('lists a note linked several ways once', () => {
  expect(neighbours({
    'wiki-link': [{ target_id: 'a', target_title: 'Acme', context: 'met [[Acme]]' }, { target_id: null, target_title: 'Not yet' }],
    company: [{ target_id: 'a', target_title: 'Acme' }],
  }, 'target')).toEqual([
    { id: 'a', title: 'Acme', relations: ['company'], context: 'met [[Acme]]' },
    { id: null, title: 'Not yet', relations: [], context: '' },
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
