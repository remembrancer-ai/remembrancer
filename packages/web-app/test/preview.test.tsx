import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/app.js';
import { currentNoteScope, setCurrentNote } from '../src/lib/current-note.js';
import { forgetAnswers } from '../src/lib/data.js';
import { engine } from '../src/lib/server.js';
import { NotePreview } from '../src/note/preview.js';
import { VizClientProvider } from '@vault/viz-ui';

const NOTE = { id: 'n1', title: 'Acme', file_path: 'Companies/Acme.md', types: [], fields: {}, body: '', version: 1, relationships: { outgoing: {}, incoming: {} }, memories: [] };

beforeEach(() => { setCurrentNote(null); });
afterEach(() => { cleanup(); forgetAnswers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); history.replaceState(null, '', '/app/'); });

it('goes from the name a link gave to the note itself, and makes it the note Boards follow', async () => {
  vi.spyOn(engine, 'run').mockImplementation(async (name: string) => ({ data: (name === 'get-node' ? NOTE : name === 'list-schemas' ? [] : { valid: true }) as never, warnings: [] }));
  const onOpen = vi.fn();
  render(<VizClientProvider call={async () => ({ content: [{ type: 'text', text: '{"ok":true,"data":{"schemas":[]}}' }] })}><NotePreview target={{ title: 'Acme' }} onOpen={onOpen} onClose={() => {}} /></VizClientProvider>);
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith({ nodeId: 'n1' }));
  expect(await currentNoteScope.current()).toBe('n1');
});

it('opens the new-note dialog once for ?new=1', async () => {
  history.replaceState(null, '', '/app/explore?new=1');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 's' } });
    if (String(url).endsWith('/session')) return json({ signedIn: true, curator: false, providers: [] });
    const message = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name?: string } };
    if (message.id === undefined) return new Response(null, { status: 202 });
    return json({ jsonrpc: '2.0', id: message.id, result: message.method === 'tools/call' ? { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: message.params?.name === 'list-schemas' ? [] : { nodes: [], total: 0 } }) }] } : {} });
  });
  render(<App />);
  expect(await screen.findByText('New note', { selector: 'h2' }, { timeout: 10_000 })).toBeTruthy();
  expect(location.search).not.toContain('new=1');
  fireEvent.click(screen.getByText('Cancel'));
  await waitFor(() => expect(screen.queryByText('New note', { selector: 'h2' })).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText('New note', { selector: 'h2' })).toBeNull();
}, 15_000);
