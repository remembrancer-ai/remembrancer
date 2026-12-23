import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** The single tool-call seam every surface injects (mirrors query-core's CallFn). */
export type CallFn = (tc: { name: string; arguments: Record<string, unknown> }) => Promise<CallToolResult>;

/** The Engine's MCP response envelope, as a client reads it. */
export interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; details?: unknown };
  warnings?: unknown[];
}

/** Parse the {ok,data,warnings} envelope out of a tool result's first text block. */
export function unwrapEnvelope<T>(result: CallToolResult): Envelope<T> {
  const first = result.content?.[0] as { type: string; text?: string } | undefined;
  if (typeof first?.text !== 'string') throw new Error('Tool result missing text content');
  return JSON.parse(first.text) as Envelope<T>;
}
