// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WikiRebuildApi, WikiRebuildRun, WikiRebuildStatus } from '@vault/query-core';
import { WikiRebuild } from '../src/WikiRebuild.js';
import { whileItRuns } from '../src/wiki-build-text.js';

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const run = (id: number, over: Partial<WikiRebuildRun> = {}): WikiRebuildRun => ({ id, ts: '2026-11-07T10:00:00.000Z', outcome: 'written',
  error: null, cost_usd: 0.25, input_tokens: 10, output_tokens: 5, duration_ms: 1000, ...over });
const status = (over: Partial<WikiRebuildStatus> = {}): WikiRebuildStatus => ({ project: 'Project', in_progress: null, paused: false,
  models: { planning: 'plan-model', page: 'page-model', home: 'home-model' }, latest_run: run(1), last_written: run(1),
  daily_budget: { cap_usd: 3, spent_usd: 1, remaining_usd: 2 }, ...over });
const ready = { in_progress: false as const, outcome: 'would_curate', detail: null, evidence_unchanged: false };

function api(over: Partial<WikiRebuildApi> = {}) {
  return { status: vi.fn(async () => status()), check: vi.fn(async () => ready),
    start: vi.fn(async () => ({ status: 'queued' as const })), ...over };
}
function show(a: WikiRebuildApi, extra: { onShowLatest?: () => void } = {}) {
  return render(<WikiRebuild api={a} project="Project" onClose={() => {}} onShowLatest={extra.onShowLatest ?? (() => {})} />);
}
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(3000); });

it('checks for free and starts nothing until confirmed, saying what it costs and uses', async () => {
  const a = api({ status: vi.fn(async () => status({ paused: true })), check: vi.fn(async () => ({ ...ready, evidence_unchanged: true })) });
  show(a);
  await screen.findByRole('button', { name: 'Rebuild wiki' });
  expect(a.start).not.toHaveBeenCalled();
  const text = document.body.textContent ?? '';
  for (const part of ['plan-model', 'page-model', 'home-model', '$0.25', '$2.00 of $3.00 left', 'Nothing has changed', 'It is rebuilt this once and stays paused.',
    'This check was free. Nothing starts until you press “Rebuild wiki”.'])
    expect(text).toContain(part);
  expect(text).not.toContain('You can close this');
});

it('starts once on confirm, follows the build and shows its result', async () => {
  const onShowLatest = vi.fn();
  const a = api();
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValueOnce(status({ in_progress: { since: 'now' } }));
  a.status.mockResolvedValue(status({ latest_run: run(2, { cost_usd: 0.5 }), last_written: run(2) }));
  show(a, { onShowLatest });
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  await screen.findByText(/Rebuilding/);
  await tick();
  await screen.findByText('Rebuilding. It usually takes a few minutes, and sometimes 10 or more.');
  // Said first, once the start is in: closing is safe.
  expect(screen.getByText(/^Started\. You can close this; it keeps running\.$/)).toBeTruthy();
  expect(document.body.textContent).not.toContain('Nothing starts until');
  // What to expect, once, while it runs (#764).
  expect(screen.getByText(whileItRuns('wiki'))).toBeTruthy();
  await tick();
  await screen.findByText(/rebuilt\. It cost \$0\.50\./);
  expect(screen.queryByText(whileItRuns('wiki'))).toBeNull();
  expect(screen.queryByText(/You can close this/)).toBeNull();
  expect(a.start).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show the new build' }));
  expect(onShowLatest).toHaveBeenCalled();
  await tick();
  expect(a.status).toHaveBeenCalledTimes(3);
});

