import { describe, expect, it } from 'vitest';
import { connectEngine, EngineTransportError, type HttpPost } from '../src/index.js';

const reply = (id: number, result: unknown) => ({ status: 200, headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 's1' }, text: `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n` });

describe('connectEngine', () => {
  it('names the client the host gives, and sends no bearer header without a token', async () => {
    const sent: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const post: HttpPost = async ({ headers, body }) => {
      const message = JSON.parse(body) as { id?: number };
      sent.push({ headers, body: message as Record<string, unknown> });
      return message.id === undefined ? { status: 202, headers: {}, text: '' } : reply(message.id, { tools: [{ name: 'a' }] });
    };
    const connection = await connectEngine('/app/api/mcp', '', post, { name: 'web', version: '1' });
    expect((sent[0]!.body.params as { clientInfo: unknown }).clientInfo).toEqual({ name: 'web', version: '1' });
    expect(sent[0]!.headers.Authorization).toBeUndefined();
    expect((await connection.listTools())[0]!.name).toBe('a');
    expect(sent.at(-1)!.headers['mcp-session-id']).toBe('s1');
  });

  it('gives the status and the plain words of whatever refused, a relay included', async () => {
    const refusing = (status: number, text: string) =>
      connectEngine('/x', '', async () => ({ status, headers: { 'content-type': 'application/json' }, text }), { name: 'web', version: '1' }).catch((error: unknown) => error as EngineTransportError);
    const relayed = await refusing(502, '{"error":"The Curator can\'t be reached."}') as EngineTransportError;
    expect(relayed).toBeInstanceOf(EngineTransportError);
    expect([relayed.status, relayed.detail]).toEqual([502, "The Curator can't be reached."]);
    const rpc = await refusing(400, '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Bad session"}}') as EngineTransportError;
    expect([rpc.status, rpc.detail]).toEqual([400, 'Bad session']);
  });
});
