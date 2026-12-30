import { createRef, type RefObject } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { EditorView } from '@codemirror/view';
import { MarkdownEditor } from '../src/note/editor.js';

beforeEach(() => { vi.spyOn(window, 'open').mockReturnValue(null); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** The text of a line without what is hidden in it. */
function seen(line: Element): string {
  const copy = line.cloneNode(true) as Element;
  for (const gone of copy.querySelectorAll('.cm-gone')) gone.remove();
  return copy.textContent!;
}

function open(text: string, plain = false) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  const on = { onType: vi.fn(), onOpenLink: vi.fn() };
  render(<MarkdownEditor id="n1" path="Notes/One.md" text={text} plain={plain} handle={handle} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} {...on} />);
  const view = (): EditorView => handle.current!;
  return {
    view, ...on,
    lines: () => [...document.querySelectorAll('.cm-line')].map(seen),
    /** The cursor `off` into the first place that says this, or a selection from there to `to`. */
    write: (at: string, to?: string) => act(() => {
      const place = (marked: string): number => { const text = marked.replace('|', ''), pos = view().state.doc.toString().indexOf(text); expect(pos, text).toBeGreaterThanOrEqual(0); return pos + marked.indexOf('|'); };
      view().focus();
      view().dispatch({ selection: { anchor: place(at), head: place(to ?? at) } });
    }),
  };
}
const link = (name: string): HTMLElement => [...document.querySelectorAll<HTMLElement>('.cm-follow')].find((one) => one.textContent === name)!;

it('hides the marks of what is formatted, and leaves the text as it is (#989)', () => {
  const text = '# Plan #\n\nA **b**, *c*, ***d***, ~~e~~, `f`, [g](https://example.com "T"), <https://h.example> and 2 \\* 3\n\n## With **i**\n\nend';
  const { lines, view, onType } = open(text);
  expect(lines()).toEqual(['Plan', '', 'A b, c, d, e, f, g, https://h.example and 2 * 3', '', 'With i', '', 'end']);
  expect(view().state.doc.toString()).toBe(text);
  expect(onType).not.toHaveBeenCalled();
});

it('shows them where the cursor is, and nowhere else', () => {
  const { lines, write } = open('# A **b** c\n\n**d** and *e*, [f](https://example.com)\n\nend');
  const [head, body] = [0, 2];
  write('**d|**');
  expect([lines()[head], lines()[body]]).toEqual(['A b c', '**d** and e, f']);
  write('**| and');
  expect(lines()[body]).toBe('**d** and e, f');
  write('** |and');
  expect(lines()[body]).toBe('d and e, f');
  write('exam|ple');
  expect(lines()[body]).toBe('d and e, [f](https://example.com)');
  // A heading's `#` shows from anywhere on its line; its other marks only where the cursor is.
  write(' c|\n');
  expect(lines()[head]).toBe('# A b c');
  // A selection over formatted text moves nothing; one that ends in it is about its text.
  write('|**d**', 'end|');
  expect(lines()[body]).toBe('d and e, f');
  write('|**d**', '*e|*');
  expect(lines()[body]).toBe('d and *e*, f');
});

it('moves nothing under the mouse until it is let go', async () => {
  const { lines, write, view } = open('A **b** c');
  write('c|');
  fireEvent.mouseDown(view().contentDOM.firstElementChild!, { button: 0 });
  act(() => view().dispatch({ selection: { anchor: 5 }, userEvent: 'select.pointer' }));
  expect(lines()).toEqual(['A b c']);
  fireEvent.mouseUp(document);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  expect(lines()).toEqual(['A **b** c']);
});

it('shows a link as its name, and leaves what is no link, an embed and code', () => {
  const { lines } = open('[[Nobody]], [[Nobody|them]], [[Nobody#Part]], [[#Here]], ![[a.pdf]], \\[[no]], `[[no]]`, [plain], [ ](https://example.com)\n\n```\n**x** [[y]]\n```\n\n# \n\nend');
  expect(lines()).toEqual(['Nobody, them, Nobody, Here, ![[a.pdf]], [[no]], [[no]], [plain],  ', '', '', '**x** [[y]]', '', '', '# ', '', 'end']);
});

