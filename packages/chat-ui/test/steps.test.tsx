import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { INTERRUPTED_TEXT, Steps, doingNow, isStep, stepsLine, type ChatUIPart } from '../src/index.js';

const thought = (text: string): ChatUIPart => ({ type: 'reasoning', text });
const call = (toolName: string, o: Record<string, unknown> = {}): ChatUIPart =>
  ({ type: 'dynamic-tool', toolName, toolCallId: toolName, state: 'output-available', input: {}, output: { ok: true }, ...o }) as ChatUIPart;
const refused = { output: { ok: false, error: { code: 'X' } } };
const head = (c: HTMLElement) => c.querySelector('.st-head')!;

describe('stepsLine', () => {
  it('says what was done in plain words, and how many steps it took', () => {
    expect(stepsLine([thought('Hm'), call('query-nodes')])).toBe('Searched your notes');
    expect(stepsLine([call('query-nodes'), call('present-viz')])).toBe('Searched your notes, 2 steps');
    expect(stepsLine([call('query-nodes'), call('traverse-nodes'), call('get-node'), call('get-node'), call('web-search')]))
      .toBe('Searched your notes, read 2 nodes and searched the web, 5 steps');
    expect(stepsLine([call('present-viz')])).toBe('Prepared a view');
    expect(stepsLine([thought('Hm')])).toBe('Thought about it');
  });

  it('names each change, once however it was made, and never one that was refused or only tried', () => {
    expect(stepsLine([call('update-node'), call('create-memory')])).toBe('Changed a node and saved a memory, 2 steps');
    expect(stepsLine([call('update-node'), call('batch-mutate')])).toBe('Changed a node, 2 steps');
    expect(stepsLine([call('query-nodes'), call('delete-node', refused)])).toBe('Searched your notes, 2 steps, 1 failed');
    expect(stepsLine([call('query-nodes', { state: 'output-error', output: undefined, errorText: 'boom' })])).toBe('Looked for an answer, 1 failed');
  });

  it("goes by the result for whether a call only previewed, not by what was asked", () => {
    const tried = 'Tried a change without making it';
    expect(stepsLine([call('update-node', { input: { query: {} }, output: { ok: true, data: { dry_run: true, matched: 3 } } })])).toBe(tried);
    expect(stepsLine([call('delete-node', { output: { ok: true, data: { preview: true } } })])).toBe(tried);
    expect(stepsLine([call('build-dossier', { output: { ok: true, dry_run: true } })])).toBe(tried);
    expect(stepsLine([call('create-memory', { input: { dry_run: true } })])).toBe('Saved a memory'); // it has no dry run
    expect(doingNow([call('update-node', { state: 'input-available', input: { dry_run: true }, output: undefined })])).toBe('Trying a change');
  });

  it('counts a call a stopped turn left behind as not finished, not as failed', () => {
    const stopped = { state: 'output-error', output: undefined, errorText: INTERRUPTED_TEXT };
    expect(stepsLine([call('query-nodes'), call('get-node', stopped)])).toBe('Searched your notes, 2 steps, 1 not finished');
    const { container } = render(<Steps steps={[call('get-node', stopped)]} settled />);
    fireEvent.click(head(container));
    expect(container.querySelector('.tc-status')?.textContent).toBe('Interrupted');
  });

  it('names a tool it has no words for by its own name, counted once', () => {
    expect(stepsLine([call('build-dossier'), call('build-dossier')])).toBe('Ran “build dossier”, 2 steps');
    expect(stepsLine([call('constructor')])).toBe('Ran “constructor”');
  });
});

describe('doingNow', () => {
  const running = { state: 'input-available', output: undefined };
  it('follows the last thing the model did', () => {
    expect(doingNow([])).toBe('Thinking');
    expect(doingNow([thought('Hm')])).toBe('Thinking');
    expect(doingNow([thought('Hm'), call('query-nodes', running)])).toBe('Searching your notes');
    expect(doingNow([call('query-nodes')])).toBe('Thinking');
    expect(doingNow([call('build-dossier', { state: 'input-streaming' })])).toBe('Running “build dossier”');
  });

  it('is nothing while the answer is written, until the model goes back to work', () => {
    expect(doingNow([call('query-nodes'), { type: 'text', text: 'Here' }])).toBeNull();
    expect(doingNow([call('query-nodes'), { type: 'text', text: ' ' }])).toBe('Thinking');
    expect(doingNow([{ type: 'text', text: 'Here' }, { type: 'step-start' }])).toBe('Thinking');
  });
});

describe('Steps', () => {
  const STEPS = [thought('**Finding the notes**\n\nLooking in [[Project Alpha]].'), call('query-nodes')];

  it('is one line until the reader opens it, then the thoughts and calls in order', () => {
    const { container } = render(<Steps steps={STEPS} settled />);
    expect(container.textContent).toBe('Searched your notes');
    expect(head(container).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(head(container));
    expect([...container.querySelector('.st-body')!.children].map((c) => c.className)).toEqual(['st-thought', 'toolcall']);
    expect(container.querySelector('.st-thought strong')?.textContent).toBe('Finding the notes');
    expect(container.querySelector('.tc-name')?.textContent).toBe('Search your notes');
    fireEvent.keyDown(head(container), { key: 'Enter' });
    expect(container.querySelector('.st-body')).toBeNull();
  });

  it('says what is happening while it happens, and stays as the reader left it', () => {
    const { container, rerender } = render(<Steps steps={[STEPS[0]!]} now="Thinking" />);
    expect(container.textContent).toBe('Thinking…');
    expect(container.querySelector('.spin')).not.toBeNull();
    fireEvent.click(head(container));
    rerender(<Steps steps={STEPS} now="Searching your notes" />);
    expect(head(container).textContent).toBe('Searching your notes…');
    expect(container.querySelectorAll('.st-body > *')).toHaveLength(2);
    rerender(<Steps steps={STEPS} settled />);
    expect(head(container).textContent).toBe('Searched your notes');
    expect(container.querySelector('.spin')).toBeNull();
    expect(container.querySelector('.st-body')).not.toBeNull();
  });

  it('opens a link in a thought through the host preview', () => {
    const onOpenPreview = vi.fn();
    const { container } = render(<Steps steps={STEPS} settled onOpenPreview={onOpenPreview} />);
    fireEvent.click(head(container));
    fireEvent.click(container.querySelector('.wl-ref')!);
    expect(onOpenPreview).toHaveBeenCalledWith({ title: 'Project Alpha' });
  });
});

describe('isStep', () => {
  it('is a tool call, or reasoning with something in it', () => {
    expect([call('query-nodes'), thought('Hm')].every(isStep)).toBe(true);
    expect([thought('  \n '), { type: 'reasoning' }, { type: 'text', text: 'Hi' }, { type: 'step-start' }, { type: 'data-viz' }].some(isStep)).toBe(false);
  });
});
