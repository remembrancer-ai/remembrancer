import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, cleanup, render, screen, within } from '@testing-library/react';
import { engine } from '../src/lib/server.js';
import { viewFromAddress } from '../src/pages/explore.js';
import { VaultProvider } from '../src/lib/vault.js';
import Home from '../src/pages/home.js';

beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-23T15:00:00'), toFake: ['Date'] }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const SETTINGS = { domains: { vault: { effective: { taskType: 'task', dueField: 'due', taskStatusField: 'status', priorityField: 'priority', taskActiveStatuses: ['todo', 'doing'], taskBlockedStatuses: ['blocked'] }, stored: {}, version: 1, issues: [] } } };
const task = (title: string, due: string, status = 'todo') => ({ id: title, title, file_path: `${title}.md`, types: ['task'], fields: { due, status, project: '[[Boat]]' } });

/** Each tool's answer, or what makes it from the arguments. */
function answers(tools: Record<string, unknown>): void {
  vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
    if (!(name in tools)) throw new Error(`no ${name}`);
    const answer = tools[name];
    return { data: (typeof answer === 'function' ? answer(args) : answer) as never, warnings: [] };
  });
}
const home = () => render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><Home /></VaultProvider>);

it('leads with what is due, by day, and keeps old overdue tasks from pushing the rest off', async () => {
  const late = Array.from({ length: 12 }, (_, i) => task(`Late ${i}`, '2026-12-01'));
  answers({ 'get-settings': SETTINGS, 'query-nodes': { nodes: [task('Sand the hull', '2026-12-26'), task('Buy paint', '2026-12-24'), task('Call the yard', '2026-12-23T09:00', 'doing'), ...late], total: 15 } });
  home();
  const today = (await screen.findByRole('heading', { name: 'Today' })).parentElement!;
  expect(within(today).getByText('Call the yard')).toBeTruthy();
  expect(within(today).getByText('Wed, Dec 23')).toBeTruthy();
  expect(within(today).getByText('doing')).toBeTruthy();
  const group = (name: string) => within(screen.getByRole('heading', { name }).parentElement!);
  expect(group('Tomorrow').getByText('Buy paint')).toBeTruthy();
  expect(group('Next 7 days').getByText('Sand the hull')).toBeTruthy();
  expect(group('Overdue').getAllByRole('link')).toHaveLength(8);
  fireEvent.click(group('Overdue').getByRole('button', { name: '4 more' }));
  expect(group('Overdue').getAllByRole('link')).toHaveLength(12);
});

it('lists the memories that wait for an answer, and a backup used in the last week, whatever the month', async () => {
  vi.setSystemTime(new Date('2027-01-01T09:00:00Z'));
  const used = '2026-12-31T10:00:00Z';
  answers({
    'get-settings': SETTINGS, 'query-nodes': { nodes: [], total: 0 }, 'cleanup-report': { rows: [] },
    'list-memories': { memories: [{ id: 7, content: 'The boat is blue', open_question: { since: '', says: '', ask: 'Is the boat still blue?' } }], total: 3 },
    'usage-report': ({ since }: { since: string }) => ({ totals: { cost_usd: 8.94 }, fallbacks: since < used ? [{ line: 'Search used its backup.', attention: true, last_at: used }] : [] }),
  });
  home();
  expect(await screen.findByText('3 memories have a question for you')).toBeTruthy();
  expect(screen.getByText('Is the boat still blue? and 2 more')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Answer' }).getAttribute('href')).toBe('/app/memory?ask=1');
  expect(screen.getByText('1 fallback needs your attention')).toBeTruthy();
  expect(screen.getByText('Search used its backup.')).toBeTruthy();
  expect(screen.getByText('$8.94').closest('a')!.getAttribute('href')).toBe('/app/usage');
});

it('opens in Explore the very tasks the Due card lists, the most overdue first (#987)', async () => {
  answers({ 'get-settings': SETTINGS, 'query-nodes': { nodes: [task('Buy paint', '2026-12-24')], total: 1 } });
  home();
  const link = await screen.findByRole('link', { name: 'Open in Explore' });
  const view = viewFromAddress(new URL(link.getAttribute('href')!, 'http://x').searchParams.get('view'))!;
  const asked = vi.mocked(engine.run).mock.calls.map(([name, args]) => (name === 'query-nodes' ? args as { fields?: Record<string, unknown>; types?: string[] } : {})).find(({ fields }) => fields?.due)!;
  expect(view.query).toEqual({ types: asked.types, fields: asked.fields, sort_by: 'due', sort_order: 'asc', limit: 50 });
  expect(view.query.fields).toEqual({ due: { lte: '$today+7d' }, status: { one_of: ['todo', 'doing', 'blocked'] } });
  expect(view.display_fields).toEqual(['status', 'priority', 'due', 'project']);
});
