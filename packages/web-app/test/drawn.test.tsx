import { createRef, type RefObject } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { closeSearchPanel, openSearchPanel } from '@codemirror/search';
import type { EditorView } from '@codemirror/view';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { commentsIn } from '@vault/chat-ui/markdown';
import { commentsOf } from '../src/note/comments.js';
import { MarkdownEditor } from '../src/note/editor.js';
import { ReadNote, sized } from '../src/note/read.js';

afterEach(cleanup);

function open(text: string, plain = false) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>, onOpenLink = vi.fn();
  render(<MarkdownEditor id="n1" path="Projects/Acme/Plan.md" text={text} plain={plain} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={onOpenLink} />);
  const view = (): EditorView => handle.current!;
  return {
    view, onOpenLink,
    /** The editor hears of its focus a moment later. */
    put: (at: string) => act(async () => { const pos = view().state.doc.toString().indexOf(at.replace('|', '')); expect(pos).toBeGreaterThanOrEqual(0); view().focus(); view().dispatch({ selection: { anchor: pos + at.indexOf('|') } }); await new Promise((resolve) => setTimeout(resolve, 20)); }),
    /** The text beside the cursor. */
    by: (): string => { const { doc, selection: { main: { head } } } = view().state; return `${doc.sliceString(doc.lineAt(head).from, head)}|${doc.sliceString(head, doc.lineAt(head).to)}`; },
  };
}
const images = (): string[] => [...document.querySelectorAll<HTMLImageElement>('.cm-picture img')].map((image) => decodeURIComponent(image.getAttribute('src')!.replace(/^.*\//, '')));
const table = '| Bed | Plant |\n| --- | :-: |\n| North | **Beans** |\n| South |  |\n| [[Plan\\|its plan]] | a \\| b |';

it('draws the images of the vault, and keeps one that is being written below its text (#989)', async () => {
  const { put } = open('![[garden.png|300x200]] and ![the beds|80](a%20b.png)\n\nend');
  expect(images()).toEqual(['garden.png', 'a b.png']);
  const [first, second] = [...document.querySelectorAll<HTMLImageElement>('.cm-picture img')];
  expect([first!.width, first!.height, first!.alt]).toEqual([300, 200, 'garden.png']);
  expect([second!.width, second!.alt]).toEqual([80, 'the beds']);
  expect(document.querySelector('.cm-content')!.textContent).toBe(' and end');
  await put('gar|den');
  expect(document.querySelector('.cm-content')!.textContent).toBe('![[garden.png|300x200]] and end');
  expect(document.querySelectorAll('.cm-picture.is-below')).toHaveLength(1);
});

it('looks for a file at the top of the vault, then beside the node, and says when there is none', () => {
  open('![plan](pics/plan.png)\n\nend');
  const image = document.querySelector('.cm-picture img')!;
  expect(images()).toEqual(['pics/plan.png']);
  fireEvent.error(image);
  expect(images()).toEqual(['Projects/Acme/pics/plan.png']);
  fireEvent.error(image);
  expect(document.querySelector('.cm-picture')!.textContent).toBe('plan (image not found)');
});

it('leaves an image of another site, other files, code and the plain text as they are written', () => {
  const text = '![x](https://example.com/a.png) ![[a.pdf]] `![[a.png]]` \\![[a.png]] [[a.png]]\n\n```\n![[a.png]]\n```\n\n![first\nsecond](garden.png)\n\nend';
  open(text);
  expect(document.querySelectorAll('.cm-picture')).toHaveLength(0);
  cleanup();
  open(`![[a.png]]\n\n${table}`, true);
  expect(document.querySelectorAll('.cm-picture, .cm-drawn.is-table')).toHaveLength(0);
});

it('draws a table, with its links and its columns, and as text while the cursor is in it', async () => {
  const { put, onOpenLink } = open(`Above\n\n${table}\n\nend`);
  expect([...document.querySelectorAll('.cm-drawn.is-table tr')].map((row) => [...row.children].map((cell) => cell.textContent))).toEqual([['Bed', 'Plant'], ['North', 'Beans'], ['South', ''], ['its plan', 'a | b']]);
  fireEvent.mouseDown(screen.getByText('its plan'));
  act(() => screen.getByText('its plan').click());
  expect(onOpenLink).toHaveBeenCalledWith('Plan', undefined);
  await put('Nor|th');
  expect(document.querySelectorAll('.cm-drawn.is-table')).toHaveLength(0);
  expect(document.querySelectorAll('.cm-table-text')).toHaveLength(5);
  await put('en|d');
  expect(document.querySelectorAll('.cm-drawn.is-table')).toHaveLength(1);
});

it('knows the addresses that are elsewhere in the text, and follows a change of one (Codex, #1006)', () => {
  const { view } = open('| a |\n| - |\n| [Guide][docs] and [^1] |\n\ntext\n\n[docs]: https://example.com/one "The guide"\n\n[^1]: a note');
  const link = (): HTMLAnchorElement => document.querySelector<HTMLAnchorElement>('.cm-drawn.is-table a')!;
  expect([link().textContent, link().href]).toEqual(['Guide', 'https://example.com/one']);
  expect(document.querySelector('.cm-drawn.is-table')!.textContent).toMatch(/^\s*a\s*Guide and \[\^1\]\s*$/);
  const at = view().state.doc.toString().indexOf('one "');
  act(() => view().dispatch({ changes: { from: at, to: at + 3, insert: 'two' } }));
  expect(link().href).toBe('https://example.com/two');
});

it('puts the cursor in the cell that is clicked, empty ones too', async () => {
  const { by, put } = open(`${table}\n\nend`);
  const click = async (row: number, cell: number): Promise<string> => { await put('en|d'); act(() => { fireEvent.mouseDown(document.querySelectorAll('.cm-drawn.is-table tr')[row]!.children[cell]!, { button: 0 }); }); return by(); };
  expect([await click(0, 1), await click(1, 0), await click(1, 1), await click(2, 1), await click(3, 1)]).toEqual(['| Bed | |Plant |', '| |North | **Beans** |', '| North | |**Beans** |', '| South | | |', '| [[Plan\\|its plan]] | |a \\| b |']);
});

it('lets the text of a file that a table links to be selected (Codex, #1006)', async () => {
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  const { put, by } = open('| a |\n| - |\n| [[beds.pdf]] |\n\nend');
  await put('en|d');
  act(() => screen.getByText('beds.pdf').click());
  const text = document.querySelector('.cm-drawn.is-table dialog .wa-form')!;
  expect(fireEvent.mouseDown(text, { button: 0 })).toBe(true);
  expect(by()).toBe('en|d');
  vi.unstubAllGlobals();
});

it('leaves a table in a list or a quote as text, and follows one that is written elsewhere', () => {
  const { view } = open('- a\n\n  | b |\n  | - |\n  | c |\n\n> | d |\n> | - |\n\nend');
  expect(document.querySelectorAll('.cm-drawn.is-table')).toHaveLength(0);
  act(() => view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: 'top\n\n| b |\n| - |\n| c |\n' } }));
  expect(document.querySelector('.cm-drawn.is-table')!.textContent).toMatch(/b\s*c/);
  act(() => view().dispatch({ changes: { from: 0, insert: 'more ' } }));
  expect(document.querySelectorAll('.cm-drawn.is-table')).toHaveLength(1);
});

