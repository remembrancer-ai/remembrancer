import { createRef, type RefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView, keymap } from '@codemirror/view';
import { todayKey } from '@vault/viz-ui';
import { App } from '../src/app.js';
import { matching, type Command } from '../src/lib/commands.js';
import { go } from '../src/lib/router.js';
import { isPressed, keyText, SHORTCUTS, shownKeys, type Shortcut, type ShortcutId } from '../src/lib/shortcuts.js';
import { MarkdownEditor } from '../src/note/editor.js';
import { lost } from '../src/note/tabs.js';

configure({ asyncUtilTimeout: 4000 });
// jsdom lays nothing out and leaves this one out; the editor asks for it as it measures a short line of text.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const all = Object.entries(SHORTCUTS) as Array<[ShortcutId, Shortcut]>;
const keysOf = ({ keys, mac, app }: Shortcut, onMac: boolean): string[] => [...(onMac ? mac ?? keys : keys), ...(app ? [app] : [])];
/** One way to write a key, whichever way round its modifiers are. */
const same = (key: string, onMac: boolean): string => {
  const parts = key.replace(/^Shift-(?=[A-Z]$)/, '').split(/-(?=.)/), name = parts.pop()!;
  const held = parts.map((part) => (part === 'Mod' ? (onMac ? 'Cmd' : 'Ctrl') : part));
  if (/^[A-Z]$/.test(name) && !held.includes('Shift')) held.push('Shift');
  return [...held.sort(), name.length === 1 ? name.toLowerCase() : name].join('-');
};

