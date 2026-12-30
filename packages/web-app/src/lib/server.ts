import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { connectEngine, EngineTransportError, type EngineConnection, type McpToolInfo, type MetaCallFn } from '@vault/client-core';
import { API, postOverFetch } from './http.js';

const CLIENT_INFO = { name: 'remembrancer-web', version: '0.1.0' };

/** A tool's own refusal, with the code it gave. */
export class ToolError extends Error {
  override name = 'ToolError';
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

export interface ToolWarning { code?: string; severity?: string; message?: string; details?: unknown }
export interface ToolReply<T> { data: T; warnings: ToolWarning[] }

/**
 * One MCP server the app talks to. Connects on the first call. When the server forgot the session
 * (it restarted, or closed an idle one) it answers 404 without running the call, so the call is
 * made once more on a new session. Nothing else is ever repeated: a write whose answer was lost
 * may have been made.
 */
export class Server {
  private opening: Promise<EngineConnection> | null = null;

  constructor(readonly name: 'Engine' | 'Curator', private readonly url: string) {}

  private connection(): Promise<EngineConnection> {
    this.opening ??= connectEngine(this.url, '', postOverFetch, CLIENT_INFO).catch((error: unknown) => {
      this.opening = null;
      throw error;
    });
    return this.opening;
  }

  private async onSession<T>(use: (connection: EngineConnection) => Promise<T>): Promise<T> {
    const opening = this.connection();
    try {
      return await use(await opening);
    } catch (error) {
      if (!(error instanceof EngineTransportError) || error.status !== 404) throw error;
      if (this.opening === opening) this.opening = null;
      return use(await this.connection());
    }
  }

  /** Told of each call that was answered, whoever made it: a page, a board, a chat. */
  readonly answered = new Set<(tool: string, args: Record<string, unknown>) => void>();

  readonly call: MetaCallFn = async (call) => {
    const reply = await this.onSession((connection) => connection.call(call));
    for (const listener of [...this.answered]) listener(call.name, call.arguments ?? {});
    return reply;
  };

  listTools(): Promise<McpToolInfo[]> { return this.onSession((connection) => connection.listTools()); }

  /** Runs a tool and gives its data; a refusal is thrown as a ToolError. */
  async run<T>(name: string, args: object = {}): Promise<ToolReply<T>> {
    return readReply<T>(await this.call({ name, arguments: args as Record<string, unknown> }), name);
  }
}

/** The Engine answers in an envelope, `{ ok, data, warnings }`; the Curator with the data itself. */
export function readReply<T>(result: CallToolResult, name: string): ToolReply<T> {
  const text = (result.content?.[0] as { text?: unknown } | undefined)?.text;
  if (typeof text !== 'string') throw new ToolError('NO_ANSWER', `${name} gave no answer`);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch {
    if (result.isError) throw new ToolError('TOOL_ERROR', text);
    return { data: text as T, warnings: [] };
  }
  const reply = parsed as { ok?: unknown; data?: T; error?: unknown; warnings?: ToolWarning[]; message?: unknown };
  const refusal = reply?.error;
  if (result.isError || reply?.ok === false) {
    if (refusal !== null && typeof refusal === 'object') {
      const { code, message, details } = refusal as { code?: string; message?: string; details?: unknown };
      throw new ToolError(code ?? 'TOOL_ERROR', message ?? `${name} was refused`, details);
    }
    throw new ToolError('TOOL_ERROR', typeof refusal === 'string' ? refusal : typeof reply?.message === 'string' ? reply.message : text);
  }
  if (reply?.ok === true && 'data' in reply) return { data: reply.data as T, warnings: reply.warnings ?? [] };
  return { data: parsed as T, warnings: [] };
}

export const engine = new Server('Engine', `${API}/mcp`);
export const curator = new Server('Curator', `${API}/curator`);

/** An error as a sentence for the page. */
export function errorText(error: unknown): string {
  if (error instanceof EngineTransportError) {
    if (error.detail) return error.detail;
    if (error.status === undefined) return "Couldn't reach Remembrancer. Check that its service is running.";
    return `Remembrancer answered with an error (${error.status}).`;
  }
  return error instanceof Error ? error.message : String(error);
}
