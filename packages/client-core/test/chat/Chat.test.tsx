import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { VizClientProvider } from '@vault/viz-ui';

// jsdom doesn't implement scrollIntoView; Thread calls it on mount.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const stubCall = vi.fn(async () => ({ content: [{ type: 'text', text: '{"ok":true,"data":{"nodes":[],"total":0}}' }] }));

const sendMessage = vi.fn();
let mockState: Record<string, unknown> = { messages: [], status: 'ready', sendMessage, stop: vi.fn(), error: undefined };
vi.mock('@ai-sdk/react', () => ({ useChat: () => mockState }));
import { Chat } from '../../src/chat/Chat.js';

const tx = {} as never;
const searchNodes = async () => [];

describe('plugin Chat', () => {
  it('renders assistant markdown + a tool trace', () => {
    mockState = {
      messages: [
        { id: 'a', role: 'assistant', parts: [{ type: 'text', text: '# Hi\n\n- one' }] },
        { id: 'b', role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: 'query-nodes', toolCallId: 't1', state: 'output-available', input: {}, output: { ok: true } }] },
      ],
      status: 'ready', sendMessage: vi.fn(), stop: vi.fn(), error: undefined,
    };
    const { container } = render(<Chat transport={tx} searchNodes={searchNodes} />);
    expect(container.querySelector('.msg.assistant h1')?.textContent).toBe('Hi');
    expect(container.querySelector('.msg.assistant li')?.textContent).toBe('one');
    expect(container.querySelector('.steps .st-line')?.textContent).toBe('Searched your notes');
  });

  it('shows the thinking indicator while submitted, not when ready', () => {
    mockState = { messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], status: 'submitted', sendMessage: vi.fn(), stop: vi.fn(), error: undefined };
    const { container, rerender } = render(<Chat transport={tx} searchNodes={searchNodes} />);
    expect(container.querySelector('.vc-thinking')).not.toBeNull();
    mockState = { ...mockState, status: 'ready' };
    rerender(<Chat transport={tx} searchNodes={searchNodes} />);
    expect(container.querySelector('.vc-thinking')).toBeNull();
  });
});

describe('Chat', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('renders assistant text and a tool-trace', () => {
    mockState = {
      messages: [
        { id: 'a', role: 'assistant', parts: [
          { type: 'text', text: 'Hello there' },
          { type: 'dynamic-tool', toolName: 'query-nodes', toolCallId: 't1', state: 'output-available', input: { types: ['task'] }, output: { ok: true } },
        ] },
      ],
      status: 'ready', sendMessage, stop: vi.fn(), error: undefined,
    };
    render(<Chat transport={{} as never} searchNodes={searchNodes} />);
    expect(screen.getByText('Hello there')).toBeTruthy();
    expect(screen.getByText('Searched your notes')).toBeTruthy();
  });

  it('renders a VizCard for a data-viz part', () => {
    mockState = {
      messages: [
        { id: 'a', role: 'assistant', parts: [
          { type: 'data-viz', id: 't1', data: { toolCallId: 't1', collapsed: true, spec: { kind: 'table', title: 'Tasks', query: { types: ['task'] }, display_fields: ['status'] } } },
        ] },
      ],
      status: 'ready', sendMessage, stop: vi.fn(), error: undefined,
    };
    const { container } = render(
      <VizClientProvider call={stubCall as never}>
        <Chat transport={{} as never} searchNodes={searchNodes} />
      </VizClientProvider>,
    );
    // VizCard's root is `.viz`; its header always renders the spec title (`.q`),
    // even collapsed and before the async query resolves.
    expect(container.querySelector('.viz')).toBeTruthy();
    expect(screen.getByText('Tasks')).toBeTruthy();
  });

  it('draws one card when the model searches, then presents the result', () => {
    const viz = (id: string, title: string, collapsed: boolean) => ({ type: 'data-viz', id, data: { toolCallId: id, ...(collapsed ? { collapsed } : {}), spec: { kind: 'table', title, query: { types: ['task'] }, display_fields: ['status'] } } });
    mockState = {
      messages: [{ id: 'a', role: 'assistant', parts: [viz('t1', 'task', true), viz('t2', 'task', true), viz('t3', 'Next due', false)] }],
      status: 'ready', sendMessage, stop: vi.fn(), error: undefined,
    };
    const { container } = render(
      <VizClientProvider call={stubCall as never}>
        <Chat transport={{} as never} searchNodes={searchNodes} />
      </VizClientProvider>,
    );
    expect(container.querySelectorAll('.viz')).toHaveLength(1);
    expect(screen.getByText('Next due')).toBeTruthy();
  });

  it('sends a message on Send click', () => {
    mockState = { messages: [], status: 'ready', sendMessage, stop: vi.fn(), error: undefined };
    const { container } = render(<Chat transport={{} as never} searchNodes={searchNodes} />);
    fireEvent.change(screen.getByPlaceholderText('Ask about your vault…'), { target: { value: 'find my tasks' } });
    fireEvent.click(container.querySelector('.composer .send')!);
    expect(sendMessage).toHaveBeenCalledWith({ text: 'find my tasks' });
  });

  it('calls onPinToBoard with the card spec when the pin affordance is clicked', () => {
    const spec = { kind: 'table' as const, title: 'My Tasks', query: { types: ['task'] }, display_fields: ['status'] };
    mockState = {
      messages: [
        { id: 'a', role: 'assistant', parts: [
          { type: 'data-viz', id: 't1', data: { toolCallId: 't1', collapsed: false, spec } },
        ] },
      ],
      status: 'ready', sendMessage, stop: vi.fn(), error: undefined,
    };
    const onPinToBoard = vi.fn();
    render(
      <VizClientProvider call={stubCall as never}>
        <Chat transport={{} as never} onPinToBoard={onPinToBoard} searchNodes={searchNodes} />
      </VizClientProvider>,
    );
    fireEvent.click(screen.getByText('pin'));
    expect(onPinToBoard).toHaveBeenCalledWith(spec);
  });
});