it('reads the size of an image, in the Read view too', () => {
  expect([sized('300'), sized('the beds|300x200'), sized('the beds'), sized('')]).toEqual([{ alt: '', width: 300 }, { alt: 'the beds', width: 300, height: 200 }, { alt: 'the beds' }, { alt: '' }]);
  render(<ReadNote text={'![[a.png|300]] ![the beds|80](b.png) ![[c.png]]'} path="Plan.md" onOpen={() => {}} />);
  expect([...document.querySelectorAll('img')].map((image) => [image.alt, image.getAttribute('width')])).toEqual([['a.png', '300'], ['the beds', '80'], ['c.png', null]]);
});

const callout = '> [!warning] Rain **tonight**\n> Cover the [[Beans]].\n> - North bed\n> - South bed';
const lines = (): string[] => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent!);

it('draws a callout, and shows it as text while the cursor is in it (#989)', async () => {
  const { put, onOpenLink } = open(`Above\n\n${callout}\n\nend`);
  const drawn = document.querySelector('.cm-drawn.is-callout .vm-callout.is-orange')!;
  expect([drawn.querySelector('.vm-callout-title')!.textContent, [...drawn.querySelectorAll('li')].map((item) => item.textContent)]).toEqual(['Rain tonight', ['North bed', 'South bed']]);
  // Nothing of the quote's own lines is left around it.
  expect(lines()).toEqual(['Above', '', '', 'end']);
  act(() => screen.getByText('Beans').click());
  expect(onOpenLink).toHaveBeenCalledWith('Beans', undefined);
  await put('Cov|er');
  expect(document.querySelector('.cm-drawn')).toBeNull();
  expect(lines()).toHaveLength(8);
  await put('en|d');
  expect(document.querySelectorAll('.cm-drawn.is-callout')).toHaveLength(1);
});

