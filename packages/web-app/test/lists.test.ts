import { describe, expect, it } from 'vitest';
import { indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import { indentItems, itemsDown, itemsUp, listKeys, moveItem, outdentItems, outlineKeys, type Place } from '../src/note/lists.js';

const enter = listKeys.find(({ key }) => key === 'Enter')!.run as Command;

/** `|` is the cursor, or either end of a selection. Null: the key was not taken. */
function press(command: Command, marked: string): string | null {
  const ends = [...marked.matchAll(/\|/g)].map((match, at) => match.index - at);
  let state = EditorState.create({ doc: marked.replaceAll('|', ''), selection: { anchor: ends[0]!, head: ends.at(-1)! }, extensions: [markdown({ base: markdownLanguage })] });
  const view = { get state() { return state; }, dispatch: (spec: TransactionSpec | Transaction) => { state = spec instanceof Transaction ? spec.state : state.update(spec).state; } } as unknown as EditorView;
  if (!command(view)) return null;
  let text = state.doc.toString();
  const { from, to } = state.selection.main;
  if (to !== from) text = `${text.slice(0, to)}|${text.slice(to)}`;
  return `${text.slice(0, from)}|${text.slice(from)}`;
}
const table = (command: Command, rows: Array<[string, string | null]>): void => { for (const [before, after] of rows) expect(press(command, before), before).toBe(after); };

describe('Tab (#989)', () => {
  it('moves an item in with everything under it', () => table(indentItems, [
    ['- a\n- b|\n  - c\n    - d\n\n    more\n- e', '- a\n  - b|\n    - c\n      - d\n\n      more\n- e'],
    ['- a\n  - x\n- b|\n  - c', '- a\n  - x\n  - b|\n    - c'],
    ['* [ ] a\n* [x] |b', '* [ ] a\n  * [x] |b'],
  ]));

  it('goes in far enough to nest under a number, and counts on', () => table(indentItems, [
    ['1. a\n2. b|\n3. c\n4. d', '1. a\n   1. b|\n2. c\n3. d'],
    ['1. a\n   1. x\n2. b|\n3. c', '1. a\n   1. x\n   2. b|\n2. c'],
    ['9. a\n10. b\n11. c|\n    - d', '9. a\n10. b\n    1. c|\n        - d'],
    ['1. a\n1. b|\n1. c', '1. a\n   1. b|\n1. c'],
    ['1. a\n- b|', '1. a\n   - b|'],
  ]));

  it('uses the indent the list has, or else the one the text has', () => table(indentItems, [
    ['- a\n\t- x\n- b|\n\t- c', '- a\n\t- x\n\t- b|\n\t\t- c'],
    ['- a\n- b|\n\t- c', '- a\n\t- b|\n\t\t- c'],
    ['- a\n\t- x\n\nText\n\n- b\n- c|', '- a\n\t- x\n\nText\n\n- b\n\t- c|'],
    ['- a\n    - x\n        - y\n- b\n- c|', '- a\n    - x\n        - y\n- b\n    - c|'],
    ['1. a\n2. b\n\t- x\n3. c|', '1. a\n2. b\n\t- x\n\t- c|'],
  ]));

  it('takes the mark of the list it joins', () => table(indentItems, [
    ['- a\n  1. x\n- b|', '- a\n  1. x\n  2. b|'],
    ['1. a\n   * x\n2. b|\n3. c', '1. a\n   * x\n   * b|\n2. c'],
  ]));

  it('moves several items, each once', () => table(indentItems, [
    ['- a\n- |b\n  - c\n- d|\n- e', '- a\n  - |b\n    - c\n  - d|\n- e'],
    ['1. a\n2. |b\n3. c|\n4. d', '1. a\n   1. |b\n   2. c|\n2. d'],
    ['- a\n- |b\n|- c', '- a\n  - |b\n|- c'],
  ]));

  it('starts a list of its own below text that comes after the one there (Codex, #996)', () => table(indentItems, [
    ['- a\n  1. x\n\n  more\n- b|', '- a\n  1. x\n\n  more\n  - b|'],
    ['1. a\n   1. x\n\n   more\n2. b|', '1. a\n   1. x\n\n   more\n   1. b|'],
  ]));

  it('reads a list that starts on the line of its parent (Codex, #996)', () => {
    table(indentItems, [['- - a\n- b|', '- - a\n  - b|'], ['- 1. a\n  2. b|', '- 1. a\n     1. b|']]);
    table(outdentItems, [['- - a\n    - b|', '- - a\n  - b|']]);
    table(itemsDown, [['- a\n  - b|\n- - c', '- a\n- - c\n  - b|'], ['- a\n  - b|\n- 1. c\n  2. d', '- a\n- 1. c\n  2. b|\n  3. d']]);
    table(itemsUp, [['- - a\n  - b|', '- - a\n  - b|']]);
    // A wider or narrower mark moves what is under the inner item too.
    table(outdentItems, [['10. x\n    - - a|\n        - b\n      - c', '10. x\n11. - a|\n      - b\n    - c']]);
  });

  it('works in a quote, and leaves its marks', () => table(indentItems, [
    ['> - a\n> - b|\n>   - c', '> - a\n>   - b|\n>     - c'],
    ['> [!note] x\n> 1. a\n> 2. b|', '> [!note] x\n> 1. a\n>    1. b|'],
  ]));

  it('leaves the first item, and other text, as they are', () => {
    table(indentItems, [['- a|\n- b', '- a|\n- b'], ['text|', null], ['- a\n\ntext|', null], ['- a\n  ```\n  code|\n  ```', null], ['text |here\n- a|', null]]);
    expect(press(indentWithTab.run!, 'text|')).toBe('  text|');
  });
});

describe('Shift+Tab (#989)', () => {
  it('moves an item out with everything under it, and what followed stays where it was', () => table(outdentItems, [
    ['- a\n  - b|\n    - c\n- d', '- a\n- b|\n  - c\n- d'],
    ['- a\n  - b|\n    - c\n  - d\n- e', '- a\n  - d\n- b|\n  - c\n- e'],
    ['- a\n\t- b|\n\t\t- c', '- a\n- b|\n\t- c'],
    ['1. a\n   1. b|\n   2. c\n2. d', '1. a\n   1. c\n2. b|\n3. d'],
    ['1. a\n   - b|\n2. c', '1. a\n2. b|\n3. c'],
    ['- a\n  - |b\n  - c|\n  - d', '- a\n  - d\n- |b\n- c|'],
    // The text around it stays two paragraphs.
    ['1. a\n   - b|\n\n   more', '1. a\n\n   more\n2. b|'],
    ['- a|\n- b', '- a|\n- b'],
    ['text|', null],
  ]));

  it('keeps what is under an item there when its number gets longer', () => table(outdentItems, [
    ['8. z\n9. a\n   1. b|\n      - c\n10. d', '8. z\n9. a\n10. b|\n    - c\n11. d'],
  ]));

  it('is Tab the other way round', () => {
    for (const text of ['- a\n- b|\n  - c\n- d', '1. a\n2. b|\n   - c\n3. d', '- a\n\t- x\n- b|\n\t- c', '> 1. a\n> 2. b|']) expect(press(outdentItems, press(indentItems, text)!)).toBe(text);
  });
});

describe('Alt+Up and Alt+Down (#989)', () => {
  it('move an item with everything under it past the next', () => {
    table(itemsDown, [
      ['- a|\n  - b\n- c\n  - d\n- e', '- c\n  - d\n- a|\n  - b\n- e'],
      ['1. a|\n   - x\n2. b\n3. c', '1. b\n2. a|\n   - x\n3. c'],
      ['- a|\n\n- b\n- c', '- b\n\n- a|\n- c'],
      ['- |a\n- b|\n- c\n- d', '- c\n- |a\n- b|\n- d'],
      ['- a\n- b|', '- a\n- b|'],
      ['text|\nmore', null],
    ]);
    table(itemsUp, [
      ['- a\n  - b\n- c|\n  - d', '- c|\n  - d\n- a\n  - b'],
      ['1. a\n2. b\n3. c|', '1. a\n2. c|\n3. b'],
      ['3. a\n4. b|\n5. c', '3. b|\n4. a\n5. c'],
      // Not one that counts up, so its numbers are its writer's.
      ['3. a\n4. b|\n9. c', '4. b|\n3. a\n9. c'],
      ['- a|\n- b', '- a|\n- b'],
    ]);
  });

  it('go on to the next parent at the end of a list', () => {
    table(itemsDown, [
      ['- a\n  - b|\n- c\n  - d', '- a\n- c\n  - b|\n  - d'],
      ['- a\n  - b|\n\n- c', '- a\n\n- c\n  - b|'],
      ['1. a\n   1. x\n   2. y|\n2. b\n   1. z', '1. a\n   1. x\n2. b\n   1. y|\n   2. z'],
    ]);
    table(itemsUp, [
      ['- a\n  - x\n- c\n  - b|\n    - e\n  - d', '- a\n  - x\n  - b|\n    - e\n- c\n  - d'],
      ['- a\n- c\n  - b|', '- a\n  - b|\n- c'],
    ]);
  });

  it('keep code in an item as far from its text when the number gets longer or shorter (Codex, #996)', () => {
    table(itemsDown, [['9. a|\n\n       code\n\n10. b', '9. b\n\n10. a|\n\n        code']]);
    table(itemsUp, [['9. b\n10. a|\n\n        code', '9. a|\n\n       code\n10. b']]);
  });

  it('move all of an item: a quote or fence in it, and code below a number with a tab (Codex, #996)', () => {
    table(itemsDown, [['9.\ta|\n\n        code\n\n10.\tb', '9.\tb\n\n10.\ta|\n\n        code']]);
    table(indentItems, [
      ['- a\n- b|\n  ```\n  >\n  ```', '- a\n  - b|\n    ```\n    >\n    ```'],
      ['- a\n- b|\n\n  > x\n  >\n  > y\n  >', '- a\n  - b|\n\n    > x\n    >\n    > y\n    >'],
      ['> - a\n> - b|\n>   ```\n>   >\n>   ```', '> - a\n>   - b|\n>     ```\n>     >\n>     ```'],
    ]);
  });

  it('leave what indented code says as it is, whatever tabs are before it (Codex, #996)', () => {
    table(indentItems, [
      ['- a\n- b|\n\n\t\tcode', '- a\n  - b|\n\n          code'],
      ['- a\n- b|\n\n\t\t\tcode', '- a\n  - b|\n\n          \tcode'],
      ['- a\n\t- x\n- b|\n\n\t\tcode', '- a\n\t- x\n\t- b|\n\n\t\t\tcode'],
    ]);
  });

  it('leave what is in a fence as it is, tabs and lines of spaces too (Codex, #996)', () => table(indentItems, [
    ['- a\n- b|\n  ```\n  \tcode\n    \n\n  ```', '- a\n  - b|\n    ```\n    \tcode\n      \n\n    ```'],
    ['- a\n\t- x\n- b|\n\t```\n\t\tcode\n\t```', '- a\n\t- x\n\t- b|\n\t\t```\n\t\t\tcode\n\t\t```'],
    ['- a\n- ```|\n  \tcode\n  ```', null],
  ]));

  it('measures a number as it is written (Codex, #996)', () => table(indentItems, [
    ['- a\n\n01. b|\n\n        code', '- a\n\n  01. b|\n\n          code'],
  ]));

  it('makes no move after which something would be read as something else (Codex, #996)', () => {
    table(indentItems, [['- a\n  ```\n  code\n- b|', '- a\n  ```\n  code\n- b|']]);
    table(itemsUp, [['- a\n  ```\n  code\n- c\n  - b|', '- a\n  ```\n  code\n- c\n  - b|']]);
    // Past it, there is nothing in the way.
    table(itemsDown, [['- a|\n  ```\n  code\n- b', '- b\n- a|\n  ```\n  code']]);
  });

  it('move an empty item like any other', () => {
    for (const [mark, pad, next] of [['- ', '  ', '- '], ['- [ ] ', '  ', '- [ ] '], ['1. ', '   ', '2. ']] as const) {
      const one = mark, inner = `${pad}${one}`;
      table(indentItems, [[`${one}a\n${next}|`, `${one}a\n${inner}|`], [`${one}a\n${inner}b\n${next}|`, `${one}a\n${inner}b\n${pad}${next}|`]]);
      table(outdentItems, [[`${one}a\n${inner}|`, `${one}a\n${next}|`], [`${one}a\n${inner}b\n${pad}${next}|`, `${one}a\n${inner}b\n${next}|`]]);
      table(itemsUp, [[`${one}a\n${next}|`, `${one}|\n${next}a`]]);
      table(itemsDown, [[`${one}|\n${next}a`, `${one}a\n${next}|`]]);
    }
  });

  it('keep items of one list on one level, however unevenly they are indented (Codex, #996)', () => {
    table(itemsUp, [['- a\n    - b\n  - c|', '- a\n    - c|\n    - b']]);
    table(itemsDown, [['- a\n    - b|\n  - c', '- a\n    - c\n    - b|']]);
    // Where nothing is in the way, their indents stay as they are.
    table(itemsDown, [['- a\n  - b|\n   - c', '- a\n   - c\n  - b|']]);
  });

  it('keep unevenly indented items under the one that moves', () => table(outdentItems, [
    ['- a\n  1. b|\n        1. c\n       2. d', '- a\n- b|\n     1. c\n    2. d'],
  ]));

  it('leave code that is less far in than its fence where it is', () => table(itemsDown, [
    ['1. a|\n2. b\n    ```\n   code\n    ```', '1. b\n    ```\n   code\n    ```\n2. a|'],
  ]));

  it('leave what HTML says as it is (Codex, #996)', () => table(indentItems, [
    ['- a\n- b|\n  <pre>\n  \tcode\n    more\n  </pre>', '- a\n  - b|\n    <pre>\n    \tcode\n      more\n    </pre>'],
  ]));

  it('keep every level under an item where tabs and spaces are mixed', () => table(indentItems, [
    ['1. a\n2. b|\n   * c\n   \t\t1) d', '1. a\n   1. b|\n      * c\n           1) d'],
  ]));

  it('keep whole lines selected, and on the same item (Codex, #996)', () => {
    table(itemsDown, [['- a\n|- b\n|- c\n- d', '- a\n- c\n|- b\n|- d'], ['- a\n- c\n|- b\n|- d', '- a\n- c\n- d\n|- b|']]);
    table(itemsUp, [['- a\n|- b\n|- c', '|- b\n|- a\n- c']]);
    table(outdentItems, [['- a\n  - b\n|  - c\n\n|  more', '- a\n  - b\n\n  more\n|- c|']]);
    table(indentItems, [['- a\n|- b\n- c\n|- d', '- a\n|  - b\n  - c\n|- d']]);
  });

  it('move items of several lists as what they are all under', () => table(itemsDown, [
    ['- a\n  - |b\n- c|\n- d', '- d\n- a\n  - |b\n- c|'],
  ]));
});

describe('Enter (#989)', () => {
  it('on an empty nested item moves it out one level', () => table(enter, [
    ['- a\n  - b\n  - |', '- a\n  - b\n- |'],
    ['- a\n  - |', '- a\n- |'],
    ['- a\n  - b\n  - |\n- c', '- a\n  - b\n- |\n- c'],
    ['- a\n  - b\n  - |\n  - c', '- a\n  - b\n  - c\n- |'],
    ['1. a\n   - b\n   - |\n2. c', '1. a\n   - b\n2. |\n3. c'],
    ['- [x] a\n  - [ ] b\n  - [ ] |', '- [x] a\n  - [ ] b\n- [ ] |'],
    ['- a\n\t- b\n\t- |', '- a\n\t- b\n- |'],
    ['> - a\n>   - b\n>   - |', '> - a\n>   - b\n> - |'],
  ]));

  it('gives it the mark and box of the list it comes out to, whatever it had (Codex, #996)', () => {
    for (const outer of ['- ', '- [ ] ', '1. ', '1. [x] ']) {
      for (const inner of ['- ', '* [ ] ', '1. ', '1) [ ] ']) {
        const pad = ' '.repeat(outer.startsWith('1') ? 3 : 2);
        const made = outer.replace('1.', '2.').replace('[x]', '[ ]');
        table(enter, [
          // Right below text, an empty item of another kind of list is only text.
          ...(outer.startsWith('1') === inner.startsWith('1') ? [[`${outer}a\n${pad}${inner}|`, `${outer}a\n${made}|`] as [string, string]] : []),
          [`${outer}a\n${pad}${inner}b\n${pad}${inner.replace('1', '2')}|`, `${outer}a\n${pad}${inner}b\n${made}|`],
          [`${outer}a\n${pad}${inner}b\n${pad}${inner.replace('1', '2')}|\n\nText`, `${outer}a\n${pad}${inner}b\n${made}|\n\nText`],
        ]);
      }
    }
  });

  it('on an empty item of the outer list ends it, and on any other goes on', () => table(enter, [
    ['- a\n- |', '- a\n|'],
    ['- a|', '- a\n- |'],
    ['1. a|\n2. b', '1. a\n2. |\n3. b'],
    ['  text|', null],
  ]));
});

describe('the keys of an outline (#989)', () => {
  const key = (name: string, shift = false): Command => { const found = outlineKeys.find((one) => one.key === name)!; return (shift ? found.shift : found.run) as Command; };

  it('Enter at the end of an item adds one below it, or the first one under it', () => table(key('Enter'), [
    ['- a|\n- b', '- a\n- |\n- b'],
    ['- a|\n  - b\n- c', '- a\n  - |\n  - b\n- c'],
    ['- a\n  - b|\n- c', '- a\n  - b\n  - |\n- c'],
    ['1. a|\n2. b\n3. c', '1. a\n2. |\n3. b\n4. c'],
    ['1. a|\n   1. b\n   2. c\n2. d', '1. a\n   1. |\n   2. b\n   3. c\n2. d'],
    ['1. a\n1. b|\n1. c', '1. a\n1. b\n1. |\n1. c'],
    ['- a|\n  1. b\n  2. c\n- d', '- a\n  1. |\n  2. b\n  3. c\n- d'], ['- a|\n\n  9. b\n     - x\n  10. c', '- a\n\n  9. |\n  10. b\n      - x\n  11. c'],
    ['- [x] a|\n- [ ] b', '- [x] a\n- [ ] |\n- [ ] b'],
    ['- a|\n  - [x] b', '- a\n  - [ ] |\n  - [x] b'],
    ['- a\n\t- b|\n\t\t- c', '- a\n\t- b\n\t\t- |\n\t\t- c'],
    ['> 1. a|\n> 2. b', '> 1. a\n> 2. |\n> 3. b'],
    ['- a|\n\n- b', '- a\n- |\n\n- b'],
    ['*   a|', '*   a\n*   |'],
    ['  - [x] a|\n    - b\n  - c', '  - [x] a\n    - |\n    - b\n  - c'], ['  1. a|\n  2. b', '  1. a\n  2. |\n  3. b'],
  ]));

  it('Enter in the text splits it, and what is under it goes with the second half', () => table(key('Enter'), [
    ['- one| two\n  - x\n- b', '- one\n- |two\n  - x\n- b'],
    ['1. one |two\n   - x\n2. b', '1. one\n2. |two\n   - x\n3. b'],
    ['- [x] one| two', '- [x] one\n- [ ] |two'],
    ['- |a\n  - x', '- \n- |a\n  - x'],
    ['- a\n  more| text\n  - x', '- a\n  more\n- |text\n  - x'],
  ]));

  it('Enter leaves an empty item, code and other text to what comes after it', () => table(key('Enter'), [
    ['- a\n- |', null], ['text|', null], ['- ```\n  a|\n  ```', null], ['- a\n\ntext|', null],
  ]));

  it('Shift+Enter goes on in the item', () => table(key('Enter', true), [
    ['- a|\n- b', '- a\n  |\n- b'], ['10. a| b', '10. a\n    | b'], ['- a\n- |b', '- a\n- |b'], ['- a\n\t- b|', '- a\n\t- b\n\t  |'], ['> - a|', '> - a\n>   |'], ['text|', null],
  ]));

  it('Backspace at the start of an item takes its box, an empty item, or the empty one above', () => table(key('Backspace'), [
    ['- [x] |a', '- |a'], ['  - [x] |a', '  - |a'],
    ['- a\n- |', '- a|'],
    ['1. a\n2. |\n3. b', '1. a|\n2. b'],
    ['- a\n  - b\n- |\n- c', '- a\n  - b|\n- c'],
    ['- a\n- \n- |b\n  - c', '- a\n- |b\n  - c'],
    ['1. a\n2. \n3. |b', '1. a\n2. |b'],
    ['- a\n  |more', '- a|more'],
    // An empty line goes whole, so what comes after it stays in the item.
    ['- a\n\n\n  |more', '- a\n\n  |more'], ['> - a\n>\n>   |more', '> - a\n>   |more'],
    ['1. a\n   1. |\n   2. b', '1. a|\n   1. b'],
    ['- |a', null], ['- a|', null], ['- a\n- |b', null],
    // So does an empty further line, as Shift+Enter leaves it, and past its indent it is as everywhere.
    ['- a\n  - b\n    |', '- a\n  - b|'], ['> - a\n>   |\n> - b', '> - a|\n> - b'], ['- a\n\n  |\n- b', '- a\n  |\n- b'], ['- a\n    |', null], ['text\n  |', null],
    // Below the end of its quote it is another quote's, and an item with no text ends at an empty line (Codex, #1007).
    ['> - a\n\n>   |', null], ['> - a\n>\n>   |', '> - a\n>   |'], ['- \n\n  |', null], ['- [ ] \n\n  |', '- [ ] \n  |'],
  ]));

  it('Delete at the end of a line takes the text of the next item, without its bullet', () => table(key('Delete'), [
    ['- a|\n- b', '- a|b'],
    ['1. a|\n2. b\n3. c', '1. a|b\n2. c'],
    ['- a|\n  - [ ] b\n  - c', '- a|b\n  - c'],
    ['- a|\n  more', '- a|more'],
    ['- a|\n- b\n  - c', '- a|b\n  - c'], ['text|\n- a\n  - c', 'text|a\n  - c'],
    // Not where that would leave what is under it beside it (Codex, #1005).
    ['- a\n  - x|\n- b\n  - c', '- a\n  - x|\n- b\n  - c'], ['- a\n  - x|\n- b\n- c', '- a\n  - x|b\n- c'],
    // Nor where a text under it would be far enough in to be code.
    ['- a|\n\t- b\n\n\t\tmore', '- a|\n\t- b\n\n\t\tmore'],
    // An empty line goes whole.
    ['- a\n|\n  more', '- a\n  |more'], ['- a\n  |\n- [ ] b', '- a\n- [ ] |b'], ['text\n|\n- a', 'text\n- |a'],
    ['text|\n\n- a', null], ['- a|b\n- c', null],
  ]));

  it('Ctrl+A takes the text of the item, all under it, the list, and then leaves it to the editor', () => {
    const text = (from: string): string => `Top\n\n${from}\n\nEnd`;
    table(key('Mod-a'), [
      [text('- a\n- b|b\n  more\n  - c\n- d'), text('- a\n- |bb\n  more|\n  - c\n- d')],
      [text('- a\n- |bb\n  more|\n  - c\n- d'), text('- a\n- |bb\n  more\n  - c|\n- d')],
      [text('- a\n- |bb\n  more\n  - c|\n- d'), text('|- a\n- bb\n  more\n  - c\n- d|')],
      [text('|- a\n- b|'), null],
      [text('- |'), text('|- |')],
      ['te|xt', null],
    ]);
  });

  it('Left goes over a bullet, to the line above', () => {
    table(key('ArrowLeft'), [['- a\n- [ ] |b', '- a|\n- [ ] b'], ['- |a', '- |a'], ['- a|', null], ['text\n|more', null]]);
    table(key('ArrowLeft', true), [['- a\n- |b', '- a|\n- |b']]);
  });
});

describe('an item that is dropped (#989)', () => {
  const drop = (from: number, where: Place['where'], line: number): Command => (view) => moveItem(view, from, { where, line });
  it('goes with everything under it, and takes the level, mark and number there', () => {
    table(drop(1, 'after', 3), [['- a|\n  - x\n- b\n- c', '- b\n- a|\n  - x\n- c'], ['1. a|\n   - x\n2. b\n3. c', '1. b\n2. a|\n   - x\n3. c']]);
    table(drop(3, 'before', 1), [['- a\n- b\n- c|\n  - x', '- c|\n  - x\n- a\n- b'], ['Top\n\n- a|', 'Top\n\n- a|']]);
    table(drop(4, 'into', 1), [['- a\n  1. x\n  2. y\n- b|\n- c', '- a\n  1. b|\n  2. x\n  3. y\n- c'], ['- a\n- b\n- c\n- d|', '- a\n  - d|\n- b\n- c']]);
    table(drop(1, 'after', 5), [['- a|\n- b\n\n1. c\n2. d\n3. e', '- b\n\n1. c\n2. d\n3. a|\n4. e']]);
  });
  it('leaves every list it touches counted, whichever is under the other', () => {
    table(drop(4, 'after', 1), [['3) a\n4) b\n5) c\n   1. d|\n   2. e\n   3. f', '3) a\n4) d|\n5) b\n6) c\n   1. e\n   2. f']]);
    table(drop(4, 'into', 1), [['1) a\n   1. b\n      1. c\n      2. d|\n   2. e', '1) a\n   1. d|\n   2. b\n      1. c\n   3. e']]);
    table(drop(1, 'after', 3), [['1. a|\n2. b\n   1. c\n3. d', '1. b\n   1. c\n   2. a|\n2. d']]);
    table(drop(2, 'after', 3), [['- a\n  1. b|\n  2. c', '- a\n  1. c\n  2. b|']]);
    table(drop(3, 'before', 2), [['- a\n  1. b\n  2. c|', '- a\n  1. c|\n  2. b']]);
  });
  it('comes out or goes in where it is', () => {
    table(drop(2, 'after', 1), [['- a\n  - b|\n- c', '- a\n- b|\n- c']]);
    table(drop(2, 'into', 1), [['- a\n- b|\n- c', '- a\n  - b|\n- c'], ['- a\n  - b|\n- c', '- a\n  - b|\n- c']]);
  });
  it('never into itself, or out of its quote', () => {
    table(drop(1, 'into', 2), [['- a|\n  - b', '- a|\n  - b']]);
    table(drop(1, 'after', 3), [['- a|\n\n> - b', '- a|\n\n> - b']]);
  });
  it('to the top of the text and back is what it was', () => {
    table(drop(2, 'before', 1), [['- a\n- b|', '- b|\n- a']]);
    table(drop(1, 'after', 2), [['- b|\n- a', '- a\n- b|']]);
  });
});

it('changes no more than it must, as one change', () => {
  const changes: string[] = [];
  const state = EditorState.create({ doc: '- one\n- two\n  - three', selection: { anchor: 8 }, extensions: [markdown({ base: markdownLanguage })] });
  indentItems({ state, dispatch: (spec: never) => { state.update(spec).changes.iterChanges((from, to, _a, _b, insert) => changes.push(`${from}-${to}:${insert.toString()}`)); } } as unknown as EditorView);
  expect(changes).toEqual(['6-6:  ', '14-14:  ']);
});

it('moves a thousand items at once without a wait (Codex, #996)', () => {
  const doc = Array.from({ length: 1000 }, (_, i) => `${i + 1}. item ${i}`).join('\n');
  let state = EditorState.create({ doc, selection: EditorSelection.range(12, doc.length), extensions: [markdown({ base: markdownLanguage })] });
  const view = { get state() { return state; }, dispatch: (spec: TransactionSpec) => { state = state.update(spec).state; } } as unknown as EditorView;
  const began = performance.now();
  indentItems(view);
  const lines = state.doc.toString().split('\n');
  expect([lines[0], lines[1], lines[2], lines.at(-1)]).toEqual(['1. item 0', '   1. item 1', '   2. item 2', '   999. item 999']);
  outdentItems(view);
  expect(state.doc.toString()).toBe(doc);
  expect(performance.now() - began).toBeLessThan(2000);
});
