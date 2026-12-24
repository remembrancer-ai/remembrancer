// @vitest-environment jsdom
import { startsAfter, laneBusyWith, whileItRuns } from '../src/wiki-build-text.js';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiCreateApi, WikiCreateCheck, WikiCreateStart, WikiRebuildRun, WikiRebuildStatus } from '@vault/query-core';
import { WikiCreate } from '../src/WikiCreate.js';

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const run = (id: number, over: Partial<WikiRebuildRun> = {}): WikiRebuildRun => ({ id, ts: '2026-11-09T10:00:00.000Z', outcome: 'written',
  error: null, cost_usd: 0.25, input_tokens: 10, output_tokens: 5, duration_ms: 1000, ...over });
const status = (over: Partial<WikiRebuildStatus> = {}): WikiRebuildStatus => ({ project: 'Project', in_progress: null, paused: false,
  models: { planning: 'plan-model', page: 'page-model', home: 'home-model' }, latest_run: null, last_written: null,
  daily_budget: { cap_usd: 3, spent_usd: 1, remaining_usd: 2 }, queue: { running: false, depth: 0 }, ...over });
const ready: WikiCreateCheck = { status: 'ready', home_missing: true };
const building = (current = 'Project') => status({ in_progress: { since: 'now' }, queue: { running: true, depth: 1, current } });
const CREATE = 'Create wiki';

function api(over: Partial<WikiCreateApi> = {}) {
  return { status: vi.fn(async () => status()), check: vi.fn(async (): Promise<WikiCreateCheck> => ready),
    start: vi.fn(async (): Promise<WikiCreateStart> => ({ status: 'queued' })), ...over };
}
function show(a: WikiCreateApi, extra: { onRegistered?: () => void; onOpenWiki?: () => void; onClose?: () => void; projectRef?: string } = {}) {
  return render(<WikiCreate api={a} project="Project" onClose={() => {}} {...extra} />);
}
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(3000); });

it('checks for free and starts nothing until confirmed, saying that it is paid and what is left today', async () => {
  const a = api();
  show(a);
  // The shared dialogs' own styles hang on this class: without it the icons fill the dialog.
  expect(screen.getByRole('region', { name: 'Create project wiki' }).className).toBe('vp-dialog');
  await screen.findByRole('button', { name: CREATE });
  expect(a.start).not.toHaveBeenCalled();
  const text = document.body.textContent ?? '';
  for (const part of ['This check was free. Nothing starts until you press “Create wiki”.',
    'Uses today’s Curator budget ($2.00 left).'])
    expect(text).toContain(part);
  expect(text).not.toMatch(/-model/);
  expect(text).not.toContain('budget is used up');
});

it('warns before confirming when today\'s budget is spent or the wiki is paused', async () => {
  show(api({ status: vi.fn(async () => status({ paused: true, daily_budget: { cap_usd: 3, spent_usd: 3, remaining_usd: 0 } })),
    check: vi.fn(async (): Promise<WikiCreateCheck> => ({ status: 'ready', home_missing: false })) }));
  await screen.findByRole('button', { name: CREATE });
  const text = document.body.textContent ?? '';
  expect(text).toContain('Today’s budget is used up. The wiki is created empty, and you can build it tomorrow.');
  expect(text).toContain('This wiki is paused. It is built this once and stays paused.');
  expect(text).not.toMatch(/sweep|until it is resumed/);
});

it('creates once on confirm, follows queued then building, and shows the cost', async () => {
  const onRegistered = vi.fn(), onOpenWiki = vi.fn();
  const a = api();
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValueOnce(building('Another project'));
  a.status.mockResolvedValueOnce(building());
  a.status.mockResolvedValue(status({ latest_run: run(1, { cost_usd: 0.5 }), last_written: run(1) }));
  show(a, { onRegistered, onOpenWiki });
  fireEvent.click(await screen.findByRole('button', { name: CREATE }));
  await screen.findByText('It usually takes a few minutes, and sometimes 10 or more.');
  expect(screen.getByText(/^Queued\. You can close this; it starts when its turn comes\.$/)).toBeTruthy();
  expect(document.body.textContent).toContain(whileItRuns('first wiki'));
  expect(onRegistered).toHaveBeenCalled();
  await tick();
  await screen.findByText('It starts after “Another project”.');
  await tick();
  await screen.findByText(/It usually takes a few minutes/);
  expect(screen.getByText(/^Started\. You can close this; it keeps running\.$/)).toBeTruthy();
  await tick();
  await screen.findByText('The wiki was built. It cost $0.50.');
  expect(screen.queryByText(/You can close this/)).toBeNull();
  expect(a.start).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Open the wiki' }));
  expect(onOpenWiki).toHaveBeenCalled();
  await tick();
  expect(a.status).toHaveBeenCalledTimes(4);
});

