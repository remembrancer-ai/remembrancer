import { wrapEngineTools, mergeToolSets, createPresentVizTool, CHAT_MODEL_META_KEY, type EngineCall, type ToolCallResultLike, type VizVaultNames } from '@vault/chat-core';
import type { ToolSet } from 'ai';
import type { EngineConnection } from '../mcp-connection.js';

/** What a tool set needs of a connection. */
export type ToolConnection = Pick<EngineConnection, 'call' | 'listTools'>;

/** Adapt the Phase-1 CallFn to chat-core's EngineCall shape. For calls a host's own code makes. */
export function engineCallFor(conn: ToolConnection): EngineCall {
  return (name, args) => conn.call({ name, arguments: args }) as Promise<ToolCallResultLike>;
}

/**
 * The call the chat model's tools go through. It marks each call as the model's, so the
 * Engine applies its chat-client rules: a host's own sign-in is trusted, and without the mark
 * the Engine could not tell the model's calls from the host's. `name` is what the Engine
 * records as the editor of a memory the model changes.
 */
export function chatModelCallFor(conn: ToolConnection, name: string): EngineCall {
  return (tool, args) =>
    conn.call({ name: tool, arguments: args, _meta: { [CHAT_MODEL_META_KEY]: name } }) as Promise<ToolCallResultLike>;
}

/**
 * Build the AI-SDK ToolSet: the engine's full tool list (read + write), the
 * curator's tools when a curator connection is supplied, and the local
 * present-viz tool. Engine wins any name collision (mergeToolSets, first-wins). `vault` (the vault
 * map's names) shapes present-viz's examples and default grouping field; absent, today's names.
 */
export async function buildToolSet(
  engineConn: ToolConnection,
  modelName: string,
  curatorConn?: ToolConnection,
  vault?: VizVaultNames,
): Promise<ToolSet> {
  // Every tool in this set is called by the model, so every Engine call is marked as the model's.
  const engineCall = chatModelCallFor(engineConn, modelName);
  const engineTools = await engineConn.listTools();

  let curatorSet: ToolSet = {};
  if (curatorConn) {
    try {
      const curatorTools = await curatorConn.listTools();
      curatorSet = wrapEngineTools(curatorTools, engineCallFor(curatorConn));
    } catch (err) {
      // Curator reachable for the handshake but tools/list failed (e.g. missing
      // scope, or it died mid-open) — degrade to engine-only, never break chat.
      console.warn(`[chat] curator tools unavailable, continuing engine-only: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // engine first (wins name collisions), then curator, then the local present-viz
  // tool — present-viz is intentionally lowest precedence.
  return mergeToolSets(
    wrapEngineTools(engineTools, engineCall),
    curatorSet,
    { 'present-viz': createPresentVizTool(engineCall, vault) },
  );
}
