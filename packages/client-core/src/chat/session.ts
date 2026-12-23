import type { LanguageModel, UIMessage } from 'ai';
import { makeBoardClient } from '@vault/board-core';
import {
  CORE_TOOL_NAMES, createToolTiering, fetchQuestionMemories, providerAvailability, runTitleFlow, SYSTEM_PROMPT, TIERING_SYSTEM_NOTE, usageEventArgs, type ProviderKeys, type VizVaultNames,
} from '@vault/chat-core';
import { makeConversationClient } from '@vault/conversation-core';
import { makeClient } from '@vault/query-core';
import type { ModelCatalogEntry } from '@vault/settings-registry';
import { makeBuildContext } from './build-context.js';
import type { ChatContextHolder } from './context-state.js';
import { InProcessChatTransport, type TransportDeps } from './in-process-transport.js';
import { EngineSettingsClient } from './settings-client.js';
import { buildToolSet, engineCallFor, type ToolConnection } from './tools.js';
import { makeTurnResolver } from './turn-resolution.js';

export interface ChatHost {
  engine: ToolConnection;
  /** The Curator, when the host reaches one: its tools join the Engine's. */
  curator?: ToolConnection;
  /** The vault's own names, for present-viz's examples. */
  vault?: VizVaultNames;
  keys: ProviderKeys;
  /** A model that streams the way this host can. */
  makeModel: (entry: ModelCatalogEntry) => LanguageModel;
  /** The chat's name in the spend ledger, and what the Engine records as the editor of a memory its model changes. */
  service: 'chat-plugin' | 'chat-web';
  modelName: string;
  guardTools?: TransportDeps['guardTools'];
}

/**
 * Everything a chat pane works with, over one Engine: the model's tools, the turn each message runs,
 * the conversation store, titles and the spend ledger. `ChatPane` takes the answer as its props.
 */
export async function openChatSession(host: ChatHost) {
  const { engine, curator, keys, service } = host;
  const warn = (what: string) => (error: unknown): void => console.warn(`[chat] ${what}: ${error instanceof Error ? error.message : String(error)}`);
  const tools = await buildToolSet(engine, host.modelName, curator, host.vault);
  const queryClient = makeClient(engine.call);
  const settingsClient = new EngineSettingsClient(engine.call);
  await settingsClient.registerPromptDefaults();
  const resolver = makeTurnResolver({ settingsClient, keys, makeModel: host.makeModel });
  const contextHolder: ChatContextHolder = { activeBoardId: undefined, docEnabled: true };
  /** Spend goes to the ledger; a failed record never fails the turn it is about. */
  const recordUsage = (args: Record<string, unknown>): void => void engine.call({ name: 'record-usage', arguments: args }).catch(warn('usage not recorded'));
  const promptOr = (value: unknown, fallback: string): string => (typeof value === 'string' && value.trim() !== '' ? value : fallback);

  const transport = new InProcessChatTransport({
    service,
    system: SYSTEM_PROMPT,
    tiering: createToolTiering(tools, { core: CORE_TOOL_NAMES }),
    turn: resolver.turn,
    buildContext: makeBuildContext(contextHolder, engineCallFor(engine)),
    memoriesFor: (asked) => fetchQuestionMemories(engineCallFor(engine), {
      ...asked, ...(contextHolder.docEnabled && contextHolder.docId !== undefined ? { open_note: contextHolder.docId } : {}),
    }),
    ...(host.guardTools ? { guardTools: host.guardTools } : {}),
    prompts: async () => {
      const { settings } = await settingsClient.effective();
      return { system: promptOr(settings.chatSystemPrompt, SYSTEM_PROMPT), tieringNote: promptOr(settings.chatTieringNote, TIERING_SYSTEM_NOTE) };
    },
    onUsage: ({ entry, totalUsage, longestPromptTokens, conversationId, latencyMs, billing }) => {
      const args = usageEventArgs({ model: entry.model, provider: entry.provider, service, totalUsage, longestPromptTokens, conversationId, latencyMs, billing });
      if (args) recordUsage(args);
    },
  });

  return {
    client: makeConversationClient(engine.call),
    boardClient: makeBoardClient(engine.call),
    transport, contextHolder, settingsClient, keys,
    onModelRefChange: resolver.onModelRefChange,
    /** The '@' menu and the add-note picker: recent notes for no text. */
    async searchNodes(text: string): Promise<Array<{ id: string; title: string; type?: string }>> {
      const env = await queryClient.queryNodes(text.trim()
        ? { title_contains: text, select: ['id', 'title', 'types'], limit: 8 }
        : { select: ['id', 'title', 'types'], limit: 8, sort_by: 'file_mtime', sort_order: 'desc' });
      return env.ok ? (env.data?.nodes ?? []).map((node) => ({ id: node.id, title: node.title ?? node.id, type: node.types?.[0] })) : [];
    },
    /** Titles for a saved conversation's note chips; one that can't be read shows its id. */
    async resolveNodes(ids: string[]): Promise<Array<{ id: string; title: string; type: string }>> {
      if (ids.length === 0) return [];
      const env = await queryClient.queryNodes({ node_ids: ids, select: ['id', 'title', 'types'], limit: ids.length }).catch(() => null);
      const found = new Map((env?.ok ? env.data?.nodes ?? [] : []).map((node) => [node.id, node]));
      return ids.map((id) => ({ id, title: found.get(id)?.title ?? id, type: found.get(id)?.types?.[0] ?? '' }));
    },
    /** A title from the small model Settings/Chat.md names; whether one was saved. */
    async generateTitle(options: { conversationId: string; messages: UIMessage[]; fallbackTitle: string | null; saveTitle: (title: string) => Promise<void> }): Promise<boolean> {
      const { settings, catalog } = await settingsClient.effective();
      return runTitleFlow({
        ...options, titleModelRef: settings.titleModel, catalog, availability: providerAvailability(keys), makeModel: host.makeModel, service, recordUsage,
        log: (message) => console.warn(`[chat] ${message}`),
      });
    },
  };
}

export type ChatSession = Awaited<ReturnType<typeof openChatSession>>;