it('creates by the note\'s ref and follows the build by its title', async () => {
  const a = api();
  show(a, { projectRef: 'Clients/Project.md' });
  fireEvent.click(await screen.findByRole('button', { name: CREATE }));
  await screen.findByText(/^Queued\./);
  expect(a.check).toHaveBeenCalledWith('Clients/Project.md');
  expect(a.start).toHaveBeenCalledWith('Clients/Project.md');
  expect(a.status).toHaveBeenCalledWith('Project');
});

it('offers to move a renamed project\'s wiki to its new title, for free', async () => {
  const onRegistered = vi.fn();
  const a = api({ check: vi.fn(async (): Promise<WikiCreateCheck> => ({ status: 'renamed', from: 'Old Name' })),
    start: vi.fn(async (): Promise<WikiCreateStart> => ({ status: 'exists' })) });
  show(a, { onRegistered });
  const move = await screen.findByRole('button', { name: 'Move the wiki to this name' });
  expect(document.body.textContent).toContain('its wiki still has the old name, “Old Name”');
  expect(screen.queryByRole('button', { name: CREATE })).toBeNull();
  expect(onRegistered).not.toHaveBeenCalled();
  fireEvent.click(move);
  await screen.findByText('The wiki is now called “Project” instead of “Old Name”.');
  expect(a.start).toHaveBeenCalledTimes(1);
  expect(onRegistered).toHaveBeenCalled();
});

it('says the project already has a wiki, offering nothing to create', async () => {
  const onRegistered = vi.fn();
  show(api({ check: vi.fn(async (): Promise<WikiCreateCheck> => ({ status: 'exists' })) }), { onRegistered, onOpenWiki: () => {} });
  await screen.findByText(/already has a wiki/);
  expect(screen.queryByRole('button', { name: CREATE })).toBeNull();
  expect(screen.getByRole('button', { name: 'Open the wiki' })).toBeTruthy();
  expect(onRegistered).toHaveBeenCalled();
});

it('finds a build already running, without checking or starting', async () => {
  const a = api();
  a.status.mockResolvedValueOnce(building());
  a.status.mockResolvedValue(status({ latest_run: run(1) }));
  show(a);
  await screen.findByText(/It usually takes a few minutes/);
  await tick();
  await screen.findByText(/The wiki was built/);
  expect(a.check).not.toHaveBeenCalled();
  expect(a.start).not.toHaveBeenCalled();
});

