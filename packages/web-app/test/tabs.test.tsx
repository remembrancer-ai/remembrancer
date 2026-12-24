import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
      const message = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name?: string; arguments?: { node_id?: string; title?: string; node_ids?: string[] } } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const { name, arguments: asked = {} } = message.params ?? {};
      const note = NOTES.find((one) => one.id === asked.node_id || one.title === asked.title);
      const answer = name === 'query-nodes' ? { ok: true, data: { nodes: asked.node_ids ? NOTES.filter((one) => asked.node_ids!.includes(one.id)) : NOTES, total: 3 } }
        : name === 'get-node' && note ? { ok: true, data: note } : { ok: false, error: { code: 'X', message: 'Not in this test' } };
      return json({ jsonrpc: '2.0', id: message.id, result: message.method === 'tools/call' ? { content: [{ type: 'text', text: JSON.stringify(answer) }] } : {} });
    });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const strip = (): string[] => within(screen.getByRole('group', { name: 'Open nodes' })).getAllByRole('link').map((tab) => tab.textContent! + (tab.getAttribute('aria-current') ? '*' : ''));
  const tabs = (...wanted: string[]): Promise<void> => waitFor(() => expect(strip()).toEqual(wanted));
  const inList = async (title: string): Promise<HTMLElement> => screen.findByText(title, { selector: '.wa-link' });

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
