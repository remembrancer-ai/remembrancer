import { createRef, type RefObject } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { cursorCharRight, selectAll, selectCharLeft, selectCharRight, selectDocEnd } from '@codemirror/commands';
import type { EditorSelection } from '@codemirror/state';
import { runScopeHandlers, type Command, type EditorView } from '@codemirror/view';
import { MarkdownEditor } from '../src/note/editor.js';
import { foldHere, forgetFolds } from '../src/note/folds.js';

afterEach(() => { cleanup(); forgetFolds(); vi.unstubAllGlobals(); });

function open(text: string, plain = false) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  render(<MarkdownEditor id="n1" path="Notes/One.md" text={text} plain={plain} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />);
  const view = (): EditorView => handle.current!;
  const select = (selection: EditorSelection | { anchor: number; head?: number }, userEvent?: string): void => act(() => view().dispatch({ selection, ...(userEvent ? { userEvent } : {}) }));
  return {
    view, select,
    /** The cursor in the first place that says this; then the commands. */
    press: (at: string | null, ...commands: Command[]) => {
      if (at !== null) { const pos = view().state.doc.toString().indexOf(at.replace('|', '')); expect(pos).toBeGreaterThanOrEqual(0); select({ anchor: pos + at.indexOf('|') }); }
      act(() => { for (const command of commands) command(view()); });
    },
    /** `|` for the cursor; of a selection `[` or `]` is where it began, `<` or `>` where it goes. */
    seen: (): string => {
      const { doc, selection: { main: { anchor, head, from, to, empty } } } = view().state, text = doc.toString();
      return empty ? `${text.slice(0, head)}|${text.slice(head)}` : `${text.slice(0, from)}${anchor < head ? '[' : '<'}${text.slice(from, to)}${anchor < head ? '>' : ']'}${text.slice(to)}`;
    },
  };
}
const lines = (): string[] => [...document.querySelectorAll<HTMLElement>('.cm-line')].map((line) => (line.classList.contains('cm-item') ? `${line.style.getPropertyValue('--level')}${line.classList.contains('is-more') ? '+' : ''}` : ''));

it('keeps the cursor in the text of an item, off its bullet, number and box (#989)', () => {
  const { press, seen, select } = open('top\n- [ ] one\n  - two\n    more\n1. ten');
  press('top|', cursorCharRight);
  expect(seen()).toBe('top\n- [ ] |one\n  - two\n    more\n1. ten');
  // As Home does it.
  select({ anchor: 4 }, 'select');
  expect(seen()).toContain('- [ ] |one');
  press('one|', cursorCharRight);
  expect(seen()).toContain('  - |two');
  press('two|', cursorCharRight);
  expect(seen()).toContain('    |more');
  // A click beside the bullet, and never what a search or a jump goes to.
  select({ anchor: 0 });
  select({ anchor: seen().replace('|', '').indexOf('1.') }, 'select.pointer');
  expect(seen()).toContain('1. |ten');
  select({ anchor: 4 });
  expect(seen()).toContain('|- [ ] one');
});

it('goes over a bullet with Left, and past a fold to the text of the next item', () => {
  const { view, press, seen } = open('- a\n  - x\n- [ ] b');
  press('|b', (on) => runScopeHandlers(on, new KeyboardEvent('keydown', { key: 'ArrowLeft' }), 'editor'));
  expect(seen()).toBe('- a\n  - x|\n- [ ] b');
  press('- a|', foldHere, cursorCharRight);
  expect(seen()).toBe('- a\n  - x\n- [ ] |b');
  press(null, (on) => runScopeHandlers(on, new KeyboardEvent('keydown', { key: 'ArrowLeft' }), 'editor'));
  expect(seen()).toBe('- a|\n  - x\n- [ ] b');
  expect(view().state.doc.toString()).toBe('- a\n  - x\n- [ ] b');
});

