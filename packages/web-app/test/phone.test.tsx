import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { engine } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import Explore from '../src/pages/explore.js';
import Home from '../src/pages/home.js';
import MemoryPage from '../src/pages/memory.js';
import SettingsPage from '../src/pages/settings.js';
import { Frame, Head } from '../src/ui/head.js';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T15:00:00'), toFake: ['Date'] });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 760px)', addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); history.replaceState(null, '', '/app/'); });

const SETTINGS = { domains: { vault: { effective: { taskType: 'task', dueField: 'due', taskStatusField: 'status', taskActiveStatuses: ['todo', 'doing'], taskBlockedStatuses: ['blocked'] }, stored: {}, version: 1, issues: [] } } };
const task = (title: string, due: string) => ({ id: title, title, file_path: `${title}.md`, types: ['task'], fields: { due, status: 'todo' } });
const memory = (id: number, over: object = {}) => ({ id, source: 'chat', content: `Memory ${id}`, category: 'fact', metadata: null, created_at: '2026-12-01T10:00:00.000Z', updated_at: '', expired_at: null, valid_at: '2026-12-01T00:00:00.000Z', invalid_at: null, superseded_by: null, subjects: [], ...over });
const answers = (tools: Record<string, unknown>): void => {
  vi.spyOn(engine, 'run').mockImplementation(async (name) => { if (!(name in tools)) throw new Error(`no ${name}`); return { data: tools[name] as never, warnings: [] }; });
};
const page = (view: React.ReactNode, frame = { menuOpen: false, toggleMenu: vi.fn(), find: vi.fn() }) => {
  render(<Frame.Provider value={frame}><VaultProvider session={{ signedIn: true, curator: false, providers: [] }}>{view}</VaultProvider></Frame.Provider>);
  return frame;
};

it('keeps the menu, the name and one icon in the bar, and the rest in its More menu', () => {
  const add = vi.fn(), fill = vi.fn();
  const frame = page(<Head title="Tasks" note="All of them" actions={[{ label: 'New task', icon: 'plus', run: add, keep: true }, { label: 'Fill fields…', run: fill }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
  expect(frame.toggleMenu).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'New task' }));
  expect(add).toHaveBeenCalledOnce();
  expect(screen.queryByText('Fill fields…')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Fill fields…' }));
  expect(fill).toHaveBeenCalledOnce();
});

it('shows Home as lists whose lines are links, a few of each group at first', async () => {
  answers({
    'get-settings': SETTINGS, 'query-nodes': { nodes: ['1', '2', '3', '4', '5'].map((n) => task(`Late ${n}`, '2026-12-01')), total: 5 },
    'list-memories': { memories: [memory(1, { open_question: { since: '', says: '', ask: 'Is the boat still blue?' } })], total: 1 }, 'cleanup-report': { rows: [] },
  });
  const frame = page(<Home />);
  const overdue = within((await screen.findByRole('heading', { name: 'Overdue' })).parentElement!);
  expect(overdue.getAllByRole('link')).toHaveLength(3);
  expect(overdue.getAllByRole('link')[0]!.textContent).toContain('Late 1');
  fireEvent.click(overdue.getByRole('button', { name: '2 more' }));
  expect(overdue.getAllByRole('link')).toHaveLength(5);
  expect((await screen.findByText('1 memory has a question for you')).closest('a')!.getAttribute('href')).toBe('/app/memory?ask=1&id=1');
  fireEvent.click(screen.getByRole('button', { name: 'Find a node' }));
  expect(frame.find).toHaveBeenCalledOnce();
});

it('lists memories without a table, and filters them in a sheet that says how many are left', async () => {
  history.replaceState(null, '', '/app/memory');
  answers({ 'get-settings': SETTINGS, 'list-memories': { memories: [memory(1, { always_show: true, subjects: [{ name: 'Dana', node_id: 'n1', title: 'Dana Whitfield', status: 'linked', set_by: 'tool' }] }), memory(2)], total: 2 }, 'query-nodes': { nodes: [] } });
  page(<MemoryPage />);
  expect((await screen.findByRole('button', { name: /^Memory 1/ })).textContent).toContain('Dana Whitfield · Dec 1 · always shown');
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
  const sheet = within(screen.getByRole('dialog', { name: 'Filter memories' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Show 2 memories' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Tidy up' }));
  expect((await screen.findByRole('link', { name: 'Back to Memory' })).getAttribute('href')).toBe('/app/memory');
});

it('selects nodes in Explore, in a view of several types as well', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const view = { kind: 'table', title: '', query: { where: { any: [{ types: ['task'] }, { types: ['meeting'] }] }, limit: 50 }, display_fields: [] };
  history.replaceState(null, '', `/app/explore?view=${encodeURIComponent(JSON.stringify(view))}`);
  answers({ 'get-settings': SETTINGS, 'list-schemas': [], 'list-global-fields': [] });
  const data = { nodes: [task('Sand the deck', '2026-12-24')], total: 1, schemas: [] };
  vi.spyOn(engine, 'call').mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } as never);
  page(<Explore />);
  await screen.findByRole('button', { name: /^Sand the deck/ });
  const more = (name: string) => { fireEvent.click(screen.getByRole('button', { name: 'More' })); fireEvent.click(screen.getByRole('menuitem', { name })); };
  more('Select nodes');
  fireEvent.click(screen.getByRole('checkbox', { name: /^Sand the deck/ }));
  expect(screen.getByText('1 selected')).toBeTruthy();
  more('Stop selecting');
  expect(screen.queryByText('1 selected')).toBeNull();
});

