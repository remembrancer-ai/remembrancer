import { createRef, type RefObject } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { cursorCharRight, deleteCharBackward, deleteCharForward, redo, selectAll, selectCharLeft, selectCharRight, undo } from '@codemirror/commands';
import { ChangeSet } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import { difference, differences } from '../src/note/commands.js';
import { MarkdownEditor, showLine } from '../src/note/editor.js';
import { foldAll, foldHere, foldsOf, forgetFolds, unfoldAll, unfoldHere } from '../src/note/folds.js';
import { indentItems, itemsDown, itemsUp, outdentItems, outlineKeys } from '../src/note/lists.js';

const enter = outlineKeys.find(({ key }) => key === 'Enter')!.run as Command, left = outlineKeys.find(({ key }) => key === 'ArrowLeft')!.run as Command;
afterEach(() => { cleanup(); forgetFolds(); });

function open(text: string) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  const onType = vi.fn();
  const editor = (shown: string, plain = false, id = 'n1') => <MarkdownEditor key={id} id={id} path="Notes/One.md" text={shown} plain={plain} handle={handle} onType={onType} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />;
  const { rerender } = render(editor(text));
  const view = (): EditorView => handle.current!;
  return {
    view, onType, show: (shown: string, plain?: boolean, id?: string) => rerender(editor(shown, plain, id)), away: () => rerender(<p />),
    /** Puts the cursor `off` into the first place that says this, then presses. */
    press: (at: string | null, ...commands: Command[]) => act(() => {
      if (at !== null) { const text = at.replace('|', ''); const pos = view().state.doc.toString().indexOf(text); expect(pos).toBeGreaterThanOrEqual(0); view().dispatch({ selection: { anchor: pos + at.indexOf('|') } }); }
      for (const command of commands) command(view());
    }),
    /** The text in view, `…` for what is hidden and `|` for the cursor. */
    seen: (): string => {
      const { doc, selection: { main } } = view().state;
      let text = doc.toString();
      const marks = [...foldsOf(view().state).filter(({ from }, _at, all) => !all.some((one) => one.from < from && one.to > from)).map(({ from, to }) => ({ from, to, put: '…' })), { from: main.head, to: main.head, put: '|' }];
      for (const { from, to, put } of marks.sort((a, b) => b.from - a.from || b.to - a.to)) text = text.slice(0, from) + put + text.slice(to);
      return text;
    },
  };
}

describe('what a line hides (#989)', () => {
  it('is everything under an item, and nothing for one alone', () => {
    const { press, seen } = open('- a\n  - b\n\n    more\n\n- c\n  text\n- d\n');
    press('- a|', foldHere);
    expect(seen()).toBe('- a|…\n\n- c\n  text\n- d\n');
    press('- d|', foldHere);
    expect(seen()).toBe('- a…\n\n- c\n  text\n- d|\n');
    // From a second line of its text too: the item is what folds.
    press('te|xt', foldHere);
    expect(seen()).toBe('- a…\n\n- c|…\n- d\n');
    press('- a|', unfoldHere);
    expect(seen()).toBe('- a|\n  - b\n\n    more\n\n- c…\n- d\n');
  });

  it('is the section of a heading, up to the next one as high', () => {
    const { press, seen } = open('# A\n\ntext\n\n## B\n\nmore\n\n# C\n\nUnder\n=====\n\nlast\n\n# D\n');
    press('# A|', foldHere);
    expect(seen()).toBe('# A|…\n\n# C\n\nUnder\n=====\n\nlast\n\n# D\n');
    press('Un|der', foldHere);
    expect(seen()).toBe('# A…\n\n# C\n\nUn|der…\n\n# D\n');
    press('# D|', foldHere);
    expect(seen()).toContain('# D|\n');
    press('# A|', unfoldAll);
    expect(seen()).toBe('# A|\n\ntext\n\n## B\n\nmore\n\n# C\n\nUnder\n=====\n\nlast\n\n# D\n');
  });

  it('is read in a quote, and never a paragraph, a table or code', () => {
    const { press, seen } = open('> - a\n>   - b\n>\n> end\n\none\ntwo\n\n| a |\n| - |\n| 1 |\n\n```\n- x\n  - y\n```\n');
    press('> - a|', foldAll);
    expect(seen()).toBe('> - a|…\n>\n> end\n\none\ntwo\n\n| a |\n| - |\n| 1 |\n\n```\n- x\n  - y\n```\n');
  });

  it('folds all of it, so that what opens shows the rest folded', () => {
    const { press, seen } = open('# A\n\n- a\n  - b\n    - c\n- d');
    press('- |c', foldAll);
    expect(seen()).toBe('# A|…');
    press(null, unfoldHere);
    expect(seen()).toBe('# A|\n\n- a…\n- d');
  });
});