describe('the keys', () => {
  const press = (text: string, more: Partial<KeyboardEvent> = {}): KeyboardEvent => {
    const parts = text.split('-'), key = parts.pop()!;
    return { key, code: '', ctrlKey: parts.includes('Ctrl'), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'), metaKey: parts.includes('Cmd'), ...more } as KeyboardEvent;
  };
  const does = (event: KeyboardEvent, mac = false): string[] => all.filter(([, shortcut]) => isPressed(event, shortcut, mac)).map(([id]) => id);

  it('are read with exactly their modifiers', () => {
    expect(does(press('Ctrl-p'))).toEqual(['commands']);
    expect(does(press('Cmd-p'))).toEqual([]);
    expect(does(press('Cmd-p'), true)).toEqual(['commands']);
    expect(does(press('Ctrl-Alt-p'))).toEqual([]);
    expect(does(press('Ctrl-Shift-D'))).toEqual(['daily']);
    expect(does(press('Alt-n'))).toEqual(['newNode']);
    expect(does(press('Alt-Shift-N'))).toEqual(['newTask']);
    // With Caps Lock, too.
    expect(does(press('Alt-N'))).toEqual(['newNode']);
    expect(does(press('Shift-?'))).toEqual(['shortcuts']);
    expect(does(press('?'))).toEqual(['shortcuts']);
    // In a window of its own, the app is given these as well.
    expect(does(press('Ctrl-n'))).toEqual(['newNode']);
    expect(does(press('Ctrl-Tab'))).toEqual(['nextTab']);
    expect(does(press('Ctrl-Shift-Tab'))).toEqual(['previousTab']);
    // The editor's own are left to it.
    expect(does(press('Ctrl-b'))).toEqual([]);
  });

  it('are found by their place where the key gives no Latin letter, and only there', () => {
    expect(does(press('Alt-т', { code: 'KeyN' }))).toEqual(['newNode']);
    expect(does(press('Ctrl-Shift-{', { code: 'BracketLeft' }), true)).toEqual(['previousTab']);
    expect(does(press('Ctrl-Alt-˜', { code: 'KeyN' }), true)).toEqual(['newTask']);
    // Dvorak has "b" where a US keyboard has "n"; on AZERTY, ";" is where a comma is.
    expect(does(press('Alt-b', { code: 'KeyN' }))).toEqual(['boards']);
    expect(does(press('Ctrl-;', { code: 'Comma' }))).toEqual([]);
  });

  it('are written as the computer writes them, with the one Obsidian has where the app has its own window', () => {
    expect(keyText('Mod-Shift-d', false)).toBe('Ctrl+Shift+D');
    expect(keyText('Mod-Shift-d', true)).toBe('⇧⌘D');
    expect(keyText('Mod-Alt-ArrowLeft', true)).toBe('⌥⌘←');
    expect(keyText('?', false)).toBe('?');
    expect(shownKeys(SHORTCUTS.newNode, { mac: false, own: false })).toEqual(['Alt-n']);
    expect(shownKeys(SHORTCUTS.newNode, { mac: false, own: true })).toEqual(['Mod-n', 'Alt-n']);
    expect(shownKeys(SHORTCUTS.newNode, { mac: true, own: false })).toEqual(['Ctrl-Shift-n']);
  });

  it.each([false, true])('each do one thing, and take from the editor only what is meant (on a Mac: %s)', (onMac) => {
    const handle = createRef<EditorView>() as RefObject<EditorView | null>;
    render(<MarkdownEditor id="n1" path="One.md" text="" plain={false} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />);
    const editor = new Set(handle.current!.state.facet(keymap).flat().flatMap((binding) => {
      const key = (onMac ? binding.mac : binding.linux) ?? binding.key;
      return key ? [same(key, onMac), ...(binding.shift ? [same(`Shift-${key}`, onMac)] : [])] : [];
    }));
    const app = all.filter(([, shortcut]) => !shortcut.editor && !shortcut.list).flatMap(([, shortcut]) => keysOf(shortcut, onMac)).map((key) => same(key, onMac));
    expect(app.filter((key, i) => app.indexOf(key) !== i)).toEqual([]);
    // Save and search do the same there. Tab moves an item in and out, and back and forward are as in Obsidian and the browser.
    const taken = onMac ? ['Cmd-[', 'Cmd-]', 'Cmd-f', 'Cmd-s', 'Ctrl-Shift-b', 'Ctrl-Shift-h', 'Ctrl-Shift-n'] : ['Alt-ArrowLeft', 'Alt-ArrowRight', 'Ctrl-[', 'Ctrl-]', 'Ctrl-f', 'Ctrl-s'];
    expect(app.filter((key) => editor.has(key)).filter((key) => !taken.includes(key))).toEqual([]);
    // What the list says the editor does, it has a key for. Pasting without formatting is the browser's own.
    expect(all.filter(([, shortcut]) => shortcut.editor).flatMap(([, shortcut]) => keysOf(shortcut, onMac)).filter((key) => !editor.has(same(key, onMac)))).toEqual(['Mod-Shift-v']);
  });
});

it('finds commands by any words of their names, the best match first', () => {
  const named = (...labels: string[]): Command[] => labels.map((label) => ({ label, where: label === 'Reload' ? 'This node' : 'Anywhere', run: () => {} }));
  const commands = named('Open the last closed tab again', 'New tab', 'New task', 'Move to a folder…', 'Reload');
  const labels = (text: string): string[] => matching(commands, text).map((command) => command.label);
  expect(labels('')).toEqual(commands.map((command) => command.label));
  expect(labels('new ta')).toEqual(['New tab', 'New task']);
  expect(labels('tab')).toEqual(['Open the last closed tab again', 'New tab']);
  expect(labels('folder move')).toEqual(['Move to a folder…']);
  expect(labels('node')).toEqual(['Reload']);
  expect(labels('zzz')).toEqual([]);
});

describe('in the app', () => {
  const note = (id: string, title: string, more: object = {}) => ({ id, title, file_path: `${title}.md`, types: [] as string[], version: 1, content_hash: 'h', body: 'Some text.', fields: {}, relationships: { incoming: [], outgoing: [] }, file_mtime: 0, ...more });
  let notes: Array<ReturnType<typeof note>> = [];
  let calls: Array<{ name: string; asked: Record<string, unknown> }> = [];
  let refuse: string | null = null;
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'mcp-session-id': 's' } });
  const answer = (name: string, asked: Record<string, unknown>): unknown => {
    if (name === 'create-node' && refuse) return undefined;
    if (name === 'create-node') {
      const made = note(`made${notes.length}`, String(asked['title']), { types: asked['types'] });
      notes.push(made);
      return { node_id: made.id, operation_id: `op-${made.id}` };
    }
    if (name === 'get-node') return notes.find((one) => one.id === asked['node_id'] || one.title === asked['title']);
    if (name === 'query-nodes') return { nodes: notes.filter((one) => (asked['node_ids'] ? (asked['node_ids'] as string[]).includes(one.id) : asked['title_eq'] === undefined || asked['title_eq'] === one.title)), total: notes.length, link_targets: [] };
    if (name === 'list-schemas') return [];
    if (name === 'list-undo-history') return { operations: [] };
    return undefined;
  };
  beforeEach(() => {
    notes = [note('n1', 'Garden plan'), note('n2', 'Seed list'), note('n3', 'Water butt')];
    calls = [];
    refuse = null;
    localStorage.clear();
    Element.prototype.scrollTo ??= () => {};
    Element.prototype.scrollIntoView = () => {};
    // jsdom has no modal dialogs; a browser marks one open.
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/session')) return json({ signedIn: true, curator: false, providers: [] });
      const message = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name: string; arguments?: Record<string, unknown> } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      if (message.method !== 'tools/call') return json({ jsonrpc: '2.0', id: message.id, result: {} });
      const { name, arguments: asked = {} } = message.params!;
      calls.push({ name, asked });
      const data = answer(name, asked);
      return json({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(data === undefined ? { ok: false, error: { code: (name === 'create-node' && refuse) || 'X', message: 'Not in this test' } } : { ok: true, data, warnings: [] }) }] } });
    });
  });

  // The tabs outlive the page here, as nowhere else.
  afterEach(() => { cleanup(); for (const { id } of notes) lost(id); });

  /** Presses a key where the cursor is. False when the app kept it from the browser. */
  const press = (text: string, target: Element = document.activeElement ?? document.body): boolean => {
    const parts = text.split('-'), key = parts.pop()!;
    return fireEvent.keyDown(target, { key, ctrlKey: parts.includes('Ctrl'), altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift') });
  };
  const heading = (name: string): Promise<HTMLElement> => screen.findByRole('heading', { name, level: 1 });
  const dialog = (name: string): Promise<HTMLElement> => screen.findByRole('dialog', { name });
  const strip = (): string[] => within(screen.getByRole('group', { name: 'Open nodes' })).getAllByRole('link').map((tab) => tab.textContent! + (tab.getAttribute('aria-current') ? '*' : ''));
  const tabs = (...wanted: string[]): Promise<void> => waitFor(() => expect(strip()).toEqual(wanted));
  const type = (text: string): void => { fireEvent.change(document.activeElement!, { target: { value: text } }); };
  const enter = (): void => { fireEvent.submit(document.activeElement!.closest('form')!); };
  const made = () => calls.filter(({ name }) => name === 'create-node').map(({ asked }) => asked);

  it('lists every command, finds one by its name and runs it', async () => {
    go('/app/');
    render(<App />);
    await heading('Home');
    expect(press('Ctrl-p')).toBe(false);
    const list = await dialog('All commands');
    expect(within(list).getByRole('option', { name: /Go to Boards.*Alt\+B/ })).toBeTruthy();
    // Not what needs a node, here.
    expect(within(list).queryByRole('option', { name: /Rename this node/ })).toBeNull();
    type('expl');
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual(['Go to ExplorePages']);
    enter();
    await heading('Explore');
    expect(screen.queryByRole('dialog')).toBeNull();
    // The page's own buttons are commands too.
    press('Ctrl-p');
    type('save board');
    expect(within(await dialog('All commands')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Save to board…Explore']);
  });

  // On a phone, or in a window as narrow as one with a keyboard, these rise as sheets that are no `<dialog>`.
  it.each([['Memory', '/app/memory'], ['Explore', '/app/explore']])('leaves what is under a sheet alone too: %s', async (page, path) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 760px)', addEventListener: () => {}, removeEventListener: () => {} }));
    go(path);
    render(<App />);
    await heading(page);
    fireEvent.click(await screen.findByRole('button', { name: /^Filter/ }));
    const sheet = await waitFor(() => { const found = document.querySelector('[aria-modal="true"]'); expect(found).toBeTruthy(); return found!; });
    expect(press('Alt-h', sheet)).toBe(false);
    expect(press('Ctrl-p', sheet)).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'All commands' })).toBeNull();
    expect(screen.getByRole('heading', { name: page, level: 1 })).toBeTruthy();
    expect(document.body.contains(sheet)).toBe(true);
    fireEvent.click(within(sheet as HTMLElement).getByRole('button', { name: 'Close' }));
    press('Alt-h');
    await heading('Home');
  });

  it('goes to a page by its key, from a text box too, but leaves plain typing alone', async () => {
    go('/app/search');
    render(<App />);
    await heading('Search');
    const box = await screen.findByRole('searchbox');
    box.focus();
    expect(press('?', box)).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    press('Alt-h', box);
    await heading('Home');
    expect(press('?', document.body)).toBe(false);
    const list = await dialog('Keyboard shortcuts');
    expect(list.textContent).toContain('Open today’s daily noteCtrl+Shift+D');
    // What is under a dialog waits, and the browser doesn't do its own thing with the key either, but for its search.
    expect(press('Alt-b')).toBe(false);
    expect(press('Ctrl-p')).toBe(false);
    expect(press('Ctrl-f')).toBe(true);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Close' }));
    press('Ctrl-Shift-f');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox')));
  });

  it('moves through the tabs, closes them and opens the last one again', async () => {
    localStorage.setItem('remembrancer.note-mode', 'read');
    go('/app/note/n1');
    render(<App />);
    await tabs('Garden plan*');
    for (const [title, id] of [['Seed list', 'n2'], ['Water butt', 'n3']] as const) {
      press('Alt-t');
      await waitFor(() => expect(strip().at(-1)).toBe('New tab*'));
      go(`/app/note/${id}`);
      await waitFor(() => expect(strip().at(-1)).toBe(`${title}*`));
    }
    press('Alt-]');
    await tabs('Garden plan*', 'Seed list', 'Water butt');
    press('Alt-[');
    await tabs('Garden plan', 'Seed list', 'Water butt*');
    press('Alt-w');
    await tabs('Garden plan', 'Seed list*');
    press('Alt-w');
    await tabs('Garden plan*');
    press('Alt-Shift-t');
    await tabs('Garden plan', 'Seed list*');
    press('Alt-Shift-t');
    await tabs('Garden plan', 'Seed list', 'Water butt*');
    // None left that isn't open.
    press('Alt-Shift-t');
    await tabs('Garden plan', 'Seed list', 'Water butt*');
    // A pinned tab stays, and the window with it.
    fireEvent.click(screen.getByRole('button', { name: 'Pin Water butt' }));
    expect(press('Ctrl-w')).toBe(false);
    expect(await screen.findByText('This tab is pinned. Unpin it to close it.')).toBeTruthy();
    // From another page, back to the tab that was open.
    press('Alt-h');
    await heading('Home');
    press('Alt-]');
    await tabs('Garden plan', 'Seed list', 'Water butt*');
  });

  it('switches a node between editing and reading, with the cursor back in the text', async () => {
    go('/app/note/n1');
    render(<App />);
    const text = await screen.findByLabelText('Node text');
    EditorView.findFromDOM(text)!.focus();
    EditorView.findFromDOM(text)!.dispatch({ selection: { anchor: 4 } });
    press('Ctrl-e', text);
    await waitFor(() => expect(screen.queryByLabelText('Node text')).toBeNull());
    // Reading has no search of its own: the browser's is used.
    expect(press('Ctrl-f', document.body)).toBe(true);
    press('Ctrl-e', document.body);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Node text')));
    expect(EditorView.findFromDOM(screen.getByLabelText('Node text'))!.state.selection.main.head).toBe(4);
    // From the Markdown view and back to it.
    fireEvent.click(screen.getByRole('tab', { name: 'Markdown' }));
    press('Ctrl-e');
    press('Ctrl-e');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Markdown' }).getAttribute('aria-selected')).toBe('true'));
    press('Ctrl-f');
    expect(document.querySelector('.cm-search')).toBeTruthy();
    press('F2');
    expect((document.activeElement as HTMLInputElement).value).toBe('Garden plan');
    // The panels beside it.
    expect(screen.getByRole('button', { name: 'Hide folders' })).toBeTruthy();
    press('Ctrl-[');
    press('Ctrl-]');
    expect(screen.getByRole('button', { name: 'Show folders' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show outline, links and history' })).toBeTruthy();
  });

  it('gives the text its cursor back when the command list is closed, and to what a command works on', async () => {
    go('/app/note/n1');
    render(<App />);
    const text = await screen.findByLabelText('Node text');
    const view = EditorView.findFromDOM(text)!;
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    press('Ctrl-p', text);
    fireEvent.click(within(await dialog('All commands')).getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(text);
    press('Ctrl-p', text);
    type('bold');
    enter();
    expect(view.state.doc.toString()).toBe('**Some** text.');
    expect(document.activeElement).toBe(text);
    press('Ctrl-p', text);
    type('rename');
    enter();
    expect((document.activeElement as HTMLInputElement).value).toBe('Garden plan');
  });

  it('puts the cursor in the text of a node opened or made by key, and no other', async () => {
    go('/app/');
    render(<App />);
    await heading('Home');
    press('Ctrl-o');
    fireEvent.click(await within(await dialog('Find a node')).findByText('Seed list'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Node text')));
    press('Alt-n');
    await dialog('New node');
    type('Compost');
    enter();
    await tabs('Compost*');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Node text')));
    (document.activeElement as HTMLElement).blur();
    go('/app/note/n1');
    await tabs('Garden plan*');
    await screen.findByLabelText('Node text');
    expect(document.activeElement).not.toBe(screen.getByLabelText('Node text'));
  });

  it('says what to do when the vault lacks the type its map names', async () => {
    refuse = 'UNKNOWN_TYPE';
    go('/app/');
    render(<App />);
    await heading('Home');
    press('Ctrl-Shift-D');
    expect(await screen.findByText(/Your vault has no “daily-note” type, which its vault map names for daily notes\./)).toBeTruthy();
    press('Alt-Shift-n');
    await dialog('New task');
    type('Sow beans');
    enter();
    expect(await screen.findByText(/Your vault has no “task” type, which its vault map names for tasks\./)).toBeTruthy();
  });

  it('makes a task without leaving the page, then shows its fields', async () => {
    go('/app/boards');
    render(<App />);
    await heading('Boards');
    press('Alt-Shift-n');
    const box = await dialog('New task');
    expect(within(box).queryByText('Type')).toBeNull();
    type('Sow beans');
    enter();
    await dialog('Sow beans');
    expect(made()).toEqual([{ title: 'Sow beans', types: ['task'], dry_run: false }]);
    expect(screen.getByRole('heading', { name: 'Boards', level: 1 })).toBeTruthy();
  });

  it('opens today’s daily note, and makes it only when there is none', async () => {
    const day = todayKey(null);
    go('/app/');
    render(<App />);
    await heading('Home');
    press('Ctrl-Shift-D');
    await tabs(`${day}*`);
    expect(made()).toEqual([{ title: day, types: ['daily-note'], dry_run: false }]);
    press('Alt-h');
    await heading('Home');
    press('Ctrl-Shift-D');
    await tabs(`${day}*`);
    expect(made()).toHaveLength(1);
  });
});
