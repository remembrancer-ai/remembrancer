import { createRef, type RefObject } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EditorView } from '@codemirror/view';
import { DEFAULT_VIEW_VOCABULARY, noteTypesByName } from '@vault/viz-ui';
import { chips } from '../src/lib/chips.js';
import { engine } from '../src/lib/server.js';
import { MarkdownEditor } from '../src/note/editor.js';

const NODES: Record<string, { id: string; title: string; types: string[]; fields: Record<string, unknown> }> = {
  'Order paint': { id: 't1', title: 'Order paint', types: ['task'], fields: { status: 'open' } },
  'Project Alpha': { id: 'p1', title: 'Project Alpha', types: ['project'], fields: { status: 'active' } },
  'Dana Whitfield': { id: 'd1', title: 'Dana Whitfield', types: ['person'], fields: {} },
};
let reads: string[][];
let stop: () => void;

beforeEach(() => {
  NODES['Order paint']!.fields = { status: 'open' };
  reads = [];
  vi.spyOn(engine, 'run').mockImplementation(async (tool: string, args: object = {}) => {
    const { links = [], node_ids: ids = [], set_fields: set } = args as { links?: string[]; node_ids?: string[]; set_fields?: object };
    if (links.length > 0) reads.push(links);
    if (tool === 'update-node') Object.assign(NODES['Order paint']!.fields, set);
    const nodes = structuredClone(Object.values(NODES).filter((node) => links.includes(node.title) || ids.includes(node.id)));
    return { data: { nodes, link_targets: links.map((link) => ({ link, node_id: NODES[link]?.id ?? null })) } as never, warnings: [] };
  });
  chips.use({ vocabulary: DEFAULT_VIEW_VOCABULARY, timeZone: 'UTC', wikiType: null, typeKey: 'types' });
  chips.useTypes(noteTypesByName([{ name: 'project', label: 'Project', icon: '▣' }]));
  stop = chips.follow();
});
afterEach(() => { cleanup(); stop(); chips.forget(); vi.restoreAllMocks(); });

function open(text: string, plain = false) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>;
  const on = { onType: vi.fn(), onOpenLink: vi.fn() };
  const editor = (shown: string, asIs = plain) => <MarkdownEditor id="n1" path="Notes/One.md" text={shown} plain={asIs} handle={handle} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} {...on} />;
  const { rerender } = render(editor(text));
  return { view: () => handle.current!, ...on, show: (shown: string, asIs = plain) => rerender(editor(shown, asIs)) };
}
const drawn = (): string[] => [...document.querySelectorAll('.cm-chip')].map((chip) => chip.querySelector('.vz-chip-title, .wa-link')!.textContent!);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

it('draws links to tasks and typed nodes as chips, and leaves the rest and the text as they are', async () => {
  const text = 'See [[Order paint|the paint]] for [[Project Alpha#Plan]] with [[Dana Whitfield]], [[Nobody]], ![[Order paint]], \\[[Order paint]] and `[[Order paint]]`.\n\n```\n[[Project Alpha]]\n```';
  const { view, onType } = open(text);
  await settle();
  expect(drawn()).toEqual(['the paint', 'Project Alpha']);
  expect(document.querySelector<HTMLElement>('.cm-chip .vz-note-chip')!.dataset).toMatchObject({ icon: '▣', detail: 'active' });
  // One that is no chip shows its name; an embed, an escaped one and code show as they are.
  const shown = view().contentDOM.cloneNode(true) as Element;
  for (const gone of shown.querySelectorAll('.cm-gone')) gone.remove();
  expect(shown.textContent).toContain('with Dana Whitfield, Nobody, ![[Order paint]], [[Order paint]] and [[Order paint]].');
  expect(view().state.doc.toString()).toBe(text);
  expect(onType).not.toHaveBeenCalled();
});

