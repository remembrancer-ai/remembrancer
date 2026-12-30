import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { forgetAnswers } from '../src/lib/data.js';
import { carryOverKept } from '../src/lib/kept.js';
import { engine, ToolError } from '../src/lib/server.js';
import { CopiesOfNotes } from '../src/organize/alike.js';
import { WaitingCallRow } from '../src/pages/chat.js';

vi.mock('../src/lib/vault.js', async (original) => ({ ...(await original<object>()), useVault: () => ({ map: { vault: { projectType: 'project' } } }) }));

const OLD = 'remembrancer.notes-kept-apart';
const id = (letter: string): string => letter.repeat(20) + '-';
const copy = (letter: string, title: string) => ({ id: id(letter), title, path: `${title}.md`, types: [], words: 90, modified_at: '2026-01-02', inlink_count: 1, outlink_count: 0, body_hash: 'h' });
const groups = [[copy('a', 'Bean stew'), copy('b', 'Bean stew 1')], [copy('c', 'Harbor walk'), copy('d', 'Harbor walk 1')]];
/** An Engine that keeps the marks. */
let marked: Set<string>;
let calls: Array<[string, Record<string, unknown>]>;

beforeEach(() => {
  localStorage.clear();
  marked = new Set(); calls = [];
  vi.spyOn(engine, 'run').mockImplementation(async (tool, args = {}) => {
    const given = args as Record<string, unknown>;
    calls.push([tool, given]);
    if (tool === 'mark-not-duplicates') {
      const ids = given['node_ids'] as string[];
      if (ids.some((one) => one === id('x'))) throw new ToolError('NOT_FOUND', 'No note');
      if (given['undo']) marked.delete(ids.join()); else marked.add(ids.join());
      return { data: {} as never, warnings: [] };
    }
    if (tool === 'find-duplicate-nodes') {
      const found = groups.filter((group) => marked.has(group.map((note) => note.id).join()) === (given['marked'] === true));
      return { data: { scope: { left_out_types: [], near_incomplete: false }, total_groups: found.length, marked_groups: marked.size, groups: found.map((notes) => ({ kind: 'exact', similarity: 1, notes })) } as never, warnings: [] };
    }
    return { data: { nodes: [] } as never, warnings: [] };
  });
});
afterEach(() => { cleanup(); forgetAnswers(); vi.restoreAllMocks(); });

it('marks a group in the Engine, shows the marked ones, and takes a mark back', async () => {
  render(<CopiesOfNotes />);
  await screen.findByText(/^2 groups of nodes/);
  expect(screen.queryByText(/^Marked as/)).toBeNull();
  fireEvent.click(screen.getAllByText('Not duplicates')[0]!);
  await screen.findByText(/^1 group of nodes/);
  expect(calls).toContainEqual(['mark-not-duplicates', { node_ids: [id('a'), id('b')] }]);
  expect(screen.queryByText('Bean stew')).toBeNull();
  fireEvent.click(screen.getByText('Marked as not duplicates: 1'));
  await screen.findByText('Bean stew');
  expect(screen.queryByText('Harbor walk')).toBeNull();
  fireEvent.click(screen.getByText('List as duplicates again'));
  await waitFor(() => expect(marked.size).toBe(0));
  fireEvent.click(await screen.findByText('Marked as not duplicates: 0'));
  await screen.findByText(/^2 groups of nodes/);
});

it('hands over what this browser had kept, once', async () => {
  localStorage.setItem(OLD, JSON.stringify([`${id('a')}-${id('b')}`, `${id('c')}-${id('x')}`]));
  await carryOverKept();
  expect([...marked]).toEqual([`${id('a')},${id('b')}`]);
  expect(localStorage.getItem(OLD)).toBeNull();
  calls = [];
  await carryOverKept();
  expect(calls).toEqual([]);
});

it('keeps what the Engine could not be asked about for the next time', async () => {
  localStorage.setItem(OLD, JSON.stringify([`${id('a')}-${id('b')}`]));
  // Out of reach, or an answer that doesn't say the nodes are gone.
  for (const failure of [new Error('offline'), new ToolError('INTERNAL_ERROR', 'Busy'), new ToolError('NO_ANSWER', 'Nothing')]) {
    vi.mocked(engine.run).mockRejectedValue(failure);
    await carryOverKept();
    expect(JSON.parse(localStorage.getItem(OLD)!)).toEqual([`${id('a')}-${id('b')}`]);
  }
});

const replies = (reply: object) => vi.spyOn(engine, 'call').mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify(reply) }] });

it('says on the card how many nodes a call would change, and lets it be answered without', async () => {
  const answer = vi.fn(), asked = replies({ ok: true, data: { would_update: 7, would_skip: 0, would_fail: 0 } });
  render(<WaitingCallRow call={{ id: 'c1', tool: 'update-node', args: { query: { types: ['task'] }, set_fields: { status: 'done' }, dry_run: false }, group: 'changes', answer }} />);
  fireEvent.click(screen.getByText('Allow'));
  expect(answer).toHaveBeenCalledWith(true);
  await screen.findByText('7 nodes would change.');
  // Asked as the chat: the Engine refuses a chat some things the owner may do.
  expect(asked.mock.calls).toEqual([[{ name: 'update-node', arguments: { query: { types: ['task'] }, set_fields: { status: 'done' }, dry_run: true }, _meta: { 'vault-engine/chat-model': 'web app chat' } }]]);
});

it('says when it could not be counted', async () => {
  replies({ ok: false, error: { code: 'NOT_FOUND', message: 'No such node' } });
  render(<WaitingCallRow call={{ id: 'c1', tool: 'delete-node', args: { title: 'Gone', confirm: true }, group: 'changes', answer: vi.fn() }} />);
  await screen.findByText('What it would change could not be counted: No such node');
});