it('says when another wiki\'s build would hold it up, then that it is queued behind it (#774)', async () => {
  const a = api();
  const busy = { queue: { running: true, depth: 1, current: 'Other Project' } };
  a.status.mockResolvedValueOnce(status(busy));
  a.status.mockResolvedValueOnce(status({ ...busy, in_progress: { since: 'now' } }));
  a.status.mockResolvedValue(status({ ...busy, in_progress: { since: 'now' } }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  await screen.findByText(/Rebuilding/);
  await tick();
  await screen.findByText('It starts after “Other Project”.');
  expect(screen.getByText(/^Queued\. You can close this; it starts when its turn comes\.$/)).toBeTruthy();
});

it('says nothing about the lane when it is free or busy with this wiki', async () => {
  const a = api({ status: vi.fn(async () => status({ queue: { running: true, depth: 1, current: 'Project' } })) });
  show(a);
  await screen.findByRole('button', { name: 'Rebuild wiki' });
  expect(document.body.textContent).not.toContain('Curator is busy');
});

it('names the build ahead before the rebuild is confirmed (#774)', async () => {
  const a = api({ status: vi.fn(async () => status({ queue: { running: true, depth: 1, current: 'Other Project' } })) });
  show(a);
  await screen.findByRole('button', { name: 'Rebuild wiki' });
  expect(document.body.textContent).toContain('It starts after “Other Project”.');
});

it('finds a build already running when reopened, without checking or starting', async () => {
  const a = api();
  a.status.mockResolvedValueOnce(status({ in_progress: { since: 'now' } }));
  a.status.mockResolvedValue(status({ latest_run: run(2) }));
  show(a);
  await screen.findByText(/Rebuilding/);
  await tick();
  await screen.findByText(/rebuilt/);
  expect(a.check).not.toHaveBeenCalled();
  expect(a.start).not.toHaveBeenCalled();
});

it('offers nothing to confirm when the check says it cannot run', async () => {
  show(api({ check: vi.fn(async () => ({ in_progress: false as const, outcome: 'error', detail: 'catalog: invalid', evidence_unchanged: false })) }));
  expect((await screen.findByRole('alert')).textContent).toBe('catalog: invalid');
  expect(screen.queryByRole('button', { name: 'Rebuild wiki' })).toBeNull();
});

it('puts a NO_WIKI refusal in plain words, pointing at Create project wiki', async () => {
  show(api({ check: vi.fn(async () => ({ in_progress: false as const, outcome: 'error',
    detail: 'NO_WIKI: "Project" has no project wiki; ask the curator to create one (create-project-wiki)', evidence_unchanged: false })) }));
  expect((await screen.findByRole('alert')).textContent)
    .toBe('“Project” has no wiki yet. Create one from the project.');
});

it('says so when the check cannot reach Curator', async () => {
  show(api({ status: vi.fn(async () => { throw new Error('down'); }) }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/This wiki couldn't be checked/);
});

it('shows a refusal from the start', async () => {
  const a = api({ start: vi.fn(async () => ({ status: 'refused' as const, detail: 'no wiki yet' })) });
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  expect((await screen.findByRole('alert')).textContent).toBe('no wiki yet');
});

it('never repeats a start with no clear reply, and finds it running from status', async () => {
  const a = api({ start: vi.fn(async () => { throw new Error('lost'); }) });
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValue(status({ in_progress: { since: 'now' } }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/No answer came back, so it may have started/);
  await tick();
  expect(a.start).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Rebuild wiki' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check status now' }));
  await screen.findByText(/Rebuilding/);
});

it('stays unresolved when a lost start shows no sign yet, and offers it again only after reopening', async () => {
  const a = api({ start: vi.fn(async () => { throw new Error('lost'); }) });
  const first = show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check status now' }));
  await screen.findByText(/It hasn't shown up yet/);
  expect(screen.queryByRole('button', { name: 'Rebuild wiki' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check status now' }));
  await screen.findByText(/It hasn't shown up yet/);
  first.unmount();
  show(a);
  await screen.findByRole('button', { name: 'Rebuild wiki' });
  expect(a.start).toHaveBeenCalledTimes(1);
});

it('picks up a lost start that shows up on a later check', async () => {
  const a = api({ start: vi.fn(async () => { throw new Error('lost'); }) });
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValue(status({ in_progress: { since: 'now' } }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check status now' }));
  await screen.findByText(/It hasn't shown up yet/);
  fireEvent.click(screen.getByRole('button', { name: 'Check status now' }));
  await screen.findByText(/Rebuilding/);
  expect(a.start).toHaveBeenCalledTimes(1);
});

it('keeps the result when reopened after the build recorded its run but before it finished', async () => {
  const a = api();
  const recorded = run(2, { ts: '2026-11-07T10:05:00.000Z' });
  a.status.mockResolvedValueOnce(status({ in_progress: { since: '2026-11-07T10:04:00.000Z' }, latest_run: recorded }));
  a.status.mockResolvedValue(status({ latest_run: recorded, last_written: recorded }));
  show(a);
  await screen.findByText(/Rebuilding/);
  await tick();
  await screen.findByText(/rebuilt/);
  screen.getByRole('button', { name: 'Show the new build' });
});

it('does not take an older run for the result of a build in progress', async () => {
  const a = api();
  const older = run(1, { ts: '2026-11-07T10:00:00.000Z' });
  a.status.mockResolvedValueOnce(status({ in_progress: { since: '2026-11-07T10:04:00.000Z' }, latest_run: older }));
  a.status.mockResolvedValue(status({ latest_run: older }));
  show(a);
  await screen.findByText(/Rebuilding/);
  await tick();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.queryByRole('button', { name: 'Show the new build' })).toBeNull();
  expect(screen.queryByText(/Rebuilding/)).toBeNull();
});

it('treats a new run found after a lost reply as the result', async () => {
  const a = api({ start: vi.fn(async () => { throw new Error('lost'); }) });
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValue(status({ latest_run: run(2) }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check status now' }));
  await screen.findByText(/rebuilt/);
});

it.each([
  [{ outcome: 'skipped_budget' }, /budget ran out/],
  [{ outcome: 'error', error: 'home synthesis failed' }, /The rebuild failed\. The model’s answer couldn’t be used, so nothing was written/],
  [{ outcome: 'skipped_mode_disabled' }, /It wasn't rebuilt \(skipped mode disabled\)/],
])('explains a finished run: %j', async (over, message) => {
  const a = api();
  a.status.mockResolvedValueOnce(status());
  a.status.mockResolvedValue(status({ latest_run: run(2, over) }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  await screen.findByText(/Rebuilding/);
  await tick();
  await screen.findByText(message);
  expect(screen.queryByRole('button', { name: 'Show the new build' })).toBeNull();
});

it('stops polling on a failed status read and lets you retry, without starting again', async () => {
  const a = api();
  a.status.mockResolvedValueOnce(status());
  a.status.mockRejectedValueOnce(new Error('blip'));
  a.status.mockResolvedValue(status({ latest_run: run(2) }));
  show(a);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild wiki' }));
  await screen.findByText(/Rebuilding/);
  await tick();
  expect((await screen.findByRole('alert')).textContent).toMatch(/may still be running/);
  fireEvent.click(screen.getByRole('button', { name: 'Check status now' }));
  await screen.findByText(/rebuilt/);
  expect(a.start).toHaveBeenCalledTimes(1);
});

it('says a topic wiki can only be rebuilt whole, with its web research, and that a paused one stays paused (#425)', async () => {
  const a = api({ status: vi.fn(async () => status({ kind: 'topic', source: 'vault+web', root_node_id: 'root', paused: true })),
    check: vi.fn(async () => ({ ...ready, evidence_unchanged: true })) });
  show(a);
  await screen.findByRole('button', { name: 'Rebuild wiki' });
  const text = document.body.textContent ?? '';
  for (const part of ['can’t be rebuilt one at a time', 'searches the web too',
    'None of its sources in your notes have changed since the last build. There may be something new on the web.', 'stays paused'])
    expect(text).toContain(part);
  expect(text).not.toContain('Nothing has changed since the last build');
});

it('leaves out the web for a topic wiki built from notes only, and the topic lines for a project wiki', async () => {
  show(api({ status: vi.fn(async () => status({ kind: 'topic', source: 'vault' })), check: vi.fn(async () => ({ ...ready, evidence_unchanged: true })) }));
  await screen.findByRole('button', { name: 'Rebuild wiki' });
  expect(document.body.textContent).toContain('can’t be rebuilt one at a time');
  expect(document.body.textContent).not.toContain('searches the web');
  expect(document.body.textContent).toContain('Nothing has changed since the last build');
  cleanup();
  show(api({ status: vi.fn(async () => status({ kind: 'project' })) }));
  await screen.findByRole('button', { name: 'Rebuild wiki' });
  expect(document.body.textContent).not.toContain('topic wiki');
});