it('takes whole items when a selection goes from one into another, and gives them back one by one', () => {
  const { press, seen } = open('Top\n\n- one\n  - two\n    more\n- three\n\nEnd');
  press('o|ne', selectCharRight);
  expect(seen()).toContain('- o[n>e');
  press(null, selectCharRight, selectCharRight);
  expect(seen()).toContain('- [one\n  - two\n    more>\n- three');
  press(null, selectCharRight);
  expect(seen()).toContain('- [one\n  - two\n    more\n- three>\n\nEnd');
  press(null, selectCharLeft);
  expect(seen()).toContain('- [one\n  - two\n    more>\n- three');
  press(null, selectCharLeft);
  expect(seen()).toContain('- [one>\n  - two');
  press('th|ree', (view) => { const { anchor } = view.state.selection.main; view.dispatch({ selection: { anchor, head: view.state.doc.lineAt(anchor).from }, userEvent: 'select' }); return true; });
  expect(seen()).toContain('- <th]ree');
  press(null, (view) => { view.dispatch({ selection: { anchor: view.state.selection.main.anchor, head: view.state.doc.toString().indexOf('wo') }, userEvent: 'select' }); return true; });
  expect(seen()).toContain('  - <two\n    more\n- three]');
  press(null, selectCharRight);
  expect(seen()).toContain('- <three]');
  // Out of the list it goes where it goes, and all of the text is all of it.
  press('o|ne', selectDocEnd);
  expect(seen()).toContain('- o[ne');
  press(null, selectAll);
  expect(seen()).toMatch(/^\[Top[^]*End>$/);
});

it('takes a folded item with what it hides, and leaves a selection made on a phone as it was put', () => {
  const { press, seen, select } = open('- a\n- b\n  - x\n- c');
  press('- b|', foldHere);
  press('- |a', (view) => { view.dispatch({ selection: { anchor: 2, head: 6 }, userEvent: 'select' }); return true; });
  expect(seen()).toBe('- [a\n- b\n  - x>\n- c');
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  select({ anchor: 3, head: 14 }, 'select');
  expect(seen()).toBe('- a[\n- b\n  - x\n> - c'.replace('> - c', '>- c'));
});

it('takes one line on three clicks, and not the item below it', () => {
  const { select, seen } = open('text\n- a\n- b\n');
  select({ anchor: 5, head: 9 }, 'select.pointer');
  expect(seen()).toBe('text\n- [a>\n- b\n');
  select({ anchor: 0, head: 5 }, 'select.pointer');
  expect(seen()).toBe('[text\n>- a\n- b\n');
});

it('says how deep each line of a list is, empty lines between items too', () => {
  open('- a\n  more\n\t- b\n\n\t- c\n\t\t- d\n\n> 1. e\n> 2. f\n\ntext');
  expect(lines()).toEqual(['0', '0+', '1', '1+', '1', '2', '', '0', '0', '', '']);
  expect([...document.querySelectorAll('.cm-prefix')].map((one) => one.textContent)).toEqual(['- ', '- ', '- ', '- ', '1. ', '2. ']);
  cleanup();
  // Its first bullet can be a little way in.
  open('  - a\n    - b\n\n>   1. c\n>\n>- d');
  expect([...document.querySelectorAll('.cm-prefix')].map((one) => one.textContent)).toEqual(['- ', '- ', '1. ', '- ']);
});

it('marks the place where the text of an empty item or line will start, for the cursor to stand at', () => {
  const places = (): string[] => [...document.querySelectorAll('.cm-start')].map((one) => one.closest('.cm-line')!.textContent!);
  // A box is drawn over its text.
  open('- a\n- \n  - [ ] \n\n1. b\n2. \n\n> - \n\ntext\n  ');
  expect(places()).toEqual(['- ', '  -  ', '2. ', '> - ']);
  cleanup();
  // An empty line indented into an item is drawn at its level, and the cursor keeps off the indent.
  const { press, seen } = open('- a\n  - b\n    \n\n  \n\n- c');
  expect(lines()).toEqual(['0', '1', '1+', '0+', '0+', '0+', '0']);
  expect(places()).toEqual(['    ', '  ']);
  press('b|', cursorCharRight);
  expect(seen()).toBe('- a\n  - b\n    |\n\n  \n\n- c');
  press(null, (on) => runScopeHandlers(on, new KeyboardEvent('keydown', { key: 'ArrowLeft' }), 'editor'));
  expect(seen()).toBe('- a\n  - b|\n    \n\n  \n\n- c');
});

it('leaves the plain text to the keys and the cursor it had', () => {
  const { press, seen } = open('- a\n  - b\n- c', true);
  expect(lines().join('')).toBe('');
  press('- a|', cursorCharRight);
  expect(seen()).toBe('- a\n|  - b\n- c');
  press('- |a', (view) => runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'ArrowLeft' }), 'editor'));
  expect(seen()).toBe('-| a\n  - b\n- c');
});

it('puts the cursor at the text on a click on a bullet, and ticks a box only when it is let go', () => {
  const { view, seen } = open('- a\n- [ ] b');
  fireEvent.mouseDown(document.querySelectorAll('.cm-prefix')[0]!, { button: 0 });
  fireEvent.mouseUp(document, { button: 0 });
  expect(seen()).toBe('- |a\n- [ ] b');
  const box = document.querySelector('.cm-task')!;
  fireEvent.mouseDown(box, { button: 0 });
  expect(view().state.doc.line(2).text).toBe('- [ ] b');
  fireEvent.mouseUp(box, { button: 0 });
  fireEvent.click(box);
  expect(view().state.doc.line(2).text).toBe('- [x] b');
  expect(seen()).toBe('- |a\n- [x] b');
});