describe('the cursor and a fold', () => {
  const text = '- a\n  - b\n  - c\n- d';
  it('goes past what is hidden, both ways, and never into it', () => {
    const { press, seen } = open(text);
    press('- a|', foldHere, cursorCharRight);
    expect(seen()).toBe('- a…\n- |d');
    press(null, left);
    expect(seen()).toBe('- a|…\n- d');
    press(null, selectCharRight);
    expect(seen()).toBe('- a…|\n- d');
    press(null, selectCharLeft);
    expect(seen()).toBe('- a|…\n- d');
  });

  it('comes out when its line is hidden, and shows the text it jumps into', () => {
    const { view, press, seen } = open(`# T\n\n${text}`);
    press('- c|', (editor) => { editor.dispatch({ selection: { anchor: 10 } }); return true; }, foldAll);
    expect(seen()).toBe('# T|…');
    act(() => showLine(view(), 4));
    expect(seen()).toBe('# T\n\n- a\n|  - b\n  - c\n- d');
  });

  it('takes nothing away unseen: the first Delete or Backspace only unfolds', () => {
    const { press, seen, onType } = open(text);
    press('- a|', foldHere, deleteCharForward);
    expect(seen()).toBe('- a|\n  - b\n  - c\n- d');
    press('- a|', foldHere);
    press('|- d', deleteCharBackward);
    expect(seen()).toBe('- a\n  - b\n  - c\n|- d');
    expect(onType).not.toHaveBeenCalled();
    // What is selected is meant.
    press('- a|', foldHere, selectAll, deleteCharBackward);
    expect(seen()).toBe('|');
  });

  it('keeps the fold while its line is written, and opens a heading that gets a new line', () => {
    const { press, seen } = open(`# T\n\n${text}`);
    const type = (put: string): Command => (view) => { view.dispatch(view.state.replaceSelection(put), { userEvent: 'input.type' }); return true; };
    press('- a|', foldHere, type('bc'));
    expect(seen()).toBe('# T\n\n- abc|…\n- d');
    press('# T|', foldHere, type('\n'));
    expect(seen()).toBe('# T\n|\n\n- abc…\n- d');
  });

  it('does not hide what is written below a folded heading', () => {
    const { press, seen } = open('# A\n\ntext\n\n');
    press('# A|', foldHere);
    press(null, (view) => { view.dispatch({ changes: { from: 11, insert: 'new' }, selection: { anchor: 14 }, userEvent: 'input.type' }); return true; });
    expect(seen()).toBe('# A…\n\nnew|');
  });
});

describe('a move with folds', () => {
  it('keeps an item folded, and those it goes past, through undo and redo', () => {
    const { press, seen } = open('- a\n  - x\n- b\n  - y\n- c');
    press('- a|', foldHere);
    press('- b|', foldHere, itemsUp);
    expect(seen()).toBe('- b|…\n- a…\n- c');
    press(null, itemsDown, itemsDown);
    expect(seen()).toBe('- a…\n- c\n- b|…');
    press(null, undo, undo, undo);
    expect(seen()).toBe('- a…\n- b|…\n- c');
    press(null, redo);
    expect(seen()).toBe('- b|…\n- a…\n- c');
  });

  it('keeps it folded on another level, with other numbers too', () => {
    const { view, press, seen } = open('9. a\n10. b\n    - x\n11. c\n    - y');
    press('10. b|', foldHere);
    press('11. c|', foldHere);
    press('10. b|', indentItems);
    expect(seen()).toBe('9. a\n    1. b|…\n10. c…');
    expect(view().state.doc.toString()).toBe('9. a\n    1. b\n        - x\n10. c\n    - y');
    press(null, outdentItems);
    expect(seen()).toBe('9. a\n10. b|…\n11. c…');
  });

  it('opens an item that another is moved into', () => {
    const { press, seen } = open('- a\n  - x\n- b\n- c\n  - y');
    press('- a|', foldHere);
    press('- b|', indentItems);
    expect(seen()).toBe('- a\n  - x\n  - b|\n- c\n  - y');
  });

  it('adds an item below a folded one with Enter', () => {
    const { press, seen } = open('1. a\n   - x\n2. b\n   - y');
    press('1. a|', foldHere);
    press('2. b|', foldHere);
    press('1. a|', enter);
    expect(seen()).toBe('1. a…\n2. |\n3. b…');
    cleanup();
    const boxes = open('- [x] a\n\t- x\n\n- b');
    boxes.press('- [x] a|', foldHere, enter);
    expect(boxes.seen()).toBe('- [x] a…\n- [ ] |\n\n- b');
  });
});

