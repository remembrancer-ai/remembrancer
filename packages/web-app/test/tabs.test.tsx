import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { App } from '../src/app.js';
import { go } from '../src/lib/router.js';
import { add, arrive, close, lose, restore, type Open } from '../src/note/tabs.js';

// The whole page is drawn here: a second is not enough for it beside other suites.
configure({ asyncUtilTimeout: 4000 });

/** The tabs as text: `*` marks the active one, `!` a pinned one, and `-` one with no note yet. */
const shown = ({ tabs, active }: Open): string => tabs.map((tab) => `${tab.id ?? '-'}${tab.pinned ? '!' : ''}${tab.key === active ? '*' : ''}`).join(' ');
const open = (text: string): Open => {
  const words = text.split(' ').filter(Boolean);
  const tabs = words.map((word, i) => { const id = word.replace(/[!*]/g, ''); return { key: i + 1, id: id === '-' ? null : id, title: id, ...(word.includes('!') ? { pinned: true } : {}) }; });
  return { tabs, active: words.findIndex((word) => word.includes('*')) + 1 || null };
};

describe('tabs', () => {
  it('replaces the note in the active tab', () => {
    expect(shown(arrive(open(''), 'a', 'A'))).toBe('a*');
    expect(shown(arrive(open('a b* c'), 'd', 'D'))).toBe('a d* c');
  });

  it('goes to the tab of a note that is open', () => {
    expect(shown(arrive(open('a* b'), 'b', 'B'))).toBe('a b*');
    expect(arrive(open('a*'), 'a', 'Renamed').tabs[0]!.title).toBe('Renamed');
    // The empty tab made for it closes.
    expect(shown(arrive(add(open('a* b')), 'b', 'B'))).toBe('a b*');
  });

  it('keeps a pinned note, and opens the next one beside it', () => {
    expect(shown(arrive(open('a!* b'), 'c', 'C'))).toBe('a! c* b');
  });

  it('opens one empty tab at a time, after the active one', () => {
    expect(shown(add(open('a* b')))).toBe('a -* b');
    expect(shown(add(open('- b*')))).toBe('-* b');
    expect(shown(arrive(add(open('a* b')), 'c', 'C'))).toBe('a c* b');
  });

  it('moves to the tab beside the one that closes', () => {
    expect(shown(close(open('a b* c'), 2))).toBe('a c*');
    expect(shown(close(open('a b*'), 2))).toBe('a*');
    expect(shown(close(open('a b*'), 1))).toBe('b*');
    expect(shown(close(open('a*'), 1))).toBe('');
  });

  it('lets go of a note that was deleted', () => {
    expect(shown(lose(open('a!* b'), 'a'))).toBe('-* b');
    expect(shown(lose(open('a* b'), 'b'))).toBe('a*');
    expect(shown(lose(open('a*'), 'x'))).toBe('a*');
  });

  it('keeps only the pinned notes of the list from before, and starts empty on anything else', () => {
    expect(shown(restore(JSON.stringify([{ id: 'a', title: 'A' }, { id: 'b', title: 'B', pinned: true }])))).toBe('b!*');
    expect(shown(restore(JSON.stringify(open('a b!*'))))).toBe('a b!*');
    expect(shown(restore('{"tabs":[{"key":1,"id":"a","title":"A"},null,{"id":3}],"active":9}'))).toBe('a*');
    for (const text of [null, '', 'no', '{}', 'null', '3']) expect(shown(restore(text))).toBe('');
  });
});