it('puts the cursor at the words of a callout that are clicked', async () => {
  const { by, put } = open('> [!note] Beds\n> North, then south.\n>\n> North again, in **May**.\n\nend');
  const click = async (on: string, nth = 0): Promise<string> => { await put('en|d'); act(() => { fireEvent.mouseDown(document.querySelectorAll(on)[nth]!, { button: 0 }); }); return by(); };
  expect(await click('.vm-callout p', 1)).toBe('> |North again, in **May**.');
  expect(await click('.vm-callout strong')).toBe('> North again, in **|May**.');
  expect(await click('.vm-callout-name')).toBe('> [!note] |Beds');
  expect(await click('.vm-callout')).toBe('> [!note] |Beds');
});

it('folds a callout by its title without writing in it', async () => {
  const { view, by, put } = open('top\n> [!note]- Later\n> Body.\n\nend');
  await put('en|d');
  const title = document.querySelector<HTMLElement>('summary.vm-callout-title')!;
  // The press leaves the focus where it was; the click that follows is the browser's own.
  expect(fireEvent.mouseDown(title, { button: 0 })).toBe(false);
  expect(by()).toBe('en|d');
  expect(document.querySelectorAll('.cm-drawn.is-callout')).toHaveLength(1);
  expect(view().state.doc.toString()).toBe('top\n> [!note]- Later\n> Body.\n\nend');
});

it('leaves a plain quote and a callout in a list as text', () => {
  open('> Just a quote.\n\n- a\n  > [!note] In a list\n\n[!note] no quote\n\nend');
  expect(document.querySelectorAll('.cm-drawn')).toHaveLength(0);
});

it('shows what a search finds in a drawn callout, though the editor has not the focus', async () => {
  const { view } = open(`${callout}\n\nend`);
  const at = view().state.doc.toString().indexOf('South');
  act(() => { openSearchPanel(view()); view().contentDOM.blur(); view().dispatch({ selection: { anchor: at, head: at + 5 } }); });
  expect(document.querySelector('.cm-drawn')).toBeNull();
  act(() => { closeSearchPanel(view()); view().contentDOM.blur(); });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(document.querySelectorAll('.cm-drawn.is-callout')).toHaveLength(1);
});

it('marks ==highlights==, and hides their marks except at the cursor (#989)', async () => {
  const { put } = open('A ==**north** bed== and a == b, c == d, `==code==`\n\nend');
  await put('en|d');
  expect([...document.querySelectorAll('.vm-mark')].map((part) => part.textContent).join('')).toBe('==**north** bed==');
  expect([...document.querySelectorAll('.cm-gone')].map((part) => part.textContent)).toEqual(['==', '**', '**', '==', '`', '`']);
  await put('nor|th');
  expect([...document.querySelectorAll('.cm-gone')].map((part) => part.textContent)).toEqual(['`', '`']);
});

it('ticks a task in a drawn callout, and keeps it unfolded', () => {
  const { view } = open('> [!todo]- Beds\n> - [ ] Dig\n>   - [x] Sow\n> - [ ] Water\n\n- [ ] outside');
  const boxes = (): HTMLInputElement[] => [...document.querySelectorAll<HTMLInputElement>('.cm-drawn input')], details = document.querySelector('details')!;
  details.open = true;
  expect(boxes().map((box) => [box.checked, box.disabled])).toEqual([[false, false], [true, false], [false, false]]);
  const water = boxes()[2]!;
  act(() => { fireEvent.click(water); });
  expect(view().state.doc.toString()).toBe('> [!todo]- Beds\n> - [ ] Dig\n>   - [x] Sow\n> - [x] Water\n\n- [ ] outside');
  act(() => { fireEvent.click(boxes()[1]!); });
  expect(view().state.doc.toString()).toBe('> [!todo]- Beds\n> - [ ] Dig\n>   - [ ] Sow\n> - [x] Water\n\n- [ ] outside');
  expect(document.querySelector('details')).toBe(details);
  expect(details.open).toBe(true);
  expect(boxes()[2]).toBe(water);
  expect(boxes().map((box) => box.checked)).toEqual([false, false, true]);
});

