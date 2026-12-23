import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { engine } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import type { FullNote } from '../src/note/note.js';
import { NoteRail } from '../src/note/rail.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const note = (version: number) => ({ id: 'n1', title: 'Acme', file_path: 'Acme.md', types: [], fields: {}, body: '', version, relationships: { outgoing: {}, incoming: {} }, memories: [] }) as unknown as FullNote;
const rail = (version: number) => <VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><NoteRail note={note(version)} headings={[]} onShowHeading={() => {}} onOpen={() => {}} /></VaultProvider>;

it('shows the entry of an autosave once the note moves on', async () => {
  const operations: object[] = [];
  vi.spyOn(engine, 'run').mockImplementation(async () => ({ data: { operations: [...operations], truncated: false } as never, warnings: [] }));
  const { rerender } = render(rail(1));
  await screen.findByText(/No changes through Remembrancer/);
  operations.push({ operation_id: 'op', timestamp: new Date().toISOString(), source_tool: 'update-node', description: 'edit session: Acme', node_count: 1, status: 'active' });
  rerender(rail(2));
  expect(await screen.findByText('Text edited')).toBeTruthy();
});
