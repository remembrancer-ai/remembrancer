// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HomeRefreshError, type HomeRefreshPhase, type HomeRefreshStatus } from '@vault/query-core';
import { PAGE_REBUILD_POLL_MS, PageRebuildNotice } from '../src/PageRebuildNotice.js';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-28T15:00:00Z')); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const resume = { request_id: 'one', vault_namespace: 'vault', title: 'Acme Wiki - Risks', node_id: 'risks' };
const at = (phase: HomeRefreshPhase): HomeRefreshStatus => ({ request_id: 'one', phase, message: '', created_at: '', updated_at: '2026-12-27T15:00:00Z',
  replaces_output_revision_id: 'old', usage: null, output: phase === 'committed' ? { output_revision_id: 'new', output_node_id: 'risks' } as never : null });
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const words = () => screen.queryByRole('status')?.querySelector('span')?.textContent ?? null;

function show(read: () => Promise<HomeRefreshStatus>, over: object = {}) {
  const host = { readStatus: vi.fn(read), onShow: vi.fn(), onOpenPage: vi.fn(async () => {}), onForget: vi.fn(), onEnded: vi.fn() };
  render(<PageRebuildNotice resume={resume} {...host} {...over} />);
  return host;
}

it('says nothing until it knows how the rebuild stands', async () => {
  let answer!: (status: HomeRefreshStatus) => void;
  show(() => new Promise((resolve) => { answer = resolve; }));
  await settle();
  expect(words()).toBeNull();
  await act(async () => answer(at('preparing')));
  expect(words()).toBe('“Acme Wiki - Risks” is being rebuilt.');
});

it('follows a running rebuild to its end, tells the host, then stops asking', async () => {
  let phase: HomeRefreshPhase = 'queued';
  const host = show(async () => at(phase));
  await settle();
  expect(words()).toBe('“Acme Wiki - Risks” is waiting to be rebuilt.');
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  phase = 'committed';
  await settle(PAGE_REBUILD_POLL_MS);
  expect(words()).toMatch(/^“Acme Wiki - Risks” was rebuilt yesterday .+\.$/);
  expect(host.onEnded).toHaveBeenCalledOnce();
  await settle(PAGE_REBUILD_POLL_MS * 5);
  expect(host.readStatus).toHaveBeenCalledTimes(2);
});

it('is over once the page is opened, or it is dismissed', async () => {
  const host = show(async () => at('committed'));
  await settle();
  // One that had ended before it was asked about changed nothing on screen.
  expect(host.onEnded).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(host.onForget).toHaveBeenCalledWith('one');
  fireEvent.click(screen.getByText('“Acme Wiki - Risks”'));
  await settle();
  expect(host.onOpenPage).toHaveBeenCalledWith('risks');
  expect(host.onForget).toHaveBeenCalledTimes(2);
});

it.each(['failed', 'conflict'] as const)('says that one that ended as %s wrote nothing, and where to read why', async (phase) => {
  const host = show(async () => at(phase));
  await settle();
  expect(words()).toBe('“Acme Wiki - Risks” wasn’t rebuilt.');
  fireEvent.click(screen.getByRole('button', { name: 'Show why' }));
  expect(host.onShow).toHaveBeenCalledOnce();
});

it('keeps one that may have been paid for until it is dismissed', async () => {
  const host = show(async () => at('uncertain'));
  await settle();
  expect(words()).toBe('It isn’t clear whether “Acme Wiki - Risks” was rebuilt. The model call may have been paid for.');
  fireEvent.click(screen.getByText('“Acme Wiki - Risks”'));
  await settle();
  expect(host.onForget).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(host.onForget).toHaveBeenCalledWith('one');
});

it('says so when the Curator has no such request, and asks again in case it was on its way', async () => {
  let arrived = false;
  show(async () => { if (!arrived) throw new HomeRefreshError('REQUEST_NOT_FOUND'); return at('preparing'); });
  await settle();
  expect(words()).toBe('The Curator hasn’t received the request to rebuild “Acme Wiki - Risks”.');
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  arrived = true;
  await settle(PAGE_REBUILD_POLL_MS * 3);
  expect(words()).toBe('“Acme Wiki - Risks” is being rebuilt.');
});

it('says that it could not be read, but keeps the last word on one seen running', async () => {
  let broken = true;
  const read = async () => { if (broken) throw new Error('offline'); return at('preparing'); };
  show(read);
  await settle();
  expect(words()).toBe('Couldn’t check on the rebuild of “Acme Wiki - Risks”.');
  cleanup();
  broken = false;
  show(read);
  await settle();
  broken = true;
  await settle(PAGE_REBUILD_POLL_MS);
  expect(words()).toBe('“Acme Wiki - Risks” is being rebuilt.');
});

it('stays when the page could not be opened', async () => {
  const host = show(async () => at('committed'), { onOpenPage: async () => { throw new Error('gone'); } });
  await settle();
  fireEvent.click(screen.getByText('“Acme Wiki - Risks”'));
  await settle();
  expect(words()).toContain('This page couldn’t be opened.');
  expect(host.onForget).not.toHaveBeenCalled();
});

it('finds the page of a request saved before pages were named', async () => {
  const host = show(async () => at('committed'), { resume: { request_id: 'one', vault_namespace: 'vault' } });
  await settle();
  expect(words()).toMatch(/^A page was rebuilt/);
  fireEvent.keyDown(screen.getByRole('link', { name: 'A page' }), { key: 'Enter' });
  await settle();
  expect(host.onOpenPage).toHaveBeenCalledWith('risks');
});
