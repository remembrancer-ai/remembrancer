import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/app.js';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** The app's API with a sign-in, and an Engine whose every tool answers `answer(name)`. */
function api(answer: (tool: string) => unknown): { signedIn: boolean; expire: () => void } {
  const state = { signedIn: false, expired: false, expire: () => { state.expired = true; } };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/session')) return json(state.signedIn ? { signedIn: true, curator: false, providers: [] } : { signedIn: false });
    if (url.endsWith('/sign-in')) {
      if ((JSON.parse(String(init.body)) as { password: string }).password !== 'right') return json({ error: 'That password is not right.' }, 403);
      state.signedIn = true;
      return json({ signedIn: true });
    }
    if (state.expired) return json({ error: 'Signed out' }, 401, { 'x-remembrancer-signed-out': '1' });
    const message = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name?: string } };
    if (message.id === undefined) return new Response(null, { status: 202 });
    const result = message.method === 'tools/call' ? { content: [{ type: 'text', text: JSON.stringify(answer(message.params!.name!)) }] } : {};
    return json({ jsonrpc: '2.0', id: message.id, result }, 200, { 'mcp-session-id': 's' });
  });
  return state;
}

const EMPTY = { ok: false, error: { code: 'X', message: 'Not in this test' } };

it('asks for the password, says when it is wrong, then opens the vault', async () => {
  api((tool) => (tool === 'vault-stats' ? { ok: true, data: { node_count: 1284, type_counts: [{ type: 'task', count: 3 }], watcher: { state: 'active', last_event_at: null } } } : EMPTY));
  render(<App />);
  const password = await screen.findByLabelText('Password');
  fireEvent.change(password, { target: { value: 'wrong' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect((await screen.findByRole('alert')).textContent).toContain('That password is not right.');
  fireEvent.change(password, { target: { value: 'right' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
  expect(await screen.findByText('1,284')).toBeTruthy();
  // One tool failing leaves the rest of the page up, and says so.
  expect((await screen.findAllByText('Not in this test')).length).toBeGreaterThan(0);
});

it('goes back to the sign-in when the session ends', async () => {
  const state = api(() => EMPTY);
  state.signedIn = true;
  render(<App />);
  await screen.findByRole('heading', { name: 'Home' });
  state.expire();
  fireEvent.click((await screen.findAllByRole('button', { name: 'Try again' }))[0]!);
  await waitFor(() => expect(screen.getByLabelText('Password')).toBeTruthy());
});

it('closes the phone menu when a note is picked or a search is started from it', async () => {
  Element.prototype.scrollTo ??= () => {}; // jsdom has none, and opening a page scrolls to its top
  const note = { id: 'n1', title: 'Garden plan', file_path: 'Garden plan.md', types: [] };
  api((tool) => (tool === 'query-nodes' ? { ok: true, data: { nodes: [note], total: 1 } } : EMPTY)).signedIn = true;
  render(<App />);
  const menu = await screen.findByRole('button', { name: 'Menu' });
  const find = async (): Promise<void> => {
    fireEvent.click(menu);
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Find a node/ }));
    fireEvent.change(await screen.findByPlaceholderText('Part of its name'), { target: { value: 'Garden' } });
  };
  await find();
  fireEvent.click(await screen.findByText('Garden plan', { selector: '.wa-menu-item span' }));
  expect(menu.getAttribute('aria-expanded')).toBe('false');
  // The same note again: the address doesn't change, and the menu still has to get out of the way.
  await find();
  fireEvent.click(await screen.findByText('Garden plan', { selector: '.wa-menu-item span' }));
  expect(menu.getAttribute('aria-expanded')).toBe('false');
  await find();
  fireEvent.click(await screen.findByText(/Search everything/));
  expect(menu.getAttribute('aria-expanded')).toBe('false');
});
