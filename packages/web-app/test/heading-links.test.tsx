import { createRef, type RefObject } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import { wikilinksToMarkdownLinks } from '@vault/chat-ui/markdown';
import { forgetAnswers } from '../src/lib/data.js';
import { go } from '../src/lib/router.js';
import { engine, ToolError } from '../src/lib/server.js';
import { dismiss, useToasts } from '../src/lib/toasts.js';
import { VaultProvider } from '../src/lib/vault.js';
import { MarkdownEditor, wikilinkAt } from '../src/note/editor.js';
import { headingLink, headingNamed, outlineOf } from '../src/note/outline.js';
import NotePage from '../src/pages/note.js';

Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
afterEach(() => { cleanup(); for (const { id } of toasts) dismiss(id); forgetAnswers(); vi.restoreAllMocks(); localStorage.clear(); history.replaceState(null, '', '/app/'); });

const ACME = '# Terms: price #1\n\n## Risks\n\n## The **long** list\n\n## Risks\n';

/** An editor with `|` where the cursor is, and what its menu offers there. */
function write(marked: string) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  const findHeadings = vi.fn(async (link: string) => (link === 'Acme' ? outlineOf(ACME) : []));
  render(<MarkdownEditor id="n1" path="Notes/One.md" text={marked.replace('|', '')} plain={false} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => [{ to: 'Acme' }, { to: 'Acme plan' }]} findHeadings={findHeadings} onFiles={async () => null} onOpenLink={() => {}} />);
  const view = handle.current!;
  const shown = (): string => { const { head } = view.state.selection.main, text = view.state.doc.toString(); return `${text.slice(0, head)}|${text.slice(head)}`; };
  const offered = async (): Promise<string[]> => { await waitFor(() => expect(document.querySelector('.cm-tooltip-autocomplete li')).toBeTruthy()); return currentCompletions(view.state).map(({ label, detail }) => (detail ? `${detail} ${label}` : label)); };
  act(() => { view.focus(); view.dispatch({ selection: { anchor: marked.indexOf('|') } }); startCompletion(view); });
  const type = (text: string): void => act(() => { const { head } = view.state.selection.main; view.dispatch({ changes: { from: head, insert: text }, selection: { anchor: head + text.length }, userEvent: 'input.type' }); });
  const pick = async (label: string): Promise<void> => { const option = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find((one) => one.textContent!.startsWith(label))!; await act(async () => { fireEvent.mouseDown(option); }); };
  return { view, shown, offered, type, pick, findHeadings };
}

it('lists the headings of a node after its name, and links to the one picked (#989)', async () => {
  const { shown, offered, pick, type, findHeadings } = write('See [[Acme#|]] now');
  // Of two with one name, a link leads to the first.
  expect(await offered()).toEqual(['H1 Terms: price #1', 'H2 Risks', 'H2 The long list']);
  type('LI');
  await waitFor(async () => expect(await offered()).toEqual(['H2 The long list']));
  // Read once for all that is typed after it.
  expect(findHeadings.mock.calls).toEqual([['Acme']]);
  await pick('The long list');
  expect(shown()).toBe('See [[Acme#The **long** list]]| now');
});

it('writes a heading without what would end the link or start another part of it', async () => {
  const { shown, offered, pick } = write('[[Acme#pri|');
  await offered();
  await pick('Terms');
  expect(shown()).toBe('[[Acme#Terms price 1]]|');
});

it('lists the headings of the text itself when no node is named', async () => {
  const { shown, offered, pick } = write('# One\n\n## Two\n\n[[#|]]');
  expect(await offered()).toEqual(['H1 One', 'H2 Two']);
  await pick('Two');
  expect(shown()).toBe('# One\n\n## Two\n\n[[#Two]]|');
});

it('goes on to the headings of the name chosen in the menu with #', async () => {
  const { view, shown, offered } = write('[[Ac|]]');
  expect(await offered()).toEqual(['Acme', 'Acme plan']);
  act(() => { expect(view.state.facet(EditorView.inputHandler).some((handle) => handle(view, 4, 4, '#', () => view.state.update({})))).toBe(true); });
  expect(shown()).toBe('[[Acme#|]]');
  await waitFor(async () => expect(await offered()).toContain('H2 Risks'));
});

const NODES: Record<string, string> = { Plan: '# Plan\n\nSee [[Acme#The **long** list|the list]], [[Acme#Gone]], [[Acme#^b1|a block]], [[Nobody#Risks|no one]] and [[#Later]].\n\n## Later\n', Acme: ACME };
const row = (title: string) => ({ id: title.toLowerCase(), title, file_path: `Notes/${title}.md`, types: [], fields: {}, body: NODES[title], version: 1, relationships: { outgoing: {}, incoming: {} }, memories: [] });
it('takes no name with # when none was typed: that is for a heading of the text itself', async () => {
  const { view, offered } = write('# One\n\n[[|]]');
  expect(await offered()).toEqual(['Acme', 'Acme plan']);
  expect(view.state.facet(EditorView.inputHandler).some((handle) => handle(view, 9, 9, '#', () => view.state.update({})))).toBe(false);
});