const MODEL = { title: 'Model A', provider: 'openrouter', model: 'a/a', enabled: true, vision: false };
const OVERVIEW = {
  settingsDir: 'Settings',
  domains: {
    engine: { effective: { backupEnabled: true }, stored: {}, version: 1, issues: [{ key: 'backupEnabled', message: 'Not a yes or a no' }] },
    chat: { effective: { defaultModel: '[[Model A]]' }, stored: {}, version: 1, issues: [] },
    models: { catalog: [MODEL], providers: { openrouter: false } },
  },
  features: [], model_jobs: [{ domain: 'chat', job: 'chat', label: 'Chat replies', does: 'Answers your chats', key: 'defaultModel', source: 'setting', model: { title: 'Model A', provider: 'openrouter' } }],
};

it('shows Settings as its sections, with a search that finds a section or a setting', async () => {
  history.replaceState(null, '', '/app/settings');
  answers({ 'get-settings': OVERVIEW, 'list-schemas': [], 'list-global-fields': [] });
  page(<SettingsPage />);
  const nav = within(screen.getByRole('navigation', { name: 'Settings' }));
  expect(nav.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['models', 'curator', 'memory', 'engine', 'vault', 'chat', 'wiki', 'connection'].map((id) => `/app/settings/${id}`));
  expect(screen.queryByText('Available models')).toBeNull();
  expect(await nav.findByTitle('A setting here has a problem')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Search settings' }));
  const type = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
  type('back up database');
  expect(await screen.findByRole('switch', { name: 'Back up the database' })).toBeTruthy();
  type('keys devices');
  expect(screen.getByRole('link').getAttribute('href')).toBe('/app/settings/connection');
  type('walrus');
  expect(screen.getByText('No setting has these words.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
  expect(screen.getAllByRole('link')).toHaveLength(8);
});

it('shows one section as a screen of its own, and models as lines that open', async () => {
  history.replaceState(null, '', '/app/settings/models');
  answers({ 'get-settings': OVERVIEW, 'refresh-model-pricing': { dry_run: true, would_write: 0, models: [] } });
  page(<SettingsPage />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Models');
  expect(screen.getByRole('link', { name: 'Back to Settings' }).getAttribute('href')).toBe('/app/settings');
  fireEvent.click(await screen.findByRole('button', { name: /^Model A.*no key · no price/ }));
  fireEvent.click(screen.getByText('Set the price…'));
  expect(screen.getByText('Price of Model A')).toBeTruthy();
  fireEvent.click(screen.getByText('Cancel'));
  fireEvent.click(screen.getByRole('button', { name: /^Chat replies/ }));
  expect(await screen.findByLabelText('Default model')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Refresh prices…' }));
  expect(await screen.findByText('Refresh prices')).toBeTruthy();
});