it.each([
  ['NOT_A_PROJECT', '"Project" is not a project note', /isn't a project/],
  ['UNKNOWN_PROJECT', 'No project note matches "Project": not found', /can't find a project called “Project”/],
  ['TITLE_IN_USE', '"Project" is already a topic wiki', /A topic wiki already uses the name “Project”/],
  ['TITLE_IN_USE', '"Project" is still registered to a renamed project; call create-project-wiki for that project under its new title first',
    /wiki of a renamed project still uses the name/],
  ['FORBIDDEN', 'missing required scope: curate:trigger', /needs the curate:read and curate:trigger scopes/],
])('puts the check\'s %s refusal in plain words', async (code, message, expected) => {
  show(api({ check: vi.fn(async (): Promise<WikiCreateCheck> => ({ status: 'refused', code, message })) }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(expected);
  expect(alert.textContent).not.toContain(code);
  expect(screen.queryByRole('button', { name: CREATE })).toBeNull();
});

it('shows a refusal from the start, and counts a wiki whose home failed as registered', async () => {
  const onRegistered = vi.fn();
  show(api({ start: vi.fn(async (): Promise<WikiCreateStart> => ({ status: 'refused', code: 'HOME_CREATE_FAILED',
    message: '"Project" is registered, but its empty home could not be written (calling create-project-wiki again writes it): conflict' })) }), { onRegistered });
  fireEvent.click(await screen.findByRole('button', { name: CREATE }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/is registered, but its empty home could not be written/);
  expect(onRegistered).toHaveBeenCalled();
});

it.each([
  [{ status: 'not_started', outcome: 'skipped', detail: 'paused' } as WikiCreateStart,
    /it is paused, so nothing was built\. To build it, open its home page and choose Rebuild… in the wiki panel\.$/],
  [{ status: 'registered' } as WikiCreateStart, /The wiki is back/],
  [{ status: 'exists' } as WikiCreateStart, /already has a wiki/],
  [{ status: 'not_started', outcome: 'error', detail: 'NO_WIKI: "Project" has no project wiki; ask the curator to create one (create-project-wiki)' } as WikiCreateStart,
    /was created, but not built: “Project” has no wiki yet\. Create one from the project\.$/],
])('answers a start the Curator settled at once (%o)', async (started, expected) => {
  const a = api({ start: vi.fn(async () => started) });
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: CREATE }));
  await screen.findByText(expected);
  await tick();
  expect(a.status).toHaveBeenCalledTimes(1);
});

it.each([
  [run(1, { outcome: 'skipped_budget', cost_usd: null }),
    /budget ran out before it was built\. To build it tomorrow, open its home page/],
  [run(1, { outcome: 'error', error: 'NO_WIKI: "Project" has no project wiki; ask the curator to create one (create-project-wiki)', cost_usd: 0.1 }),
    /its first build failed\. This project has no wiki yet\. .* It cost \$0\.10\./],
])('says why a first build didn\'t write the wiki (%#)', async (finished, expected) => {
  const a = api();
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValue(status({ latest_run: finished }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: CREATE }));
  await screen.findByText(/^Queued\./);
  await tick();
  const message = await screen.findByText(expected);
  expect(message.textContent).not.toMatch(/NO_WIKI|skipped_budget/);
  expect(screen.queryByRole('button', { name: 'Open the wiki' })).toBeNull();
});

it('never repeats a start with no clear reply, and finds it running from status', async () => {
  const a = api({ start: vi.fn(async () => { throw new Error('lost'); }) });
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValue(building());
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: CREATE }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/No answer came back, so it may have started/);
  fireEvent.click(screen.getByRole('button', { name: 'Check status now' }));
  await screen.findByText(/It hasn't shown up yet/);
  expect(screen.queryByRole('button', { name: CREATE })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check status now' }));
  await screen.findByText(/It usually takes a few minutes/);
  expect(a.start).toHaveBeenCalledTimes(1);
});

it('says so when the check cannot reach Curator', async () => {
  show(api({ status: vi.fn(async () => { throw new Error('down'); }) }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/This project couldn't be checked/);
});

it('builds a paused wiki on the one start: no second call, no second confirm', async () => {
  const a = api();
  a.status.mockResolvedValueOnce(status({ paused: true }));
  a.status.mockResolvedValueOnce({ ...building(), paused: true });
  a.status.mockResolvedValue(status({ paused: true, latest_run: run(1, { cost_usd: 0.5 }), last_written: run(1) }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: CREATE }));
  await screen.findByText(/^Queued\. You can close this/);
  await tick();
  await screen.findByText(/^Started\. You can close this/);
  await tick();
  await screen.findByText('The wiki was built. It cost $0.50.');
  expect(a.start).toHaveBeenCalledTimes(1);
});

describe('a create that waits its turn behind other work (#874)', () => {
  /** The create waits: nothing is registered yet, and the memory sweep holds the lane. */
  const waiting = (over: Partial<WikiRebuildStatus> = {}) => status({ kind: null, in_progress: { since: 'now' },
    queue: { running: true, depth: 3, current: 'memory-sweep' }, ...over });
  const sweeping = () => status({ kind: null, queue: { running: true, depth: 2, current: 'memory-sweep' } });

  it('names the work ahead before and after the start, and has no wiki until it is registered', async () => {
    const onRegistered = vi.fn();
    const a = api({ start: vi.fn(async (): Promise<WikiCreateStart> => ({ status: 'queued', waiting: true })) });
    a.status.mockResolvedValueOnce(sweeping());
    a.status.mockResolvedValueOnce(waiting());
    a.status.mockResolvedValueOnce(status({ kind: 'project', in_progress: { since: 'now' }, queue: { running: true, depth: 1, current: 'Project' } }));
    a.status.mockResolvedValue(status({ kind: 'project', latest_run: run(1), last_written: run(1) }));
    show(a, { onRegistered });
    const create = await screen.findByRole('button', { name: CREATE });
    expect(document.body.textContent).toContain('It starts after collecting facts from your notes.');
    fireEvent.click(create);
    // At once, from the status read before the start: no need to wait for the first poll.
    await screen.findByText('It starts after collecting facts from your notes.');
    expect(screen.getByText(/^Queued\. You can close this; it starts when its turn comes\.$/)).toBeTruthy();
    await tick();
    await screen.findByText('It starts after collecting facts from your notes.');
    expect(onRegistered).not.toHaveBeenCalled();
    await tick();
    await screen.findByText(/It usually takes a few minutes/);
    expect(onRegistered).toHaveBeenCalledTimes(1);
    await tick();
    await screen.findByText('The wiki was built. It cost $0.25.');
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('reopened while it waits, shows it queued instead of offering Create again', async () => {
    const onRegistered = vi.fn();
    const a = api({ status: vi.fn(async () => waiting()) });
    show(a, { onRegistered });
    await screen.findByText('It starts after collecting facts from your notes.');
    expect(screen.queryByRole('button', { name: CREATE })).toBeNull();
    expect(a.check).not.toHaveBeenCalled();
    expect(a.start).not.toHaveBeenCalled();
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it('says the wiki wasn\'t created when its turn came and the Curator refused it', async () => {
    const onRegistered = vi.fn();
    const a = api({ start: vi.fn(async (): Promise<WikiCreateStart> => ({ status: 'queued', waiting: true })) });
    a.status.mockResolvedValueOnce(sweeping());
    // The topic wiki that took the title isn't this project's wiki, so the command stays on offer.
    a.status.mockResolvedValue(status({ kind: 'topic', latest_run: run(1, { outcome: 'error', cost_usd: null,
      error: 'NOT_APPLIED: "Project" is already a topic wiki' }) }));
    show(a, { onRegistered });
    fireEvent.click(await screen.findByRole('button', { name: CREATE }));
    await screen.findByText('It starts after collecting facts from your notes.');
    await tick();
    const message = await screen.findByText('The wiki wasn\'t created: "Project" is already a topic wiki.');
    expect(message.textContent).not.toContain('stays registered');
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it.each([
    ['registers again', ready, CREATE, /^The wiki is back\./],
    ['moves', { status: 'renamed', from: 'Old Name' } as WikiCreateCheck, 'Move the wiki to this name', 'The wiki is now called “Project” instead of “Old Name”.'],
  ])('follows a create that only %s a wiki until its turn has come', async (_what, check, button, done) => {
    const a = api({ check: vi.fn(async () => check), start: vi.fn(async (): Promise<WikiCreateStart> => ({ status: 'queued', waiting: true })) });
    a.status.mockResolvedValueOnce(sweeping());
    a.status.mockResolvedValueOnce(waiting());
    a.status.mockResolvedValue(status({ kind: 'project' }));
    show(a);
    fireEvent.click(await screen.findByRole('button', { name: button }));
    await screen.findByText('It starts after collecting facts from your notes.');
    expect(screen.queryByText(done)).toBeNull();
    await tick();
    await tick();
    await screen.findByText(done);
  });
});

it.each([
  ['memory-sweep', 'collecting facts from your notes'],
  ['reconcile', 'checking memories'],
  ['create wiki: Clients/Other.md', 'a change to another wiki'],
  ['field fill run', 'a run you started'],
  ['Northwind', '“Northwind”'],
])('says what the lane is busy with in words: %s', (current, words) => {
  const busy = status({ queue: { running: true, depth: 1, current } });
  expect(laneBusyWith(busy, 'Project')).toBe(words);
  expect(startsAfter({ ...busy, in_progress: { since: 'now' } }, 'Project')).toBe(`It starts after ${words}.`);
});