it('follows a link without its marks on a click, and puts the cursor in one that shows them', () => {
  const { write, onOpenLink } = open('[page](https://example.com/a), [[Nobody|them]], [bad](javascript:alert) and [file](a/b.md)\n\nend');
  write('|end');
  expect(fireEvent.mouseDown(link('page'))).toBe(false);
  expect(window.open).toHaveBeenLastCalledWith('https://example.com/a', '_blank', 'noreferrer');
  expect(fireEvent.mouseDown(link('them'))).toBe(false);
  expect(onOpenLink).toHaveBeenLastCalledWith('Nobody', false);
  expect(fireEvent.mouseUp(link('them'), { button: 1 })).toBe(false);
  expect(onOpenLink).toHaveBeenLastCalledWith('Nobody', true);
  expect([link('bad'), link('file')]).toEqual([undefined, undefined]);
  write('pa|ge');
  expect(link('page')).toBeUndefined();
  expect(window.open).toHaveBeenCalledTimes(1);
});

it('opens the address a link means, and lets one that is being written be clicked into', () => {
  const { write } = open('[a](https://example.com/?a=1&amp;b=2), [b](<https://example.com/x\\_y>), <https://c.example/?a=1&b=2>, https://d.example and [e](java&#115;cript:alert)\n\n<dana@example.com>, dana@f.example, www.g.example and [h](dana@example.com)\n\nend');
  write('|end');
  for (const [name, address] of [['a', 'https://example.com/?a=1&b=2'], ['b', 'https://example.com/x_y'], ['https://c.example/?a=1&b=2', 'https://c.example/?a=1&b=2'], ['https://d.example', 'https://d.example'],
    ['dana@example.com', 'mailto:dana@example.com'], ['dana@f.example', 'mailto:dana@f.example'], ['www.g.example', 'http://www.g.example']]) {
    fireEvent.mouseDown(link(name!));
    expect(window.open).toHaveBeenLastCalledWith(address, '_blank', 'noreferrer');
  }
  expect([link('e'), link('h')]).toEqual([undefined, undefined]);
  write('c.exa|mple');
  expect(link('https://c.example/?a=1&b=2')).toBeUndefined();
  write('d.exa|mple');
  expect(link('https://d.example')).toBeUndefined();
});

it('draws an item with a box as its box, also while its text is written', () => {
  const { lines, write, view } = open('- a\n- [ ] b\n  - [x] c\n1. [ ] d\n\nend');
  expect(lines()).toEqual(['- a', ' b', ' c', '1.  d', '', 'end']);
  expect(document.querySelectorAll('.cm-bullet')).toHaveLength(1);
  write('b|\n');
  expect(lines()[1]).toBe(' b');
  write('- [ ]| b');
  expect(lines()[1]).toBe('- [ ] b');
  write('end|');
  fireEvent.click(screen.getAllByRole('checkbox', { name: 'To do' })[0]!);
  expect(view().state.doc.line(2).text).toBe('- [x] b');
  expect(view().state.selection.main.head).toBe(view().state.doc.length);
});

it('draws a quote with its edge and a divider as a line', () => {
  const { lines, write } = open('> a\n> > b\n\n---\n\n- > c\n\nend');
  expect(lines()).toEqual(['a', 'b', '', '', '', '- > c', '', 'end']);
  expect([...document.querySelectorAll<HTMLElement>('.cm-quoted')].map((line) => line.style.getPropertyValue('--depth'))).toEqual(['1', '2']);
  expect(document.querySelectorAll('.cm-rule')).toHaveLength(1);
  write('--|-');
  expect(lines()[3]).toBe('---');
  write('b|');
  expect(lines().slice(0, 2)).toEqual(['a', '> > b']);
});

it('keeps the plain text as it is in the file', () => {
  const text = '# A **b**\n- [ ] [[c]]\n> d';
  const { lines } = open(text, true);
  expect(lines()).toEqual(text.split('\n'));
});
