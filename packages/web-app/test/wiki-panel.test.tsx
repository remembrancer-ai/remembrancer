import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { curator, engine } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import { keepPageRebuild, pageRebuild } from '../src/wiki/curator.js';
import { WikiPanel } from '../src/wiki/panel.js';

const reply = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, data, warnings: [] }) }] });
const refused = (code: string) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: { code, message: code }, warnings: [] }) }] });
const request = (id: string, title = 'Acme Wiki - Risks') => ({ request_id: id, vault_namespace: 'vault', title, node_id: 'risks' });
const note = { id: 'n1', title: 'Acme', file_path: 'Acme.md', types: [] };
const notice = () => document.querySelector('.vp-banner');

/** Asked of the Curator, by tool, for the saved rebuild. */
let asked: string[];
let phase: string;
beforeEach(() => {
  asked = []; phase = 'committed';
  vi.spyOn(engine, 'run').mockImplementation(async () => ({ data: {} as never, warnings: [] }));
  vi.spyOn(engine, 'call').mockImplementation(async (call) => (call.arguments?.select === 'status'
    ? reply({ select: 'status', capability_version: 1, inspection_features: [], vault_namespace: 'vault', limits: {}, actual_bytes: 0, reserved_bytes: 0, purge_restore_verification: 'unverified' })
    : call.name === 'get-node' ? reply({ ...note, fields: {}, body: '', version: 1, relationships: { outgoing: {}, incoming: {} } })
      : call.arguments?.select === 'node' ? reply({ select: 'node', outputs: [], current_provenance: 'unknown_legacy', next_cursor: null }) : refused('NOT_FOUND')));
  vi.spyOn(curator, 'listTools').mockResolvedValue(['preview-wiki-refresh', 'refresh-wiki-page', 'wiki-refresh-status'].map((name) => ({ name, description: name, inputSchema: { type: 'object' as const } })) as never);
  vi.spyOn(curator, 'call').mockImplementation(async (call) => {
    if (!/refresh/.test(call.name)) return refused('NOT_FOUND');
    asked.push(call.name);
    return reply({ request_id: call.arguments?.request_id, phase, message: 'How it went', created_at: '2026-12-27T15:00:00Z', updated_at: '2026-12-27T15:01:00Z', replaces_output_revision_id: 'old', output: null, usage: null });
  });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

function show() {
  const onOpen = vi.fn();
  render(<VaultProvider session={{ signedIn: true, curator: true, providers: [] }}><WikiPanel note={note} onOpen={onOpen} /></VaultProvider>);
  return onOpen;
}

it('says once that a page was rebuilt, and is done when that page is opened', async () => {
  keepPageRebuild(request('one'));
  const onOpen = show();
  await waitFor(() => expect(notice()?.textContent).toMatch(/^“Acme Wiki - Risks” was rebuilt .+\.$/));
  await act(async () => { fireEvent.click(screen.getByText('“Acme Wiki - Risks”')); });
  expect(onOpen).toHaveBeenCalledWith({ nodeId: 'risks' });
  expect(notice()).toBeNull();
  expect(pageRebuild()).toBeNull();
  expect(asked).toEqual(['wiki-refresh-status']);
});

it('shows why one failed in the dialog, which goes on showing it once it is forgotten', async () => {
  phase = 'failed';
  keepPageRebuild(request('one'));
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Show why' }));
  await screen.findByText('How it went');
  await waitFor(() => expect(pageRebuild()).toBeNull());
  expect(screen.getByText('How it went')).toBeTruthy();
  expect(asked).not.toContain('refresh-wiki-page');
});

it('does not forget a newer rebuild when an older one’s notice is dismissed', async () => {
  keepPageRebuild(request('one'));
  show();
  await screen.findByRole('button', { name: 'Dismiss' });
  // Started in another tab of the browser meanwhile.
  phase = 'preparing';
  keepPageRebuild(request('two', 'Acme Wiki'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dismiss' })); });
  expect(pageRebuild()?.request_id).toBe('two');
  await waitFor(() => expect(notice()?.textContent).toMatch(/^“Acme Wiki” is being rebuilt\./));
});

it('leads from “nightly builds are off for every wiki” to the Curator’s settings (#1081)', async () => {
  const home = { id: 'home', title: 'Acme Wiki', file_path: 'Acme Wiki.md', types: [] };
  vi.mocked(engine.call).mockImplementation(async (call) => (call.arguments?.select === 'status'
    ? reply({ select: 'status', capability_version: 1, inspection_features: ['output_input_comparisons_v1', 'input_text_v1'], vault_namespace: 'vault', limits: {}, actual_bytes: 0, reserved_bytes: 0, purge_restore_verification: 'unverified' })
    : call.name === 'get-node' ? reply(call.arguments?.node_id === 'acme' || call.arguments?.title === 'Acme'
      ? { id: 'acme', title: 'Acme', file_path: 'Acme.md', types: ['project'], fields: {}, body: '', version: 1, relationships: { outgoing: {}, incoming: {} } }
      : { ...home, fields: {}, body: '', version: 1, relationships: { outgoing: { wiki_for: [{ target_id: 'acme', target_title: 'Acme' }] }, incoming: {} } })
      : call.arguments?.select === 'node' ? reply({ select: 'node', outputs: [], current_provenance: 'not_recorded', next_cursor: null }) : refused('NOT_FOUND')));
  vi.mocked(curator.call).mockImplementation(async (call) => (call.name === 'curator-status'
    ? { content: [{ type: 'text' as const, text: JSON.stringify({ project: 'Acme', kind: 'project', root_node_id: 'acme', source: null, in_progress: null, paused: false, wiki_reconciliation_mode: 'off',
      models: { planning: 'p', page: 'g', home: 'h' }, latest_run: null, last_written: null, daily_budget: { cap_usd: null, spent_usd: null, remaining_usd: null } }) }] }
    : refused('NOT_FOUND')));
  render(<VaultProvider session={{ signedIn: true, curator: true, providers: [] }}><WikiPanel note={home} onOpen={vi.fn()} /></VaultProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Change this for every wiki' }));
  expect(location.pathname + location.hash).toContain('settings');
  expect(location.pathname + location.hash).toContain('curator');
});
