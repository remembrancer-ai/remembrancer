import { createRef, type RefObject } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { EditorView } from '@codemirror/view';
import { MarkdownEditor } from '../src/note/editor.js';
import { ReadNote } from '../src/note/read.js';

// jsdom measures no letters, so Mermaid itself can't draw here.
const { drawDiagram } = vi.hoisted(() => ({
  drawDiagram: vi.fn(async (text: string, _dark: boolean, _width: number) => {
    if (text.includes('broken')) throw new Error('Parse error on line 2:\n...broken');
    return { id: 'diagram-1', svg: `<svg id="diagram-1"><style>#diagram-1 { color: red }</style><text>${text.split('\n')[1]!.trim()}</text></svg>` };
  }),
}));
vi.mock('../src/note/mermaid.js', () => ({ drawDiagram, keptDrawing: () => null }));
afterEach(() => { cleanup(); drawDiagram.mockClear(); delete document.documentElement.dataset.theme; });

const diagram = (inside: string): string => `\`\`\`mermaid\ngraph TD\n  ${inside}\n\`\`\``;
function open(text: string, plain = false) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  render(<MarkdownEditor id="d1" path="Plan.md" text={text} plain={plain} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />);
  return () => handle.current!;
}

it('draws a diagram in the reading view, each with ids of its own (#989)', async () => {
  render(<ReadNote text={`${diagram('A')}\n\n${diagram('A')}`} path="Plan.md" onOpen={() => {}} />);
  await waitFor(() => expect(document.querySelectorAll('.wa-diagram-in svg')).toHaveLength(2));
  const [one, two] = [...document.querySelectorAll('.wa-diagram-in svg')];
  expect(one!.id).not.toBe(two!.id);
  expect(one!.querySelector('style')!.textContent).toBe(`#${one!.id} { color: red }`);
  expect(document.querySelector('.wa-code')).toBeNull();
});

it('opens a link in a diagram in a new tab, and only one to a site', async () => {
  const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
  drawDiagram.mockResolvedValueOnce({ id: 'diagram-1', svg: '<svg id="diagram-1"><a xlink:href="https://example.com/"><text>out</text></a><a href="javascript:window.hacked=1"><text>bad</text></a></svg>' });
  render(<ReadNote text={diagram('A')} path="Plan.md" onOpen={() => {}} />);
  await waitFor(() => expect(document.querySelectorAll('.wa-diagram-in a')).toHaveLength(2));
  for (const text of document.querySelectorAll('.wa-diagram-in a text')) expect(fireEvent.click(text)).toBe(false);
  expect(opened.mock.calls).toEqual([['https://example.com/', '_blank', 'noreferrer']]);
  opened.mockRestore();
});

it('shows the text of a diagram that can’t be drawn, and says why', async () => {
  render(<ReadNote text={diagram('broken')} path="Plan.md" onOpen={() => {}} />);
  await waitFor(() => expect(document.querySelector('.wa-diagram-problem')!.textContent).toBe('This diagram can’t be drawn. Parse error on line 2.'));
  expect(document.querySelector('.wa-diagram pre')!.textContent).toBe('graph TD\n  broken');
});

it('draws it again when the app turns dark', async () => {
  render(<ReadNote text={diagram('A')} path="Plan.md" onOpen={() => {}} />);
  await waitFor(() => expect(document.querySelector('.wa-diagram-in')).not.toBeNull());
  document.documentElement.dataset.theme = 'dark';
  await waitFor(() => expect(drawDiagram.mock.calls.map(([, dark]) => dark)).toEqual([false, true]));
});

it('draws a diagram in the text, and shows its text when it is pressed', async () => {
  const view = open(`Above\n\n${diagram('North --> South')}\n\nend`);
  await waitFor(() => expect(document.querySelector('.cm-drawn.is-diagram svg text')).not.toBeNull());
  act(() => { fireEvent.mouseDown(document.querySelector('.cm-drawn.is-diagram')!); });
  await waitFor(() => expect(document.querySelector('.cm-drawn')).toBeNull());
  const { doc, selection } = view().state;
  expect(doc.lineAt(selection.main.head).number).toBe(4);
  expect(document.querySelectorAll('.cm-codeblock')).toHaveLength(4);
});

it('leaves a diagram that is still being written, an empty one, and the plain text as they are', () => {
  open('```mermaid\ngraph TD\n  A');
  expect(document.querySelector('.cm-drawn')).toBeNull();
  cleanup();
  open('```mermaid\n```\n\nend');
  expect(document.querySelector('.cm-drawn')).toBeNull();
  cleanup();
  open(`${diagram('A')}\n\nend`, true);
  expect(document.querySelector('.cm-drawn')).toBeNull();
});
