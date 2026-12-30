import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Select, holdKeysWhileListOpen } from '../src/select/index.js';

const OPTIONS = ['open', 'in-progress', 'blocked', 'backlog', 'done'].map((value) => ({ value, label: value }));

function setup(props: Partial<Parameters<typeof Select>[0]> = {}) {
  const onChange = vi.fn();
  const outside = vi.fn();
  function Live() {
    const [value, setValue] = useState(props.value ?? 'open');
    return <Select label="Status" options={OPTIONS} {...props} value={value} onChange={(next) => { onChange(next); setValue(next); }} />;
  }
  render(<div onKeyDown={(event) => outside(event.key)}><label><span>Status of it</span><Live /></label><button type="button">Elsewhere</button></div>);
  return { onChange, outside, box: screen.getByRole<HTMLButtonElement>('combobox', { name: 'Status' }) };
}
const at = (): string | null => {
  const id = screen.getByRole('combobox').getAttribute('aria-activedescendant');
  return id === null ? null : document.getElementById(id)!.textContent;
};
const press = (box: HTMLElement, ...keys: string[]): void => keys.forEach((key) => fireEvent.keyDown(box, { key }));

describe('Select', () => {
  afterEach(cleanup);

  it('says what is chosen, and opens to a list with that one marked', () => {
    const { box } = setup({ value: 'blocked' });
    expect(box.textContent).toBe('blocked');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(box);
    expect(screen.getAllByRole('option').map((one) => one.textContent)).toEqual(OPTIONS.map((one) => one.label));
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('blocked');
    expect(at()).toBe('blocked');
  });

  it('a press on an option chooses it once and closes the list, inside a label too', () => {
    const { box, onChange } = setup();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('option', { name: 'done' }));
    expect(onChange.mock.calls).toEqual([['done']]);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box.textContent).toBe('done');
  });

  it('choosing what is chosen already changes nothing', () => {
    const { box, onChange } = setup();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('option', { name: 'open' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('is worked with the arrows, Home, End, Enter and Space, stopping at the ends', () => {
    const { box, onChange } = setup();
    press(box, 'ArrowDown');
    expect(at()).toBe('open');
    press(box, 'ArrowUp'); expect(at()).toBe('open');
    press(box, 'ArrowDown', 'ArrowDown'); expect(at()).toBe('blocked');
    press(box, 'End', 'ArrowDown'); expect(at()).toBe('done');
    press(box, 'Home'); expect(at()).toBe('open');
    press(box, 'ArrowDown', 'Enter');
    expect(onChange.mock.calls).toEqual([['in-progress']]);
    press(box, ' ', 'End', ' ');
    expect(onChange.mock.calls).toEqual([['in-progress'], ['done']]);
  });

  it('finds an option by the start of its name, and the next one by the same letter again', () => {
    const { box, onChange } = setup();
    fireEvent.keyDown(box, { key: 'b' }); expect(at()).toBe('blocked');
    fireEvent.keyDown(box, { key: 'b' }); expect(at()).toBe('backlog');
    press(box, 'Escape');
    press(box, 'b', 'a', 'c'); expect(at()).toBe('backlog');
    press(box, 'Escape', 'z'); expect(at()).toBe('open');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Escape closes the list and goes no further; with the list closed it is not ours', () => {
    const { box, onChange, outside } = setup();
    press(box, 'ArrowDown', 'ArrowDown', 'Escape');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
    press(box, 'Escape');
    expect(outside.mock.calls).toEqual([['Escape']]);
  });

  it('tells the app when a list opens and when it closes', () => {
    const closed = vi.fn();
    const opened = vi.fn(() => closed);
    holdKeysWhileListOpen(opened);
    const { box } = setup();
    expect(opened).not.toHaveBeenCalled();
    press(box, 'ArrowDown', 'ArrowDown');
    expect([opened.mock.calls.length, closed.mock.calls.length]).toEqual([1, 0]);
    press(box, 'Escape');
    expect([opened.mock.calls.length, closed.mock.calls.length]).toEqual([1, 1]);
    fireEvent.click(box);
    cleanup();
    expect([opened.mock.calls.length, closed.mock.calls.length]).toEqual([2, 2]);
    holdKeysWhileListOpen(() => () => {});
  });

  it('shows an entry that is off, and passes it by', () => {
    const off = OPTIONS.map((one) => (['open', 'blocked', 'done'].includes(one.value) ? { ...one, disabled: true } : one));
    const { box, onChange } = setup({ value: 'in-progress', options: off });
    fireEvent.click(box);
    expect(screen.getAllByRole('option')).toHaveLength(5);
    fireEvent.click(screen.getByRole('option', { name: 'blocked' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(at()).toBe('in-progress');
    press(box, 'ArrowUp'); expect(at()).toBe('in-progress');
    press(box, 'ArrowDown'); expect(at()).toBe('backlog');
    press(box, 'End'); expect(at()).toBe('backlog');
    press(box, 'Home'); expect(at()).toBe('in-progress');
    press(box, 'b'); expect(at()).toBe('backlog');
  });

  it('puts the entries of a group under its name', () => {
    const { box } = setup({ options: OPTIONS.map((one, i) => (i === 0 ? one : { ...one, group: i < 3 ? 'To do' : 'Later' })) });
    fireEvent.click(box);
    expect(screen.getAllByRole('group').map((one) => [one.getAttribute('aria-label'), one.querySelectorAll('[role=option]').length])).toEqual([['To do', 2], ['Later', 2]]);
    press(box, 'ArrowDown', 'ArrowDown', 'ArrowDown');
    expect(at()).toBe('backlog');
  });

  it('leaves key combinations to the page, and Tab chooses on its way out', () => {
    const { box, onChange, outside } = setup();
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(outside).toHaveBeenCalledWith('Enter');
    expect(screen.queryByRole('listbox')).toBeNull();
    press(box, 'ArrowDown', 'ArrowDown');
    expect(fireEvent.keyDown(box, { key: 'Tab' })).toBe(true);
    expect(onChange.mock.calls).toEqual([['in-progress']]);
  });

  it('closes without a change when the press is elsewhere or the focus goes', () => {
    const { box, onChange } = setup();
    fireEvent.click(box);
    fireEvent.pointerDown(screen.getByText('Elsewhere'));
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(box);
    fireEvent.blur(box);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the placeholder while nothing is chosen, and does not open when it is off or empty', () => {
    const { box } = setup({ value: '', placeholder: 'Choose a field' });
    expect(box.textContent).toBe('Choose a field');
    cleanup();
    const off = setup({ disabled: true }).box;
    fireEvent.click(off);
    expect(screen.queryByRole('listbox')).toBeNull();
    cleanup();
    fireEvent.click(setup({ options: [] }).box);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