it('shows a link as it is written while the cursor is in it, and only then', async () => {
  const { view } = open('[[Order paint]] and [[Project Alpha]] end');
  await settle();
  // Nobody is writing yet, though the cursor is at the start.
  expect(drawn()).toEqual(['Order paint', 'Project Alpha']);
  act(() => { view().focus(); });
  await settle();
  expect(drawn()).toEqual(['Project Alpha']);
  act(() => view().dispatch({ selection: { anchor: 25 } }));
  expect(drawn()).toEqual(['Order paint']);
  act(() => view().dispatch({ selection: { anchor: 41 } }));
  expect(drawn()).toEqual(['Order paint', 'Project Alpha']);
  // A selection over a link moves nothing; one that ends in it is about its text.
  act(() => view().dispatch({ selection: { anchor: 0, head: 41 } }));
  expect(drawn()).toEqual(['Order paint', 'Project Alpha']);
  act(() => view().dispatch({ selection: { anchor: 0, head: 25 } }));
  expect(drawn()).toEqual(['Order paint']);
});

it('makes a chip of a link once it is typed and left', async () => {
  const { view, onType } = open('Then ');
  act(() => { view().focus(); });
  act(() => view().dispatch({ changes: { from: 5, insert: '[[Order paint]]' }, selection: { anchor: 20 }, userEvent: 'input.type' }));
  await settle();
  expect(drawn()).toEqual([]);
  act(() => view().dispatch({ changes: { from: 20, insert: ' ' }, selection: { anchor: 21 }, userEvent: 'input.type' }));
  expect(drawn()).toEqual(['Order paint']);
  expect(onType).toHaveBeenLastCalledWith('Then [[Order paint]] ');
});

it('ticks a task without touching the text or the cursor', async () => {
  const { view, onType, onOpenLink } = open('[[Order paint]] and more');
  await settle();
  act(() => { view().focus(); view().dispatch({ selection: { anchor: 20 } }); });
  const box = screen.getByRole('checkbox', { name: 'Mark Order paint done' });
  expect(fireEvent.mouseDown(box)).toBe(false);
  fireEvent.click(box);
  await waitFor(() => expect(NODES['Order paint']!.fields.status).toBe('done'));
  expect(screen.getByRole('checkbox', { name: 'Mark Order paint not done' })).toBe(box);
  expect(view().state.selection.main.head).toBe(20);
  expect(onType).not.toHaveBeenCalled();
  expect(onOpenLink).not.toHaveBeenCalled();
});

it('opens the node on a click, and in a new tab with the middle button', async () => {
  const { onOpenLink } = open('[[Order paint]]');
  await settle();
  const title = screen.getByRole('button', { name: 'Order paint' });
  fireEvent.click(title);
  expect(onOpenLink).toHaveBeenLastCalledWith('Order paint', undefined);
  expect(fireEvent.mouseUp(title, { button: 1 })).toBe(false);
  expect(onOpenLink).toHaveBeenLastCalledWith('Order paint', true);
});

it('follows a text changed elsewhere, and shows plain Markdown as it is', async () => {
  const warned = vi.spyOn(console, 'error');
  const { show } = open('Nothing yet');
  await settle();
  show('[[Project Alpha]] now');
  await settle();
  expect(drawn()).toEqual(['Project Alpha']);
  show('[[Project Alpha]] now, and [[Order paint]] and [[Project Alpha]]');
  await settle();
  expect(drawn()).toEqual(['Project Alpha', 'Order paint', 'Project Alpha']);
  show('[[Project Alpha]] now', true);
  await settle();
  expect(drawn()).toEqual([]);
  // React says so when it is made to draw in the middle of its own work.
  expect(warned.mock.calls.flat().filter((said) => /flushSync|unmount/.test(String(said)))).toEqual([]);
});

it('turns into a chip, and back, as its node changes', async () => {
  open('[[Order paint]]');
  await settle();
  NODES['Order paint']!.types = ['idea'];
  act(() => chips.stale());
  await settle();
  expect(drawn()).toEqual([]);
  NODES['Order paint']!.types = ['task'];
  act(() => chips.stale());
  await settle();
  expect(drawn()).toEqual(['Order paint']);
});

it('does not read the links again each time the text saves itself', async () => {
  open('[[Order paint]]');
  await settle();
  const before = reads.length;
  for (const listener of engine.answered) listener('update-node', { node_id: 'n1', set_body: 'x', expected_version: 2, expected_content_hash: 'h', edit_session_id: 's', dry_run: false });
  await settle();
  expect(reads).toHaveLength(before);
  for (const listener of engine.answered) listener('update-node', { node_id: 'n1', set_fields: { status: 'done' } });
  await settle();
  expect(reads).toHaveLength(before + 1);
});
