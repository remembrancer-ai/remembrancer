import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineTransportError } from '@vault/client-core';
import { errorText, readReply, Server, ToolError } from '../src/lib/server.js';

const text = (value: unknown, isError = false) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });
const thrown = (work: () => unknown): ToolError => { try { work(); } catch (error) { return error as ToolError; } throw new Error('did not throw'); };

describe('readReply', () => {
  it('reads the Engine\'s envelope and the Curator\'s bare answer', () => {
    expect(readReply(text({ ok: true, data: { a: 1 }, warnings: [{ code: 'W' }] }), 't')).toEqual({ data: { a: 1 }, warnings: [{ code: 'W' }] });
    expect(readReply(text({ queue: { depth: 0 } }), 't')).toEqual({ data: { queue: { depth: 0 } }, warnings: [] });
    // Some Curator answers say `ok` without a `data`: the whole answer is the data.
    expect(readReply(text({ ok: true, outcome: 'queued' }), 't').data).toEqual({ ok: true, outcome: 'queued' });
  });

  it('throws a refusal with its code and words, however it is written', () => {
    expect(thrown(() => readReply(text({ ok: false, error: { code: 'STALE_NODE', message: 'Changed since' } }), 't'))).toMatchObject({ code: 'STALE_NODE', message: 'Changed since' });
    expect(thrown(() => readReply(text('MCP error -32602: bad input', true), 't')).message).toContain('bad input');
    expect(thrown(() => readReply(text({ ok: false, error: 'No budget left' }), 't')).message).toBe('No budget left');
  });
});

describe('Server', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** An MCP server that forgets its session once `forget` is set. */
  function stub(): { calls: string[]; forget: () => void } {
    const calls: string[] = [];
    let session = 's1';
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const message = JSON.parse(String(init.body)) as { id?: number; method: string };
      const sent = new Headers(init.headers);
      expect(sent.get('x-remembrancer-app')).toBe('1');
      calls.push(message.method);
      if (message.method !== 'initialize' && sent.get('mcp-session-id') !== session) return new Response('{"error":"Session not found"}', { status: 404 });
      const result = message.method === 'tools/call' ? text({ ok: true, data: 'done' }) : {};
      return new Response(message.id === undefined ? null : JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { status: message.id === undefined ? 202 : 200, headers: { 'content-type': 'application/json', 'mcp-session-id': session } });
    });
    return { calls, forget: () => { session = 's2'; } };
  }

  it('opens one connection for calls made together', async () => {
    const { calls } = stub();
    const server = new Server('Engine', '/app/api/mcp');
    await Promise.all([server.run('a'), server.run('b')]);
    expect(calls.filter((method) => method === 'initialize')).toHaveLength(1);
  });

  it('signs on again when the server forgot the session, and makes the call once more', async () => {
    const { calls, forget } = stub();
    const server = new Server('Engine', '/app/api/mcp');
    await server.run('a');
    forget();
    expect((await server.run('b')).data).toBe('done');
    expect(calls).toEqual(['initialize', 'notifications/initialized', 'tools/call', 'tools/call', 'initialize', 'notifications/initialized', 'tools/call']);
  });

  it('never repeats a call whose answer was lost: the write may have been made', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const message = JSON.parse(String(init.body)) as { id?: number; method: string };
      if (message.method === 'tools/call') { calls++; throw new TypeError('connection lost'); }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }), { headers: { 'content-type': 'application/json' } });
    });
    await expect(new Server('Engine', '/x').run('update-node')).rejects.toBeInstanceOf(EngineTransportError);
    expect(calls).toBe(1);
  });
});

it('puts a failure in plain words', () => {
  expect(errorText(new EngineTransportError('x', { status: 502, detail: "The Curator can't be reached." }))).toBe("The Curator can't be reached.");
  expect(errorText(new EngineTransportError('x'))).toMatch(/Couldn't reach Remembrancer/);
  expect(errorText(new ToolError('X', 'Changed since'))).toBe('Changed since');
});
