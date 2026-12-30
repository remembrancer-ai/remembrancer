import { beforeEach, expect, it } from 'vitest';
import { askOwner, callInWords, currentPermissions, dryRunOf, reachInWords, setPermission } from '../src/lib/chat.js';
import { conversationText } from '../src/lib/conversation-text.js';

const call = { id: 'c1', tool: 'update-node', args: {}, group: 'changes' as const };

beforeEach(() => localStorage.clear());

it('asks before changes until told otherwise, and remembers', () => {
  expect(currentPermissions()).toEqual({ changes: 'ask', curator: 'ask', web: 'on' });
  setPermission('changes', 'off');
  expect(currentPermissions().changes).toBe('off');
  expect(JSON.parse(localStorage.getItem('remembrancer.chat-permissions')!)).toMatchObject({ changes: 'off', web: 'on' });
});

it('takes stopping the turn as a no', async () => {
  const turn = new AbortController();
  const answer = askOwner(call, turn.signal);
  turn.abort();
  expect(await answer).toBe(false);
  expect(await askOwner(call, turn.signal)).toBe(false);
});

it('says what a call would do', () => {
  expect(callInWords('update-node', { node_id: 'x', set_fields: { status: 'done', due: null }, append_body: 'x' }, 'Plan')).toBe('Change the node “Plan”: set status to done, clear due, add to its text');
  expect(callInWords('create-node', { title: 'Acme' })).toBe('Create the node “Acme”');
  expect(callInWords('update-node', { query: { types: ['task'] }, set_fields: { status: 'done' } })).toBe('Change every node that matches a query');
  expect(callInWords('update-schema', { name: 'task' })).toBe('update-schema “task”');
});

it('counts only what can touch many nodes, and only by a dry run', () => {
  expect(dryRunOf('update-node', { query: { types: ['task'] }, dry_run: false })).toEqual({ query: { types: ['task'] }, dry_run: true });
  expect(dryRunOf('delete-node', { node_id: 'x', confirm: true })).toEqual({ node_id: 'x', confirm: true, dry_run: true });
  for (const [tool, args] of [['update-node', { node_id: 'x' }], ['create-node', { title: 'x' }], ['update-settings', {}]] as const) expect(dryRunOf(tool, args)).toBeNull();
});

it('says how far a call goes', () => {
  const bulk = { query: {}, dry_run: false };
  expect(reachInWords('update-node', bulk, { would_update: 1, would_skip: 0, would_fail: 0 })).toBe('1 node would change.');
  expect(reachInWords('update-node', bulk, { would_update: 12, would_skip: 3, would_fail: 1 })).toBe('12 nodes would change. 3 nodes already are that way. 1 node would be refused.');
  expect(reachInWords('batch-mutate', {}, { would_apply: [{ op: 'create', node_id: 'a' }, { op: 'update', node_id: 'b' }, { op: 'update', node_id: 'b' }, { op: 'update', node_id: 'c' }] })).toBe('It would create 1 node, change 2 nodes.');
  expect(reachInWords('batch-mutate', {}, { would_apply: [], message: 'No node “Acme”.' })).toBe('It would be refused, and nothing would change: No node “Acme”.');
  expect(reachInWords('delete-node', { confirm: true }, { unresolved_reference_count: 2 })).toBe('2 links to it would stop working.');
  expect(reachInWords('merge-nodes', { dry_run: false }, { kept: { title: 'Acme' }, merged: [{ title: 'Acme 1' }], links: { notes: 4 } })).toBe('“Acme 1” would go into “Acme” and be removed. Links in 4 other nodes would follow.');
});

it('says when a call would change nothing yet, since these preview unless told otherwise', () => {
  const preview = /^This call is only a preview, so nothing changes yet\. /;
  expect(reachInWords('update-node', { query: {} }, { would_update: 2 })).toMatch(preview);
  expect(reachInWords('merge-nodes', {}, { kept: { title: 'A' }, merged: [] })).toMatch(preview);
  expect(reachInWords('delete-node', { dry_run: false }, {})).toMatch(preview);
  expect(reachInWords('batch-mutate', {}, { would_apply: [] })).toBe('It would change nothing.');
});

it('writes a conversation as a note, without its tool calls', () => {
  expect(conversationText([
    { id: '1', role: 'user', parts: [{ type: 'text', text: 'Are we ready?\nReally?' }] },
    { id: '2', role: 'assistant', parts: [{ type: 'reasoning', text: 'hm' }, { type: 'dynamic-tool', toolName: 'get-node' }, { type: 'text', text: '## Not yet\nTwo tasks are open.' }] },
    { id: '3', role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: 'get-node' }] },
  ] as never)).toBe('> Are we ready?\n> Really?\n\n## Not yet\nTwo tasks are open.');
});
