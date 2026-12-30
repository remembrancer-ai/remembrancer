import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { holdKeysWhileListOpen } from '@vault/chat-ui/select';
import { LinkPicker, type NoteCandidate } from '../../src/form/LinkPicker.js';

afterEach(cleanup);
const note = (label: string): NoteCandidate => ({ link: `[[${label}]]`, label, folder: '' });

describe('LinkPicker with an answer that comes later (#1030)', () => {
  const setup = () => {
    const waiting = new Map<string, (notes: NoteCandidate[]) => void>();
    const search = vi.fn((text: string) => new Promise<NoteCandidate[]>((resolve) => { waiting.set(text, resolve); }));
    const onChange = vi.fn();
    render(<LinkPicker label="Project" many={false} value={[]} search={search} onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Project' });
    const answer = (text: string, notes: NoteCandidate[]) => act(async () => { waiting.get(text)!(notes); });
    return { search, onChange, box, answer };
  };

  it('asks once for each text, and drops an answer to an earlier one', async () => {
    const { search, box, answer } = setup();
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'ac' } });
    fireEvent.change(box, { target: { value: 'acm' } });
    await answer('acm', [note('Acme')]);
    await answer('ac', [note('Pacific')]);
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Acme']);
    expect(search.mock.calls.map(([text]) => text)).toEqual(['', 'ac', 'acm']);
  });

  it('holds Enter until the answer, and never takes a note found for an earlier text', async () => {
    const { onChange, box, answer } = setup();
    fireEvent.focus(box);
    await answer('', [note('Northwind')]);
    fireEvent.change(box, { target: { value: 'acm' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    await answer('acm', [note('Acme')]);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(['[[Acme]]']);
  });

  it('links to a node of the name typed when none is found', async () => {
    const { onChange, box, answer } = setup();
    fireEvent.change(box, { target: { value: 'Project Alpha' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await answer('Project Alpha', []);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(['[[Project Alpha]]']);
  });
});

it('keeps the keys while its list is in view, so Escape closes the list and not the dialog (#1017)', () => {
  let held = 0;
  holdKeysWhileListOpen(() => { held += 1; return () => { held -= 1; }; });
  render(<LinkPicker label="Project" many={false} value={[]} search={(text) => (text === 'zz' ? [] : [note('Acme')])} onChange={vi.fn()} />);
  const box = screen.getByRole('combobox', { name: 'Project' });
  expect(held).toBe(0);
  fireEvent.focus(box);
  expect(held).toBe(1);
  // Nothing found is nothing to close: the key is the dialog's.
  fireEvent.change(box, { target: { value: 'zz' } });
  expect(held).toBe(0);
  fireEvent.change(box, { target: { value: 'ac' } });
  expect(held).toBe(1);
  fireEvent.keyDown(box, { key: 'Escape' });
  expect([held, screen.queryByRole('listbox')]).toEqual([0, null]);
  holdKeysWhileListOpen(() => () => {});
});
