// What the chat pane is given by its host, with one made-up conversation and no model behind it.
import type { ChatPane } from '@vault/client-core/chat';
import { LONG, MESSAGES, WORD } from './made-up.js';

const at = { created_at: '2026-12-20T09:00:00Z', updated_at: '2026-12-20T09:00:00Z', archived: 0 };
const conversations = [{ id: 'c1', title: LONG, ...at }, { id: 'c2', title: WORD, ...at }];
const model = { title: 'A model with quite a long name of its own', provider: 'fireworks', model: 'accounts/fireworks/models/test', enabled: true };
const board = { list: [], get: null, save: { id: 'b1' }, remove: true, linkToDoc: true, unlinkFromDoc: true, listForDoc: [] };
export const chatProps = {
  notify: () => {}, transport: {},
  client: {
    list: async () => conversations, get: async (id: string) => ({ conversation: conversations.find((one) => one.id === id), messages: MESSAGES, linked_docs: [] }),
    save: async () => {}, setState: async () => true, linkToDoc: async () => true, unlinkFromDoc: async () => true, listForDoc: async () => conversations.slice(0, 1), archive: async () => true, unarchive: async () => true, remove: async () => true,
  },
  docScope: { current: async () => 'long', currentKey: () => `Notes/${LONG}.md`, subscribe: () => () => {} },
  boardClient: Object.fromEntries(Object.entries(board).map(([name, answer]) => [name, async () => answer])),
  contextHolder: { docEnabled: true }, newBoardName: () => 'Board', searchNodes: async () => [], resolveNodes: async (ids: string[]) => ids.map((id) => ({ id, title: id, type: '' })),
  settingsClient: { effective: async () => ({ settings: { defaultModel: `[[${model.title}]]`, maxSteps: 6 }, catalog: [model] }), resolvedDefault: async () => model },
  keys: { fireworks: 'none', anthropic: '' }, onModelRefChange: () => {}, generateTitle: async () => true,
} as unknown as Parameters<typeof ChatPane>[0];
