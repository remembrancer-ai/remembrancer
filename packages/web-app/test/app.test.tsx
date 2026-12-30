import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

describe('the sidebar collapsed to its icons', () => {
  const REST = 250;
  const wait = (): Promise<void> => act(async () => { await new Promise((done) => { setTimeout(done, REST); }); });
  const side = (): HTMLElement => screen.getByRole('navigation', { name: 'Main' });
  const isOpen = (): boolean => side().classList.contains('is-open');
  const collapsed = async (): Promise<HTMLElement> => {
    Element.prototype.scrollTo ??= () => {};
    localStorage.setItem('remembrancer.sidebar', 'icons');
    api(() => EMPTY).signedIn = true;
    render(<App />);
    return screen.findByRole('navigation', { name: 'Main' });
  };
  // React makes both of `pointerover` and `pointerout`. jsdom has no pointer events, so what points is put on by hand.
  const mouse = (what: 'pointerEnter' | 'pointerLeave', pointerType = 'mouse'): void => {
    const event = createEvent[what === 'pointerEnter' ? 'pointerOver' : 'pointerOut'](side());
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    fireEvent(side(), event);
  };
  afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, '', '/app/'); });

  it('is a choice this browser keeps, made with the button or a command', async () => {
    api(() => EMPTY).signedIn = true;
    const { container } = render(<App />);
    const slim = (): boolean => container.querySelector('.wa-shell')!.classList.contains('is-slim');
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse the sidebar to icons' }));
    expect(slim()).toBe(true);
    expect(localStorage.getItem('remembrancer.sidebar')).toBe('icons');
    // Every page and both services keep their names there.
    expect(within(side()).getByRole('link', { name: 'Explore' })).toBeTruthy();
    expect(side().textContent).toContain('Engine');
    fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true });
    fireEvent.click(await screen.findByRole('option', { name: /Keep the sidebar open/, hidden: true }));
    expect(slim()).toBe(false);
    expect(localStorage.getItem('remembrancer.sidebar')).toBeNull();
  });

  it('opens for a mouse that rests on it, and closes when the mouse leaves or a page is picked', async () => {
    await collapsed();
    // A mouse on its way across doesn't open it.
    mouse('pointerEnter'); mouse('pointerLeave'); await wait();
    expect(isOpen()).toBe(false);
    mouse('pointerEnter'); await wait();
    expect(isOpen()).toBe(true);
    mouse('pointerLeave'); await wait();
    expect(isOpen()).toBe(false);
    mouse('pointerEnter'); await wait();
    fireEvent.click(within(side()).getByRole('link', { name: 'Usage' }));
    expect(isOpen()).toBe(false);
    mouse('pointerLeave');
    // An icon clicked straight away: the page opens, the sidebar doesn't.
    mouse('pointerEnter'); fireEvent.click(within(side()).getByRole('link', { name: 'Home' })); await wait();
    expect(isOpen()).toBe(false);
  });

  it('stays open while its own menu is, and closes with a click elsewhere', async () => {
    await collapsed();
    mouse('pointerEnter'); await wait();
    fireEvent.click(within(side()).getByRole('button', { name: 'Commands, appearance and sign-out' }));
    mouse('pointerLeave'); await wait();
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(isOpen()).toBe(false);
  });

  it('opens with Tab and closes with Escape or when the focus moves on', async () => {
    await collapsed();
    const button = within(side()).getByRole('button', { name: 'Open the sidebar' });
    // Given back by a closed dialog, the focus alone doesn't open it.
    button.focus();
    expect(isOpen()).toBe(false);
    fireEvent.keyUp(button, { key: 'Tab' });
    expect(isOpen()).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(isOpen()).toBe(false);
    fireEvent.keyUp(button, { key: 'Tab' });
    act(() => screen.getByRole('link', { name: 'Skip to the page' }).focus());
    expect(isOpen()).toBe(false);
  });

  it('opens for a finger with the button at its top, not with a tap on a page', async () => {
    await collapsed();
    mouse('pointerEnter', 'touch'); await wait();
    expect(isOpen()).toBe(false);
    fireEvent.click(within(side()).getByRole('button', { name: 'Open the sidebar' }));
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(isOpen()).toBe(false);
  });

  it('leaves a phone its menu', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 760px)', addEventListener: () => {}, removeEventListener: () => {} }));
    await collapsed();
    expect(document.querySelector('.is-slim')).toBeNull();
    expect(screen.queryByRole('button', { name: /the sidebar/ })).toBeNull();
  });
});
