import { createRef, type RefObject } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EditorView } from '@codemirror/view';
import { forgetAnswers } from '../src/lib/data.js';
import { engine } from '../src/lib/server.js';
import { MarkdownEditor } from '../src/note/editor.js';
import { partOf } from '../src/note/part.js';
import { ReadNote } from '../src/note/read.js';

const NODES: Record<string, string> = {
  Beans: '# Beans\n\nSow them in May.\n\n## Water\n\nDaily.\n\n### Hoses\n\nTwo.\n\n## Paint\n\nGreen, see [[Shed]].',
  Loop: 'Around: \n\n![[Loop]]\n\n![[Beans#Paint]]',
};
const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  vi.spyOn(engine, 'run').mockImplementation((async (_name: string, { title }: { title: string }) => {
    asked.push(title);
    if (!(title in NODES)) throw new Error('Node not found');
    return { data: { id: title, title, file_path: `Notes/${title}.md`, body: NODES[title] }, warnings: [] };
  }) as never);
});
afterEach(() => { cleanup(); forgetAnswers(); vi.restoreAllMocks(); });

const boxes = (): string[] => [...document.querySelectorAll('.wa-embed')].map((box) => box.textContent!);
const read = (text: string, onOpen = vi.fn()) => { render(<ReadNote text={text} path="Notes/Plan.md" onOpen={onOpen} />); return onOpen; };

it('shows an embedded node, or the part of it that is named, and opens it (#989)', async () => {
  const onOpen = read('Above\n![[Beans#Water]]\nbelow ![[Beans]] in a line');
  await waitFor(() => expect(boxes()).toEqual(['Beans › WaterWater\nDaily.\nHoses\nTwo.']));
  expect(document.querySelector('p section')).toBeNull();
  fireEvent.click(screen.getByText('Beans › Water'));
  expect(onOpen).toHaveBeenLastCalledWith({ title: 'Beans', heading: 'Water' });
});

it('opens the links in an embedded node', async () => {
  const onOpen = read('![[Beans#Paint]]');
  await waitFor(() => expect(screen.getByText('Shed')).toBeTruthy());
  fireEvent.click(screen.getByText('Shed'));
  expect(onOpen).toHaveBeenLastCalledWith({ title: 'Shed' });
});

it('never shows a node in itself', async () => {
  read('![[Loop]]');
  await waitFor(() => expect(boxes()[1]).toBe('Beans › PaintPaint\nGreen, see Shed.'));
  expect(boxes()).toHaveLength(2);
  cleanup();
  render(<ReadNote text="![[Loop]]" path="Notes/Loop.md" onOpen={() => {}} />);
  await waitFor(() => expect(screen.getByText('Loop')).toBeTruthy());
  expect(boxes()).toEqual([]);
});

it('says when there is no such node or part', async () => {
  read('![[Nobody]]\n\n![[Beans#Nowhere]]');
  await waitFor(() => expect([...document.querySelectorAll('.wa-embed-problem')].map((one) => one.textContent)).toEqual(['“Nobody” can’t be shown here: Node not found', 'Nothing in this node is named “Nowhere”.']));
});

it('leaves files as they are', () => {
  read('![[plan.pdf]]\n\n![[board.canvas]]\n\n![[pic.png]]');
  expect(asked).toEqual([]);
  expect(document.querySelectorAll('.wa-embed')).toHaveLength(0);
  expect(document.querySelectorAll('img')).toHaveLength(1);
});

it('shows it in the editor, and below its line while the cursor is there', async () => {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  render(<MarkdownEditor id="e1" path="Notes/Plan.md" text={'Above\n![[Beans#Water]]\nbelow\n\n- ![[Beans]]\n\n`![[Beans]]`\n\nend'} plain={false} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />);
  await waitFor(() => expect(boxes()).toHaveLength(1));
  const lines = (): string[] => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent!);
  expect(lines()).not.toContain('![[Beans#Water]]');
  const box = document.querySelector('.cm-drawn.is-embed')!;
  act(() => { fireEvent.mouseDown(box.querySelector('.wa-embed-in')!); });
  await waitFor(() => expect(lines()).toContain('![[Beans#Water]]'));
  expect(handle.current!.state.selection.main.head).toBe('Above\n![[Beans#Water]]'.length);
  expect(document.querySelector('.cm-drawn.is-embed')).toBe(box);
  // Typing another name asks for it once, when the typing stops.
  for (const letter of 'xyz') act(() => { handle.current!.dispatch({ changes: { from: 'Above\n![[Beans'.length, insert: letter }, userEvent: 'input.type' }); });
  await waitFor(() => expect(asked).toHaveLength(2), { timeout: 2000 });
  expect(handle.current!.state.doc.line(2).text).toBe('![[Beanszyx#Water]]');
  expect(asked).toEqual(['Beans', 'Beanszyx']);
});