it('finds the line that was pressed in a callout of several', () => {
  const { view } = open('> [!note] Title\n> First bed\n> Second bed\n> bed again\n> bed &amp; path, 2 \\* bed\n\nend');
  const words = [...document.querySelectorAll('.cm-drawn p')].find((one) => one.textContent!.includes('First'))!.firstChild!;
  const press = (what: string, letters: number): string => {
    Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode: words, offset: words.nodeValue!.indexOf(what) + letters }) });
    act(() => { fireEvent.mouseDown(words.parentElement!); });
    const { head } = view().state.selection.main;
    act(() => { view().dispatch({ selection: { anchor: view().state.doc.length } }); });
    return `${view().state.doc.lineAt(head).text.slice(0, head - view().state.doc.lineAt(head).from)}|`;
  };
  try { expect([press('First bed', 5), press('Second bed', 3), press('bed again', 0), press('path', 2), press('* bed', 3), press('& path', 0)]).toEqual(['> First|', '> Sec|', '> |', '> bed &amp; pa|', '> bed &amp; path, 2 \\* b|', '> bed|']); } finally { Reflect.deleteProperty(document, 'caretPositionFromPoint'); }
});

it('goes to the start of a callout when no letter is where it was pressed', () => {
  const { view } = open('> [!note] Title\n> - one\n\nend');
  act(() => { fireEvent.mouseDown(document.querySelector('.cm-drawn')!); });
  expect(view().state.selection.main.head).toBe('> [!note] '.length);
});

it('draws nothing that is in a comment, which the reading view hides (#1055)', () => {
  const drawn = (): number => document.querySelectorAll('.cm-drawn, .cm-picture').length;
  for (const block of ['![[Beans]]', '![[a.png]]', '![b](b.png)', '| a |\n| - |\n| b |', '> [!note] Beds\n> North', '```mermaid\ngraph TD\n```']) {
    for (const [text, count] of [[block, 1], [`%%\n${block}\n%%`, 0], [`%%\n\n${block}\n\n%%`, 0], [`a <!-- b\n\n${block}\n\n-->`, 0], [`%% never closed\n\n${block}`, 0]] as const) {
      open(`${text}\n\nend`);
      expect([text, drawn()]).toEqual([text, count]);
      cleanup();
    }
  }
  // What follows a comment in the same paragraph, and what only looks like one.
  for (const text of ['%%\nx\n%%\n![[a.png]]\n![[Beans]]', '`%%`\n\n![[a.png]]\n\n![[Beans]]', '100\\%%\n\n![[a.png]]\n\n![[Beans]]', '%% ` %%\n\n![[a.png]]\n\n![[Beans]]\n\n`']) {
    open(`${text}\n\nend`);
    expect([text, drawn()]).toEqual([text, 2]);
    cleanup();
  }
});

it('draws what was in a comment once the comment is gone, and reads no address in one (#1055)', () => {
  const { view } = open('%%\n\n| a |\n| - |\n| [Guide][docs] |\n\n%%\n\n%%\n\n[docs]: https://example.com/old\n\n%%\n\n[docs]: https://example.com/new');
  expect(document.querySelector('.cm-drawn')).toBeNull();
  act(() => view().dispatch({ changes: [{ from: 0, to: 2 }, { from: view().state.doc.toString().indexOf('\n%%') + 1, to: view().state.doc.toString().indexOf('\n%%') + 3 }] }));
  expect(document.querySelector<HTMLAnchorElement>('.cm-drawn.is-table a')!.href).toBe('https://example.com/new');
  act(() => view().dispatch({ changes: { from: 0, insert: '<!--' } }));
  expect(document.querySelector('.cm-drawn')).toBeNull();
});

it('finds the comments where the reading view does (#1055)', () => {
  const pieces = ['%%', '%%', '<!--', '-->', '`', '``', '\n```\n', '\n~~~\n', '\n\n', '\n', ' ', 'word', '\\', '\n\n    code ', '\n- item ', '\n> quote ', '![[Beans]]', '\n# Heading '];
  let seed = 7;
  const next = (below: number): number => { seed = (seed * 48271) % 2147483647; return seed % below; };
  for (let n = 0; n < 1000; n++) {
    const text = Array.from({ length: 3 + next(12) }, () => pieces[next(pieces.length)]).join('');
    expect([text, commentsOf(text, markdownLanguage.parser.parse(text))]).toEqual([text, commentsIn(text)]);
  }
});
