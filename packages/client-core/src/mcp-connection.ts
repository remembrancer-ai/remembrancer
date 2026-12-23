import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CallFn } from './envelope.js';

const PROTOCOL_VERSION = '2025-06-18';

/** Pure: the auth headers for a bearer token (empty token -> no header). */
export function bearerHeaders(token: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** A tool call that may carry MCP request metadata (`_meta`) beside its arguments. */
export type MetaCallFn = (tc: Parameters<CallFn>[0] & { _meta?: Record<string, unknown> }) => ReturnType<CallFn>;

/** A tool as the server lists it; what `@vault/chat-core` wraps for a model. */
export interface McpToolInfo {
  name: string;
  description: string | undefined;
  inputSchema: Record<string, unknown>;
}

export interface EngineConnection {
  call: MetaCallFn;
  listTools: () => Promise<McpToolInfo[]>;
  close: () => Promise<void>;
}

/** Network/HTTP failure, distinct from a tool envelope or JSON-RPC error. */
export class EngineTransportError extends Error {
  override name = 'EngineTransportError';
  /** The HTTP status, when the server answered at all. */
  readonly status: number | undefined;
  /** What the server said, without the request around it. */
  readonly detail: string | undefined;

  constructor(message: string, options?: ErrorOptions & { status?: number; detail?: string }) {
    super(message, options);
    this.status = options?.status;
    this.detail = options?.detail;
  }
}

interface JsonRpcReply {
  id?: number | string | null;
  result?: Record<string, unknown>;
  /** A JSON-RPC error, or the plain text a relay or proxy in front of the server answered with. */
  error?: { code: number; message: string } | string;
}

/**
 * Pure: extract JSON-RPC messages from an MCP StreamableHTTP POST response body.
 * The engine replies with a *finite* `text/event-stream` (one `data:` line per
 * message, then the connection closes) — or a plain JSON body. We never need the
 * persistent server→client SSE stream, so a buffered body is sufficient.
 */
export function parseMcpBody(text: string, contentType: string | null): JsonRpcReply[] {
  if (!text || !text.trim()) return [];
  if (contentType && contentType.includes('text/event-stream')) {
    const out: JsonRpcReply[] = [];
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('\n');
      if (data) {
        try { out.push(JSON.parse(data) as JsonRpcReply); } catch { /* skip SSE comments / keep-alives */ }
      }
    }
    return out;
  }
  try { return [JSON.parse(text) as JsonRpcReply]; } catch { return []; }
}

export interface HttpResponse { status: number; headers: Record<string, string>; text: string; }
export type HttpPost = (req: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<HttpResponse>;

/** The client name and version sent at the handshake. */
export interface McpClientInfo { name: string; version: string; }

/**
 * Connect to an MCP endpoint and return a CallFn + listTools + close().
 *
 * Drives MCP Streamable HTTP by hand instead of through the SDK's
 * `StreamableHTTPClientTransport`: each message is one POST whose finite body is parsed, and the
 * persistent server-to-client stream, which request/response tool calls don't need, is never
 * opened. That stream stalls in Obsidian's renderer, and in a browser it holds one of the few
 * connections a page may have open. The host supplies `post`: Obsidian's `requestUrl`, or `fetch`.
 */
export async function connectEngine(
  engineUrl: string,
  token: string,
  post: HttpPost,
  clientInfo: McpClientInfo,
): Promise<EngineConnection> {
  let sessionId: string | undefined;
  let nextId = 1;

  const send = async (message: Record<string, unknown>): Promise<JsonRpcReply[]> => {
    const headers: Record<string, string> = {
      ...bearerHeaders(token),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    };
    let res: HttpResponse;
    try {
      res = await post({ url: engineUrl, method: 'POST', headers, body: JSON.stringify(message) });
    } catch (error) {
      throw new EngineTransportError('Engine transport request failed', { cause: error });
    }
    const sid = res.headers['mcp-session-id'] ?? res.headers['Mcp-Session-Id'];
    if (sid) sessionId = sid;
    const contentType = res.headers['content-type'] ?? res.headers['Content-Type'] ?? null;
    const replies = parseMcpBody(res.text, contentType);
    if (res.status >= 400) {
      const failure = replies.find((m) => m.error)?.error;
      const errMsg = typeof failure === 'string' ? failure : failure?.message;
      throw new EngineTransportError(`engine ${String(message.method)}: HTTP ${res.status}${errMsg ? ` — ${errMsg}` : ''}`, { status: res.status, ...(errMsg ? { detail: errMsg } : {}) });
    }
    return replies;
  };

  const rpc = async (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const id = nextId++;
    const replies = await send({ jsonrpc: '2.0', id, method, params });
    const reply = replies.find((m) => m.id === id) ?? replies.find((m) => m.result !== undefined || m.error);
    if (reply?.error) throw new Error(`engine ${method}: ${typeof reply.error === 'string' ? reply.error : reply.error.message}`);
    return reply?.result ?? {};
  };

  // Handshake: initialize, then the required initialized notification (no reply).
  await rpc('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo });
  await send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  const call: MetaCallFn = async (tc) =>
    (await rpc('tools/call', {
      name: tc.name, arguments: tc.arguments ?? {}, ...(tc._meta ? { _meta: tc._meta } : {}),
    })) as unknown as CallToolResult;

  const listTools = async (): Promise<McpToolInfo[]> => {
    const result = await rpc('tools/list', {});
    const tools = (result.tools ?? []) as Array<{ name: string; description?: string; inputSchema?: unknown }>;
    return tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as Record<string, unknown>,
    }));
  };

  const close = async (): Promise<void> => {
    if (!sessionId) return;
    try {
      await post({
        url: engineUrl,
        method: 'DELETE',
        headers: { ...bearerHeaders(token), 'mcp-session-id': sessionId },
        body: '',
      });
    } catch { /* best-effort session teardown */ }
  };

  return { call, listTools, close };
}