describe('on the page', () => {
  const NOTES = ['Garden plan', 'Seed list', 'Water butt'].map((title, i) => ({ id: `n${i + 1}`, title, file_path: `${title}.md`, types: [], version: 1, body: 'See [[Water butt]].', fields: {}, relationships: { incoming: [], outgoing: [] }, file_mtime: 0 }));
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'mcp-session-id': 's' } });
  beforeEach(() => {
    Element.prototype.scrollTo ??= () => {};
    // As in current Chromium, where scrolling answers with a promise.
    Element.prototype.scrollIntoView = () => Promise.resolve() as unknown as void;
    localStorage.setItem('remembrancer.note-mode', 'read');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/session')) return json({ signedIn: true, curator: false, providers: [] });
      const message = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name?: string; arguments?: { node_id?: string; title?: string; node_ids?: string[]; links?: string[] } } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const { name, arguments: asked = {} } = message.params ?? {};
      const note = NOTES.find((one) => one.id === asked.node_id || one.title === asked.title);
      const named = NOTES.filter((one) => asked.links?.includes(one.title));
      const answer = name === 'query-nodes' && asked.links ? { ok: true, data: { nodes: named, link_targets: asked.links.map((link) => ({ link, node_id: named.find((one) => one.title === link)?.id ?? null })) } } : name === 'query-nodes' ? { ok: true, data: { nodes: asked.node_ids ? NOTES.filter((one) => asked.node_ids!.includes(one.id)) : NOTES, total: 3 } }
        : name === 'get-node' && note ? { ok: true, data: note } : { ok: false, error: { code: 'X', message: 'Not in this test' } };
      return json({ jsonrpc: '2.0', id: message.id, result: message.method === 'tools/call' ? { content: [{ type: 'text', text: JSON.stringify(answer) }] } : {} });
    });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const strip = (): string[] => within(screen.getByRole('group', { name: 'Open nodes' })).getAllByRole('link').map((tab) => tab.textContent! + (tab.getAttribute('aria-current') ? '*' : ''));
  const tabs = (...wanted: string[]): Promise<void> => waitFor(() => expect(strip()).toEqual(wanted));
  const inList = async (title: string): Promise<HTMLElement> => screen.findByText(title, { selector: '.wa-link' });

  it('has buttons on a phone for what Tab and Alt with an arrow do to a list item (#989)', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 760px)', addEventListener: () => {}, removeEventListener: () => {} }));
    localStorage.setItem('remembrancer.note-mode', 'edit');
    const listed = { ...NOTES[0]!, id: 'n4', title: 'Jobs', file_path: 'Jobs.md', body: '- sow\n- water\n  - seedlings' };
    NOTES.push(listed);
    go('/app/note/n4');
    render(<App />);
    const text = await screen.findByLabelText('Node text');
    const written = (): string => [...text.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n');
    await waitFor(() => expect(written()).toBe(listed.body));
    const view = EditorView.findFromDOM(text)!;
    view.dispatch({ selection: { anchor: 8 } });
    const press = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })); };
    press('Move in a level');
    expect(written()).toBe('- sow\n  - water\n    - seedlings');
    press('Move out a level');
    expect(written()).toBe(listed.body);
    press('Move up');
    expect(written()).toBe('- water\n  - seedlings\n- sow');
    press('Move down');
    expect(written()).toBe(listed.body);
    NOTES.pop();
  });

  it.each(['read', 'edit'])('opens the task a chip names in a new tab with the middle button, from a table too: %s (Codex, #1006)', async (mode) => {
    localStorage.setItem('remembrancer.note-mode', mode);
    const more = [{ ...NOTES[0]!, id: 'n4', title: 'Jobs', file_path: 'Jobs.md', body: '| Job |\n| --- |\n| [[Sow beans]] |\n\nAnd [[Sow beans]].' }, { ...NOTES[0]!, id: 'n5', title: 'Sow beans', file_path: 'Sow beans.md', types: ['task'], fields: { status: 'open' } }];
    NOTES.push(...more as typeof NOTES);
    go('/app/note/n4');
    render(<App />);
    for (const place of ['td', 'p, .cm-line']) {
      const chip = await waitFor(() => { const found = [...document.querySelectorAll('.vz-chip-title')].find((one) => one.closest(place)); expect(found).toBeTruthy(); return found!; });
      // As a browser sends them.
      for (const type of ['mousedown', 'mouseup', 'auxclick']) fireEvent(chip, new MouseEvent(type, { bubbles: true, cancelable: true, button: 1 }));
      await tabs('Jobs', 'Sow beans*');
      fireEvent.click(screen.getByRole('button', { name: 'Close Sow beans' }));
      await tabs('Jobs*');
    }
    NOTES.splice(3);
  });

  it('opens notes in one tab until another is asked for', async () => {
    go('/app/note');
    render(<App />);
    fireEvent.click(await inList('Garden plan'));
    await tabs('Garden plan*');
    // The link in the note's text: a plain click takes its place, the middle button opens a tab.
    fireEvent.click(await screen.findByText('Water butt', { selector: '.wl-ref' }));
    await tabs('Water butt*');
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    await tabs('Water butt', 'New tab*');
    fireEvent.click(await inList('Seed list'), { ctrlKey: true });
    await tabs('Water butt', 'Seed list*');
    fireEvent.click(screen.getByRole('button', { name: 'Close Water butt' }));
    await tabs('Seed list*');
    fireEvent(await screen.findByText('Water butt', { selector: '.wl-ref' }), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    await tabs('Seed list', 'Water butt*');

    // Back at a new tab, that is where the next note goes.
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Open nodes' })).getByRole('link', { name: 'Seed list' }));
    await tabs('Seed list*', 'Water butt', 'New tab');
    go('/app/note');
    await tabs('Seed list', 'Water butt', 'New tab*');
    fireEvent.click(await inList('Garden plan'));
    await tabs('Seed list', 'Water butt', 'Garden plan*');
    fireEvent.click(screen.getByRole('button', { name: 'Close Garden plan' }));
    await tabs('Seed list', 'Water butt*');

    // Pinned: it can't be closed, and the next note opens beside it.
    fireEvent.click(screen.getByRole('button', { name: 'Pin Water butt' }));
    expect(screen.queryByRole('button', { name: 'Close Water butt' })).toBeNull();
    go('/app/note/n1');
    await tabs('Seed list', 'Water butt', 'Garden plan*');

    // Another page keeps the tabs, and Notes comes back to the one that was open.
    fireEvent.click(screen.getByRole('link', { name: 'Home' }));
    await screen.findByRole('heading', { name: 'Home' });
    fireEvent.click(screen.getByRole('link', { name: 'Nodes' }));
    await tabs('Seed list', 'Water butt', 'Garden plan*');
    fireEvent.click(screen.getByRole('button', { name: 'Close Garden plan' }));
    await tabs('Seed list', 'Water butt*');
    expect(location.pathname).toBe('/app/note/n3');
    fireEvent(screen.getByRole('link', { name: 'Seed list' }), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    await tabs('Water butt*');
  });
});