describe("the model's steps, on one line", () => {
  const user = { id: 'u', role: 'user', parts: [{ type: 'text', text: 'find my tasks' }] };
  const start = { type: 'step-start' };
  const thinking = { type: 'reasoning', text: '**Searching**\n\nLooking for open tasks.', state: 'streaming' };
  const thought = { ...thinking, state: 'done' };
  const search = { type: 'dynamic-tool', toolName: 'query-nodes', toolCallId: 't1', state: 'output-available', input: {}, output: { ok: true } };
  const searching = { ...search, state: 'input-available', output: undefined };
  const card = { type: 'data-viz', id: 't2', data: { toolCallId: 't2', spec: { kind: 'table', title: 'Tasks', query: { types: ['task'] }, display_fields: [] } } };
  const text = (words: string) => ({ type: 'text', text: words, state: 'streaming' });
  const state = (parts: unknown[], status: string) => ({
    messages: [user, { id: 'a', role: 'assistant', parts }], status, sendMessage, setMessages: vi.fn(), stop: vi.fn(), error: undefined,
  });
  const chat = () => <VizClientProvider call={stubCall as never}><Chat transport={tx} searchNodes={searchNodes} /></VizClientProvider>;
  /** Every line that says what the model does or did, in the order shown. */
  const lines = (c: HTMLElement) => [...c.querySelectorAll('.st-line, .vc-thinking')].map((el) => el.textContent!.trim());

  it('says one thing at a time while it works, then what it did', () => {
    mockState = state([start, { ...thinking, text: '' }], 'streaming');
    const { container, rerender } = render(chat());
    const now = (parts: unknown[], status = 'streaming') => { mockState = state(parts, status); rerender(chat()); return lines(container); };
    expect(lines(container)).toEqual(['Thinking…']); // empty reasoning is no step yet, and the pane isn't blank (#400)
    expect(now([start, thinking])).toEqual(['Thinking…']);
    expect(now([start, thought, searching])).toEqual(['Searching your notes…']);
    expect(now([start, thought, search])).toEqual(['Thinking…']);
    expect(now([start, thought, search, start, thought, text('You have 3.')])).toEqual(['Searched your notes']);
    expect(now([start, thought, search, start, thought, text('You have 3.')], 'ready')).toEqual(['Searched your notes']);
    expect(container.querySelector('.st-body')).toBeNull();
    expect(container.querySelector('.spin')).toBeNull();
  });

  it('says below the answer so far when it goes back to work, and still keeps one line of steps', () => {
    mockState = state([start, thought, search, card, start, thinking], 'streaming');
    const { container, rerender } = render(chat());
    expect(lines(container)).toEqual(['Searched your notes', 'Thinking…']);
    mockState = state([start, thought, search, card, start, thought, text('Let me narrow it.'), { ...searching, toolCallId: 't3' }], 'streaming');
    rerender(chat());
    expect(lines(container)).toEqual(['Searched your notes, 2 steps', 'Searching your notes…']);
  });

  it('a call that a stopped turn left without a result shows as interrupted', () => {
    mockState = state([start, searching], 'ready');
    const { container } = render(chat());
    fireEvent.click(container.querySelector('.st-head')!);
    expect(container.querySelector('.tc-status')?.textContent).toBe('Interrupted');
  });

  it("each answer has its own line, and one with nothing to show has none", () => {
    mockState = {
      messages: [
        user,
        { id: 'a1', role: 'assistant', parts: [thought, text('Done.')] },
        { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'and now?' }] },
        { id: 'a2', role: 'assistant', parts: [{ type: 'reasoning', text: '' }, text('Still done.')] },
      ],
      status: 'ready', sendMessage, stop: vi.fn(), error: undefined,
    };
    const { container } = render(chat());
    expect(lines(container)).toEqual(['Thought about it']);
  });
});
