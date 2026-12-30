import { AsyncLocalStorage } from 'node:async_hooks';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { oauthClientLabel, toolCaller, type ToolCaller } from '../auth/client-label.js';
import { isServiceClientId, SERVICE_CLIENT_ID_PREFIX } from '../auth/service-client.js';

/**
 * Who made each change (#940): the undo record keeps the caller of the tool call that started it.
 * About twenty places start one, so the caller is held for the length of the call instead of being
 * handed down to each.
 */
const calling = new AsyncLocalStorage<string>();

/** Who the current tool call comes from, or null outside one: the Engine's own work, or a test. */
export function madeBy(): string | null {
  return calling.getStore() ?? null;
}

/**
 * The caller in words. A signed-in client is named by its token (`client 1a2b3c4d "Claude"`), whatever
 * it says of itself. A chat of ours goes by its own name ("Obsidian chat"), and the suite's own
 * tokens by what they are for.
 */
export function callerInWords({ clientId, chatModel }: ToolCaller, label: (clientId: string) => string): string {
  if (clientId !== undefined && !isServiceClientId(clientId)) return label(clientId);
  if (chatModel !== undefined) return chatModel;
  if (clientId === undefined) return 'a local client';
  // The names are the owner's own (`issue-service-token --name`), so the usual ones are recognized by a part.
  const name = clientId.slice(SERVICE_CLIENT_ID_PREFIX.length);
  return name === 'web-app' ? 'web app' : /curator/i.test(name) ? 'Curator' : /obsidian/i.test(name) ? 'Obsidian' : name;
}

/** Runs `register`, with every tool it registers called under its caller's name. */
export function recordCallers(server: McpServer, db: Database.Database, register: () => void): void {
  const { tool, registerTool } = server;
  const named = (method: (...args: unknown[]) => unknown) => (...args: unknown[]): unknown => {
    const run = args.at(-1);
    if (typeof run !== 'function') return method.apply(server, args);
    // A tool's function gets the call's `extra` last, with its arguments before it when it takes any.
    const call = (...given: unknown[]): unknown =>
      calling.run(callerInWords(toolCaller(given.at(-1) as Parameters<typeof toolCaller>[0]), id => oauthClientLabel(db, id)), () => (run as (...given: unknown[]) => unknown)(...given));
    return method.apply(server, [...args.slice(0, -1), call]);
  };
  server.tool = named(tool as (...args: unknown[]) => unknown) as McpServer['tool'];
  server.registerTool = named(registerTool as (...args: unknown[]) => unknown) as McpServer['registerTool'];
  try {
    register();
  } finally {
    server.tool = tool;
    server.registerTool = registerTool;
  }
}
