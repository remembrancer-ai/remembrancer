import { createRef, type RefObject } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { runScopeHandlers, type EditorView } from '@codemirror/view';
import { VaultCodeProvider, VaultMarkdown } from '@vault/chat-ui/markdown';
import { renderCode } from '../src/note/code-block.js';
import { MarkdownEditor } from '../src/note/editor.js';
import { languageNamed } from '../src/note/languages.js';
import { ReadNote } from '../src/note/read.js';

const writeText = vi.fn(async (_text: string) => {});
beforeEach(() => { vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); writeText.mockClear(); });

function open(text: string, plain = false) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  render(<MarkdownEditor id="c1" path="Plan.md" text={text} plain={plain} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />);
  return {
    view: () => handle.current!,
    put: (at: string) => act(async () => { const pos = handle.current!.state.doc.toString().indexOf(at.replace('|', '')); expect(pos).toBeGreaterThanOrEqual(0); handle.current!.focus(); handle.current!.dispatch({ selection: { anchor: pos + at.indexOf('|') } }); await new Promise((resolve) => setTimeout(resolve, 20)); }),
  };
}
const hidden = (): string[] => [...document.querySelectorAll('.cm-gone')].map((part) => part.textContent!);
const looks = (): string[] => [...document.querySelectorAll('.cm-line')].map((line) => line.className.replace(/cm-line|cm-activeLine/g, '').trim());
const code = '```ts\nconst bed = "north"; // [[Beans]] and **no bold**\n\nplant(bed, 3);\n```';

it('draws code as a block to write in, with its fences only while the cursor is in it (#989)', async () => {
  const { put } = open(`Above\n\n${code}\n\nend`);
  expect(looks()).toEqual(['', '', 'cm-codeblock is-first', 'cm-codeblock', 'cm-codeblock', 'cm-codeblock', 'cm-codeblock is-last', '', '']);
  expect(hidden()).toEqual(['```ts', '```']);
  expect(document.querySelector('.wa-code-copy')!.textContent).toBe('ts');
  await put('no|rth');
  expect(hidden()).toEqual([]);
  expect(document.querySelector('.wa-code-copy')).toBeNull();
  await put('en|d');
  act(() => screen.getByLabelText('Copy the code').click());
  expect(writeText).toHaveBeenCalledWith('const bed = "north"; // [[Beans]] and **no bold**\n\nplant(bed, 3);');
});

it('colors the code of a language it knows, and leaves what looks like Markdown in it', async () => {
  open(`${code}\n\n\`\`\`garden\nconst bed\n\`\`\`\n\nend`);
  await waitFor(() => expect(document.querySelectorAll('.code-key')).toHaveLength(1));
  const said = (look: string): string[] => [...document.querySelectorAll(`.${look}`)].map((part) => part.textContent!);
  expect([said('code-key'), said('code-text'), said('code-value')]).toEqual([['const'], ['"north"'], ['3']]);
  expect(said('code-note').join('')).toBe('// [[Beans]] and **no bold**');
});

it('hides no backslash in code that is read in its language', async () => {
  open('```js\nconst a = "x\\n\\"y";\n```\n\nend');
  await waitFor(() => expect(document.querySelector('.code-text')).not.toBeNull());
  expect(hidden()).toEqual(['```js', '```']);
});

it('shows the fence of code that is not closed yet, indented code, and none of it in the plain text', () => {
  open('    four spaces\n\ntext\n\n```sh\nls');
  expect(looks()).toEqual(['cm-codeblock is-first is-last', '', '', '', 'cm-codeblock is-first', 'cm-codeblock is-last']);
  expect(hidden()).toEqual([]);
  cleanup();
  open(`${code}\n\nend`, true);
  expect(document.querySelectorAll('.cm-codeblock, .wa-code-copy')).toHaveLength(0);
});

it('leaves the lines of code in a list or a quote as they are, but for its letters', () => {
  open('- a\n  ```sh\n  ls\n  ```\n\n> ```sh\n> ls\n> ```\n\nend');
  expect(document.querySelectorAll('.cm-codeblock:not(.is-inner)')).toHaveLength(0);
  expect(document.querySelectorAll('.cm-codeblock.is-inner')).toHaveLength(6);
  expect(document.querySelectorAll('.wa-code-copy')).toHaveLength(0);
});

it('knows a language by what is written after the fence', () => {
  expect(['TS', 'ts title="Plan"', 'jsonc', 'bash{1,3}', 'c++', 'garden', ''].map((info) => languageNamed(info)?.name)).toEqual(['typescript', 'typescript', 'json', 'bash', 'cpp', undefined, undefined]);
});

it('colors code in the reading view too, and copies it', async () => {
  render(<ReadNote text={`${code}\n\n\`\`\`garden\nbeds <b>\n\`\`\``} path="Plan.md" onOpen={() => {}} />);
  await waitFor(() => expect(document.querySelector('.wa-code .code-key')!.textContent).toBe('const'));
  expect([...document.querySelectorAll('.wa-code pre')].map((block) => block.textContent)).toEqual(['const bed = "north"; // [[Beans]] and **no bold**\n\nplant(bed, 3);', 'beds <b>']);
  act(() => screen.getAllByLabelText('Copy the code')[1]!.click());
  expect(writeText).toHaveBeenCalledWith('beds <b>');
});

it('starts a new line of code where the one above it starts', async () => {
  const { view, put } = open('```ts\n  plant({ bed: 1,\n```\n\nend');
  await waitFor(() => expect(document.querySelector('.code-field')!.textContent).toBe('bed'));
  await put('1,|');
  act(() => { runScopeHandlers(view(), new KeyboardEvent('keydown', { key: 'Enter' }), 'editor'); });
  expect(view().state.doc.toString()).toBe('```ts\n  plant({ bed: 1,\n  \n```\n\nend');
});

it('copies indented code without the spaces of its fence, as the reading view does', () => {
  const text = '  ```py\n  print(1)\n    print(2)\n print(3)\n  ```\n\nend';
  open(text);
  act(() => screen.getByLabelText('Copy the code').click());
  cleanup();
  render(<ReadNote text={text} path="Plan.md" onOpen={() => {}} />);
  act(() => screen.getByLabelText('Copy the code').click());
  expect(writeText.mock.calls).toEqual([['print(1)\n  print(2)\nprint(3)'], ['print(1)\n  print(2)\nprint(3)']]);
});

it('leaves code as it stands while more text comes in below it', async () => {
  const drawn = (more: string) => <VaultCodeProvider render={renderCode}><VaultMarkdown text={`${code}\n\n${more}`} /></VaultCodeProvider>;
  const { rerender } = render(drawn('An'));
  await waitFor(() => expect(document.querySelector('.code-key')).not.toBeNull());
  const key = document.querySelector('.code-key');
  rerender(drawn('An answer'));
  expect(document.querySelector('.code-key')).toBe(key);
});
