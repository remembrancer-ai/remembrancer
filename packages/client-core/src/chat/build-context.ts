import { assembleContext, boardProvider, docRefProvider, nodesProvider, type EngineCall } from '@vault/chat-core';
import type { ChatContextHolder } from './context-state.js';

/** System-context assembler for a chat pane: active-doc reference + board views +
 *  pinned nodes. Reads the mutable holder at send time so context always reflects "now".
 *  What the vault remembers goes beside each question instead (`ConversationMemories`). */
export function makeBuildContext(holder: ChatContextHolder, call: EngineCall): () => Promise<string> {
  return async () => {
    const assembled = await assembleContext([docRefProvider, boardProvider, nodesProvider], {
      call,
      manifest: { docPath: holder.docPath, docId: holder.docId, activeBoardId: holder.activeBoardId },
      state: { doc: holder.docEnabled, board: true, nodes: holder.nodes ?? [] },
      estimateTokens: (t) => Math.ceil(t.length / 3.7),
    });
    return assembled.text;
  };
}
