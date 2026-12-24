import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { engine } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import NotePage, { editedDay } from '../src/pages/note.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

it('groups by the day where the reader is', () => {
  const now = new Date(2026, 2, 1, 0, 5);
  expect(editedDay(new Date(2026, 2, 1, 0, 1).getTime(), now)).toBe('Today');
  expect(editedDay(new Date(2026, 1, 28, 23, 59).getTime(), now)).toBe('Yesterday');
  expect(editedDay(new Date(2026, 1, 27, 23, 59).getTime(), now)).toBe('Earlier');
});

it('leaves out settings and wiki pages until asked', async () => {
  const asked: Array<Record<string, unknown>> = [];
  vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
    if (name === 'get-settings') return { data: { settingsDir: 'Setup', domains: { vault: { effective: { wikiType: 'wiki' }, stored: {}, version: 1, issues: [] } } } as never, warnings: [] };
    if (name !== 'query-nodes' || !(args as { sort_by?: string }).sort_by) throw new Error('not here');
    asked.push(args as Record<string, unknown>);
    return { data: { nodes: [{ id: 'a', title: 'Bean stew', file_path: 'Food/Soup/Bean stew.md', types: [], file_mtime: Date.now() }, { id: 'b', title: 'Oars', file_path: 'Oars.md', types: ['part'], file_mtime: 0 }] } as never, warnings: [] };
  });
  render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><NotePage /></VaultProvider>);
  const today = (await screen.findByRole('heading', { name: 'Today' })).parentElement!;
  expect(within(today).getByText('no type · Food/Soup')).toBeTruthy();
  expect(within(screen.getByRole('heading', { name: 'Earlier' }).parentElement!).getByText('part')).toBeTruthy();
  expect(asked).toEqual([expect.objectContaining({ without_path_prefix: 'Setup/', without_types: ['wiki'], without_fields: ['vault_engine_projection'] })]);
  fireEvent.click(screen.getByRole('button', { name: 'Include settings and wiki pages' }));
  await waitFor(() => expect(asked).toHaveLength(2));
  expect(asked[1]).not.toHaveProperty('without_path_prefix');
  expect(asked[1]).not.toHaveProperty('without_types');
  expect(asked[1]).not.toHaveProperty('without_fields');
});