describe('a change from elsewhere', () => {
  const text = 'Top\n\n- a\n  - b\n- c\n\nEnd\n';
  it('leaves folds, the cursor and undo as they are, also between two changes', () => {
    const { press, seen, show, onType } = open(text);
    press('- a|', foldHere);
    press('- c|', (view) => { view.dispatch({ changes: { from: 18, insert: '!' }, selection: { anchor: 19 }, userEvent: 'input.type' }); return true; });
    expect(onType).toHaveBeenCalledTimes(1);
    show('New top\n\n- a\n  - b, now longer\n- c!\n\nEnd, changed\n');
    expect(seen()).toBe('New top\n\n- a…\n- c!|\n\nEnd, changed\n');
    expect(onType).toHaveBeenCalledTimes(1);
    press(null, undo);
    expect(seen()).toBe('New top\n\n- a…\n- c|\n\nEnd, changed\n');
  });

  it('opens what has nothing under it any more', () => {
    const { press, seen, show } = open(text);
    press('- a|', foldHere);
    show('Top\n\n- a\n- c\n\nEnd\n');
    expect(seen()).toBe('Top\n\n- a|\n- c\n\nEnd\n');
  });
});

it('comes back folded from the plain text and from another node, and the plain text folds nothing', () => {
  const text = '# A\n\n- a\n  - b\n\n# B\n\nend';
  const { press, seen, show, away } = open(text);
  press('- a|', foldHere);
  press('# B|', foldHere);
  show(text, true);
  expect(seen()).toContain('  - b\n');
  expect(document.querySelectorAll('.cm-fold, .cm-dots')).toHaveLength(0);
  show(text);
  expect(seen()).toContain('- a…\n\n# B|…');
  show('- other\n  - x', false, 'n2');
  expect(seen()).toBe('|- other\n  - x');
  away();
  // The cursor too is where it was, by what the text says now.
  show(`Before\n\n${text}`);
  expect(seen()).toBe('Before\n\n# A\n\n- a…\n\n# B|…');
});

it('folds and unfolds by its arrow and its dots, leaving the cursor', () => {
  const { press, seen } = open('- a\n  - b\n- c');
  press('- c|');
  const arrow = (): HTMLElement => document.querySelector('.cm-fold button')!;
  expect(arrow().getAttribute('aria-expanded')).toBe('true');
  expect(fireEvent.mouseDown(arrow())).toBe(false);
  fireEvent.click(arrow());
  expect(seen()).toBe('- a…\n- c|');
  expect(arrow().getAttribute('aria-label')).toBe('Unfold');
  fireEvent.click(document.querySelector('.cm-dots')!);
  expect(seen()).toBe('- a\n  - b\n- c|');
});

describe('differences', () => {
  it('leaves what is between two changes alone', () => {
    expect(differences('a\nb\nc\nd\n', 'a!\nb\nc\nd?\n')).toEqual([{ from: 1, to: 1, insert: '!' }, { from: 7, to: 7, insert: '?' }]);
    expect(differences('same', 'same')).toEqual([]);
    expect(differences('', 'x')).toEqual([difference('', 'x')]);
  });

  it('always gives the other text', () => {
    let seed = 7;
    const next = (below: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % below; };
    const words = ['a', 'b', '', 'long line', '- x'];
    const text = (): string => Array.from({ length: next(12) }, () => words[next(words.length)]).join('\n');
    for (let round = 0; round < 3_000; round++) {
      const before = text(), after = text();
      const spread = differences(before, after);
      let out = before;
      for (const { from, to, insert } of [...spread].reverse()) out = out.slice(0, from) + insert + out.slice(to);
      expect(out).toBe(after);
      expect(() => ChangeSet.of(spread, before.length)).not.toThrow();
    }
  });
});