it('finds the part of a text by heading or block', () => {
  const text = '# A\n\nfirst\nsecond ^one\n\n- x\n- y ^two\n  - under y\n- z\n\n| a |\n| - |\n\n^three\n\n## B\n\nin b\n\n# C\n\nin c';
  expect(partOf(text, '')).toBe(text);
  expect(partOf(text, 'b')).toBe('## B\n\nin b');
  expect(partOf(text, 'A#B')).toBe('## B\n\nin b');
  expect(partOf(text, '^one')).toBe('first\nsecond');
  expect(partOf(text, '^two')).toBe('- y\n  - under y');
  expect(partOf(text, '^three')).toBe('| a |\n| - |');
  expect(partOf('- Parent ^it\n\n  - Child\n\n    more\n- Sibling', '^it')).toBe('- Parent\n\n  - Child\n\n    more');
  const js = '```js\nconst a = 1;\n\nconst b = 2; ^no\n```';
  expect(partOf(`x\n\n${js}\n^sample\n\ny`, '^sample')).toBe(js);
  expect(partOf(`x\n\n${js}\n\n^sample\n\ny`, '^sample')).toBe(js);
  expect(partOf(js, '^no')).toBeNull();
  expect(partOf('- a\n    - b ^deep\n        - c\n    - d', '^deep')).toBe('- b\n    - c');
  expect(partOf('> one\n> two ^quote\n\nend', '^quote')).toBe('> one\n> two');
  expect(partOf('> [!note] T\n> in it\n\n^call', '^call')).toBe('> [!note] T\n> in it');
  expect(partOf('- [ ] dig ^task\n- sow', '^task')).toBe('- [ ] dig');
  expect(partOf('| a |\n| - |\n| b |\n^tight', '^tight')).toBe('| a |\n| - |\n| b |');
  expect(partOf('x\n\n    a\n    b\n\n^indented', '^indented')).toBe('    a\n    b');
  expect(partOf('^first', '^first')).toBeNull();
  expect([partOf(text, 'D'), partOf(text, '^four')]).toEqual([null, null]);
});

it('gives a part the addresses that are written elsewhere in the node (#1055)', async () => {
  const text = '# Beans\n\n[guide]: https://example.com/first "The guide"\n\n## Water\n\nSee the [Guide][guide]. ^one\n\n## More\n\n%%\n\n[guide]: https://example.com/hidden\n\n%%\n\n[guide]: https://example.com/second\n[^1]: footnote\n';
  const addresses = '[guide]: https://example.com/first "The guide"\n[guide]: https://example.com/second\n\n';
  expect(partOf(text, 'Water')).toBe(`${addresses}## Water\n\nSee the [Guide][guide]. ^one`);
  expect(partOf(text, '^one')).toBe(`${addresses}See the [Guide][guide].`);
  expect([partOf(text, ''), partOf(text, 'Nowhere'), partOf('## A\n\n[x]: y', 'B')]).toEqual([text, null, null]);
  // One in a quote or a list counts for the whole node, and of two the first (Codex, #1067).
  expect(partOf('## A\n\n> [guide]:\n> /first\n> "The guide"\n\n[Guide][guide]\n\n## B\n\n- [bed]: /bed\n\n[guide]: /second', 'A')).toBe('[guide]: /first "The guide"\n[bed]: /bed\n[guide]: /second\n\n## A\n\n> [guide]:\n> /first\n> "The guide"\n\n[Guide][guide]');
  NODES.Guided = text;
  read('![[Guided#Water]]');
  await waitFor(() => expect(boxes()).toEqual(['Guided › WaterWater\nSee the Guide. ^one']));
  expect(screen.getByText<HTMLAnchorElement>('Guide').href).toBe('https://example.com/first');
});

it('leaves an embed in code of several lines as it is', () => {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  render(<MarkdownEditor id="e2" path="Notes/Plan.md" text={'`example\n![[Beans]]\nend`\n\nend'} plain={false} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />);
  expect(document.querySelector('.cm-drawn')).toBeNull();
  expect(asked).toEqual([]);
});

it('keeps the box of an embedded node while the text around it changes', async () => {
  const drawn = (more: string) => <ReadNote text={`![[Beans#Water]]\n\n${more}`} path="Notes/Plan.md" onOpen={onOpen} />, onOpen = vi.fn();
  const { rerender } = render(drawn('a'));
  await waitFor(() => expect(boxes()).toHaveLength(1));
  const box = document.querySelector('.wa-embed');
  rerender(drawn('ab'));
  expect(document.querySelector('.wa-embed')).toBe(box);
});
