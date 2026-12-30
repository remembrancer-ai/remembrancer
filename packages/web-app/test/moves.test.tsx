import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app.js';
import { forgetAnswers } from '../src/lib/data.js';
import { go } from '../src/lib/router.js';

configure({ asyncUtilTimeout: 4000 });

/** The arrows, Enter, Space and Escape in the app's own lists (#1015). Those of the views are tested in @vault/viz-ui. */
describe('by key', () => {
  const note = (id: string, title: string, folder = '') => ({ id, title, file_path: `${folder}${title}.md`, types: ['task'], version: 1, content_hash: 'h', body: 'Some text.', fields: { status: { value: 'open' }, due: { value: '2020-01-01' } }, relationships: { incoming: [], outgoing: [] }, file_mtime: 0 });
  const NOTES = [note('n1', 'Garden plan', 'Home/Garden/'), note('n2', 'Seed list', 'Home/Garden/'), note('n3', 'Water butt')];
  const MEMORIES = [1, 2, 3].map((id) => ({ id, content: `Fact ${id}`, category: 'fact', source: 'chat', status: 'active', subjects: [], created_at: '2026-01-01T00:00:00Z', valid_at: null, invalid_at: null, expired_at: null, always_show: false }));
  const CHANGES = ['one', 'two'].map((id) => ({ operation_id: id, timestamp: new Date().toISOString(), source_tool: 'update-node', description: `update-node: title on 'Change ${id}'`, node_count: 1, status: 'active' }));
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'mcp-session-id': 's' } });
  const answer = (name: string, asked: Record<string, unknown>): unknown => {
    if (name === 'get-node') return NOTES.find((one) => one.id === asked['node_id']);
    if (name === 'query-nodes') {
      const nodes = NOTES.filter((one) => (asked['path_dir'] === undefined || one.file_path === `${asked['path_dir'] ? `${String(asked['path_dir'])}/` : ''}${one.title}.md`) && (!asked['node_ids'] || (asked['node_ids'] as string[]).includes(one.id)));
      return { nodes, total: nodes.length, link_targets: [] };
    }
    if (name === 'list-memories') return { memories: MEMORIES, total: 3 };
    if (name === 'get-memory') return { ...MEMORIES.find((one) => one.id === asked['id']), lineage: [], history: [] };
    if (name === 'vault-stats') return { node_count: 3, folders: [{ path: 'Home/Garden', notes: 2 }, { path: '', notes: 1 }] };
    if (name === 'list-schemas') return [];
    if (name === 'list-undo-history') return { operations: CHANGES, truncated: false };
    return undefined;
  };
  beforeEach(() => {
    forgetAnswers();
    localStorage.clear();
    Element.prototype.scrollTo ??= () => {};
    Element.prototype.scrollIntoView = () => {};
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/session')) return json({ signedIn: true, curator: false, providers: [] });
      const message = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name: string; arguments?: Record<string, unknown> } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      if (message.method !== 'tools/call') return json({ jsonrpc: '2.0', id: message.id, result: {} });
      const data = answer(message.params!.name, message.params!.arguments ?? {});
      return json({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(data === undefined ? { ok: false, error: { code: 'X', message: 'Not in this test' } } : { ok: true, data, warnings: [] }) }] } });
    });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const at = (): HTMLElement => document.activeElement as HTMLElement;
  const press = (key: string, more: object = {}): boolean => { let kept = true; act(() => { kept = fireEvent.keyDown(at(), { key, ...more }); }); return kept; };
  const open = async (address: string, seen: string): Promise<void> => { act(() => go(address)); render(<App />); await screen.findAllByText(seen); act(() => at().blur()); };

  it('Down goes to what was found, from the search box and from nothing, and Back to the one that was opened', async () => {
    await open('/app/search?q=garden', 'Seed list');
    expect(press('ArrowDown')).toBe(false);
    expect(at().textContent).toBe('Garden plan');
    press('ArrowDown');
    expect(at().textContent).toBe('Seed list');
    act(() => screen.getByRole<HTMLElement>('searchbox').focus());
    press('ArrowDown');
    expect(at().textContent).toBe('Garden plan');
    press('End');
    // The last: the key is the page's own again.
    expect(press('ArrowDown')).toBe(true);
    press('ArrowUp');
    // Enter clicks a link without a pointer, and the text it opens gets the cursor.
    act(() => { fireEvent.click(at(), { detail: 0 }); });
    await waitFor(() => expect(location.pathname).toBe('/app/note/n2'));
    await waitFor(() => expect(at().className).toContain('cm-content'));
    act(() => go('/app/search?q=garden'));
    await screen.findByText('Water butt');
    act(() => at().blur());
    press('ArrowDown');
    expect(at().textContent).toBe('Seed list');
  });

  it('a memory is opened beside the list, and Escape closes it', async () => {
    await open('/app/memory', 'Fact 1');
    press('ArrowDown'); press('ArrowDown');
    act(() => { fireEvent.click(at()); });
    await screen.findByRole('complementary', { name: 'Memory' });
    expect(at().textContent).toBe('Fact 2');
    // From nothing, on from the one that is open.
    act(() => at().blur());
    press('ArrowDown');
    expect(at().textContent).toBe('Fact 2');
    press('Escape');
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Memory' })).toBeNull());
    expect(at().textContent).toBe('Fact 2');
  });

  it('Space ticks a row where it has a box, and is a button’s own on a button', async () => {
    await open('/app/activity', 'Renamed');
    const [box, next] = screen.getAllByRole<HTMLInputElement>('checkbox');
    act(() => box!.focus());
    press('ArrowDown');
    expect(at()).toBe(next);
    press('ArrowRight');
    expect(at().textContent).toBe('Undo');
    expect(press(' ')).toBe(true);
    expect(next!.checked).toBe(false);
  });

  it('leaves a text box and an open menu their keys', async () => {
    await open('/app/activity/files', 'Files');
    const typed = document.createElement('textarea');
    document.querySelector('.wa-main')!.append(typed);
    typed.focus();
    expect(press('ArrowDown')).toBe(true);
    expect(at()).toBe(typed);
  });

  it('goes through the folders, opening and closing them', async () => {
    await open('/app/note/n3', 'Water butt');
    const home = await screen.findByRole('button', { name: /^Home/ });
    act(() => home.focus());
    press('ArrowRight');
    expect(home.getAttribute('aria-expanded')).toBe('true');
    press('ArrowRight');
    expect(at().textContent).toContain('Garden');
    press('ArrowRight');
    await screen.findByRole('link', { name: 'Seed list' });
    press('ArrowDown'); press('ArrowDown');
    expect(at().textContent).toBe('Seed list');
    press('ArrowLeft');
    expect(at().textContent).toContain('Garden');
    press('ArrowLeft');
    expect(at().getAttribute('aria-expanded')).toBe('false');
    press('ArrowLeft');
    expect(at()).toBe(home);
    // Back, with Alt, is not an arrow in the list.
    press('ArrowLeft', { altKey: true });
    expect(home.getAttribute('aria-expanded')).toBe('true');
  });
});