it.each(['See [docs](https://acme.example)', 'Use `a|b` | c', '[[Acme|they]] said: %%no%% #1', 'C:\\temp ^x'])('writes a link that leads to “%s”', (heading) => {
  const headings = outlineOf(`# First\n## ${heading}\n`), line = `[[Plan#${headingLink(headings[1]!.written)}]]`;
  expect(wikilinkAt(line, 4)).toBe(line.slice(2, -2));
  expect(wikilinksToMarkdownLinks(line)).toMatch(/^\[.*\]\(vault:/);
  expect(headingNamed(headings, line.slice(7, -2))).toBe(1);
});

let toasts: ReturnType<typeof useToasts> = [];
const said = (): string[] => toasts.map(({ text }) => text);
function Said() { toasts = useToasts(); return null; }

/** The page with the node Plan on it. */
async function page() {
  vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
    const { node_id, title, node_ids = [] } = args as { node_id?: string; title?: string; node_ids?: string[] };
    if (name === 'get-node') {
      const found = Object.keys(NODES).find((one) => one === title || one.toLowerCase() === node_id);
      if (!found) throw new ToolError('NOT_FOUND', 'no such node');
      return { data: row(found) as never, warnings: [] };
    }
    return { data: (name === 'query-nodes' ? { nodes: node_ids.map((id) => ({ id, version: 1 })), total: 0 } : name === 'list-schemas' ? [] : name === 'validate-node' ? { valid: true } : {}) as never, warnings: [] };
  });
  localStorage.setItem('remembrancer.note-rail', 'shut');
  history.replaceState(null, '', '/app/note/plan');
  render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><Said /><NotePage /></VaultProvider>);
  await screen.findByDisplayValue('Plan');
}
const editor = (): EditorView => EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
const cursorLine = (): string => { const { state } = editor(); return state.doc.lineAt(state.selection.main.head).text; };

beforeEach(() => { vi.stubGlobal('scrollTo', () => {}); Element.prototype.scrollIntoView = vi.fn(); Element.prototype.scrollTo ??= () => {}; });

it('opens a link at the heading it names, in the text being written', async () => {
  await page();
  const follow = (name: string): void => { const link = [...document.querySelectorAll<HTMLElement>('.cm-follow')].find((one) => one.textContent === name)!; act(() => { fireEvent.mouseDown(link, { button: 0 }); }); };
  // One of the same text stays in it.
  follow('Later');
  await waitFor(() => expect(cursorLine()).toBe('## Later'));
  expect(location.pathname).toBe('/app/note/plan');
  follow('the list');
  await screen.findByDisplayValue('Acme');
  await waitFor(() => expect(cursorLine()).toBe('## The **long** list'));
  // Reading goes on: the cursor isn't put in the text, which would bring up a phone's keyboard.
  expect(editor().hasFocus).toBe(false);
});

it('says when the heading is gone, and opens the node all the same', async () => {
  await page();
  const link = [...document.querySelectorAll<HTMLElement>('.cm-follow')].find((one) => one.textContent === 'Acme')!;
  act(() => { fireEvent.mouseDown(link, { button: 0 }); });
  await screen.findByDisplayValue('Acme');
  await waitFor(() => expect(said()).toContain('There is no heading “Gone” in this node.'));
});

it('forgets a heading of a node that never came up', async () => {
  await page();
  const link = [...document.querySelectorAll<HTMLElement>('.cm-follow')].find((one) => one.textContent === 'no one')!;
  act(() => { fireEvent.mouseDown(link, { button: 0 }); });
  await screen.findByText('There is no node named “Nobody” yet.');
  // Acme has a heading of that name, and wasn't asked for it.
  act(() => { go('/app/note/acme'); });
  await screen.findByDisplayValue('Acme');
  await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
  expect(cursorLine()).not.toBe('## Risks');
  expect(said()).toEqual([]);
});

it('goes to headings from the reading view', async () => {
  localStorage.setItem('remembrancer.note-mode', 'read');
  await page();
  const scrolled = (): string[] => vi.mocked(Element.prototype.scrollIntoView).mock.contexts.map((one) => (one as Element).textContent!);
  fireEvent.click(await screen.findByRole('button', { name: 'Later' }));
  await waitFor(() => expect(scrolled()).toEqual(['Later']));
  fireEvent.click(screen.getByRole('button', { name: 'the list' }));
  await waitFor(() => expect(scrolled()).toEqual(['Later', 'The long list']));
  expect(said()).toEqual([]);
});
