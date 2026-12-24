import { it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// jsdom doesn't implement scrollIntoView; Thread calls it on mount.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

let mockState: { messages: unknown[]; status: string; sendMessage: () => void; regenerate: () => void; setMessages: (m: unknown[]) => void; stop: () => void; error?: { message: string } };
let lastUseChatArg: { id?: string; messages?: unknown[] } | undefined;
vi.mock('@ai-sdk/react', () => ({ useChat: (arg: unknown) => { lastUseChatArg = arg as never; return mockState; } }));
import { Chat } from '../../src/chat/Chat.js';
const tx = {} as never;
const searchNodes = async () => [];
beforeEach(() => { mockState = { messages: [], status: 'ready', sendMessage: vi.fn(), regenerate: vi.fn(), setMessages: vi.fn(), stop: vi.fn(), error: undefined }; lastUseChatArg = undefined; });

it('passes conversationId + initialMessages into useChat', () => {
  const init = [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }];
  render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" initialMessages={init as never} />);
  expect(lastUseChatArg?.id).toBe('c1');
  expect(lastUseChatArg?.messages).toEqual(init);
});

it('fires onSettled once when a turn completes (submitted → ready)', () => {
  const onSettled = vi.fn();
  mockState.status = 'submitted';
  const { rerender } = render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  expect(onSettled).not.toHaveBeenCalled();
  mockState = { ...mockState, status: 'ready', messages: [{ id: 'm', role: 'assistant', parts: [] }] };
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  expect(onSettled).toHaveBeenCalledTimes(1);
  expect(onSettled).toHaveBeenCalledWith(mockState.messages);
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />); // stays ready → no refire
  expect(onSettled).toHaveBeenCalledTimes(1);
});

it('on unmount mid-turn, stops the stream and persists the partial turn', () => {
  const onSettled = vi.fn();
  const stop = vi.fn();
  mockState = {
    ...mockState,
    status: 'streaming',
    stop,
    messages: [{ id: 'm', role: 'assistant', parts: [{ type: 'text', text: 'partial' }] }],
  };
  const { unmount } = render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  expect(onSettled).not.toHaveBeenCalled();
  unmount();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(onSettled).toHaveBeenCalledTimes(1);
  expect(onSettled).toHaveBeenCalledWith(mockState.messages);
});

it('on unmount when idle (no in-flight turn), does not persist or stop again', () => {
  const onSettled = vi.fn();
  const stop = vi.fn();
  mockState = { ...mockState, status: 'ready', stop, messages: [] };
  const { unmount } = render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  unmount();
  expect(stop).not.toHaveBeenCalled();
  expect(onSettled).not.toHaveBeenCalled();
});

const unfinishedTurn = () => [
  { id: 'u', role: 'user', parts: [{ type: 'text', text: 'build the wiki' }] },
  { id: 'a', role: 'assistant', parts: [
    { type: 'dynamic-tool', toolName: 'query-nodes', toolCallId: 'c0', state: 'output-available', input: {}, output: { ok: true } },
    { type: 'dynamic-tool', toolName: 'create-project-wiki', toolCallId: 'c1', state: 'input-available', input: { project: 'Atlas' } },
  ] },
];

it('a stopped turn saves its unfinished tool call as interrupted, and shows it so (#283)', () => {
  const onSettled = vi.fn();
  mockState = { ...mockState, status: 'streaming', messages: unfinishedTurn() };
  const { rerender, container } = render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  expect(container.textContent).toContain('Running “create project wiki”…');
  mockState = { ...mockState, status: 'ready' };
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  const saved = onSettled.mock.calls[0]![0] as Array<{ parts: Array<{ toolCallId?: string; state?: string; errorText?: string }> }>;
  const parts = saved[1]!.parts;
  expect(parts.find((p) => p.toolCallId === 'c0')?.state).toBe('output-available');
  expect(parts.find((p) => p.toolCallId === 'c1')).toMatchObject({ state: 'output-error', errorText: 'Interrupted: this tool call did not finish.' });
  expect(mockState.setMessages).toHaveBeenCalledWith(saved);
  // Even before useChat's state catches up, a settled message never shows as running.
  const rows = () => [...container.querySelectorAll('.tc-status')].map((row) => row.textContent);
  expect(container.textContent).not.toContain('Running');
  fireEvent.click(container.querySelector('.st-head')!);
  expect(rows()).toEqual(['Done', 'Interrupted']);
  // Once it does, the saved call reads the same, and the line says it did not finish.
  mockState = { ...mockState, messages: saved as never };
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  expect(rows()).toEqual(['Done', 'Interrupted']);
  expect(container.querySelector('.st-line')?.textContent).toBe('Searched your notes, 2 steps, 1 not finished');
});

it('a turn with no unfinished tool call is saved as is, without touching useChat state', () => {
  const onSettled = vi.fn();
  mockState = { ...mockState, status: 'streaming' };
  const { rerender } = render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  const messages = [{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'done' }] }];
  mockState = { ...mockState, status: 'ready', messages };
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  expect(onSettled).toHaveBeenCalledWith(messages);
  expect(mockState.setMessages).not.toHaveBeenCalled();
});

it('on unmount mid-turn, the saved turn marks its unfinished tool call interrupted', () => {
  const onSettled = vi.fn();
  mockState = { ...mockState, status: 'streaming', messages: unfinishedTurn() };
  const { unmount } = render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSettled={onSettled} />);
  unmount();
  const saved = onSettled.mock.calls[0]![0] as Array<{ parts: Array<{ toolCallId?: string; state?: string }> }>;
  expect(saved[1]!.parts.find((p) => p.toolCallId === 'c1')?.state).toBe('output-error');
});

const QUESTION = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'which tasks are due?' }] };

it('fires onSent once as a turn starts, with the question in it', () => {
  const onSent = vi.fn();
  const chat = <Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSent={onSent} />;
  const { rerender } = render(chat);
  expect(onSent).not.toHaveBeenCalled();
  mockState = { ...mockState, status: 'submitted', messages: [QUESTION] };
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSent={onSent} />);
  mockState = { ...mockState, status: 'streaming', messages: [QUESTION, { id: 'a', role: 'assistant', parts: [] }] };
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" onSent={onSent} />);
  expect(onSent.mock.calls).toEqual([[[QUESTION]]]);
});

it('offers to ask a question again when it has no answer', () => {
  mockState = { ...mockState, status: 'submitted', messages: [QUESTION] };
  const { rerender } = render(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" />);
  expect(screen.queryByRole('button', { name: 'Ask it again' })).toBeNull();
  mockState = { ...mockState, status: 'ready' };
  rerender(<Chat transport={tx} searchNodes={searchNodes} conversationId="c1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask it again' }));
  expect(mockState.regenerate).toHaveBeenCalledTimes(1);
});
