import { ItemView, Notice, type WorkspaceLeaf } from 'obsidian';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatPane, openChatSession } from '@vault/client-core/chat';
import { makeClient } from '@vault/query-core';
import { TaskChipLinks, TaskChipProvider, type PreviewRef } from '@vault/viz-ui';
import { VaultVizProvider } from '../view/vault-viz-provider.js';
import { connectEngine, type EngineConnection } from '../engine/transport.js';
import { makeRelayModel } from '../llm/relay-model.js';
import { CHAT_MODEL_NAME } from './model-name.js';
import { connectionVaultMap } from '../engine/vault-map.js';
import { makeDocScope } from '../engine/doc-scope.js';
import { hasProviderKey, providerKeys } from '../settings.js';
import { engineNoteWriter } from '../chips/engine-write.js';
import type VaultEnginePlugin from '../main.js';

export const VIEW_TYPE_CHAT = 'vault-chat-view';

export class ChatView extends ItemView {
  private root: Root | null = null;
  private conn: EngineConnection | null = null;
  private curatorConn: EngineConnection | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: VaultEnginePlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_CHAT;
  }
  getDisplayText(): string {
    return 'Vault Chat';
  }
  getIcon(): string {
    return 'message-square';
  }

  async onOpen(): Promise<void> {
    this.root = createRoot(this.contentEl);
    if (!hasProviderKey(this.plugin.settings)) {
      this.root.render(
        createElement('div', { className: 'vc-error', role: 'alert' }, 'Set a model provider API key (Fireworks, Anthropic, OpenRouter or OpenAI) in Remembrancer settings to use chat.'),
      );
      return;
    }
    try {
      const conn = await connectEngine(this.plugin.settings.engineUrl, this.plugin.settings.token);
      if (this.root === null) {
        await conn.close().catch(() => {});
        return;
      }
      this.conn = conn;
      let curatorConn: EngineConnection | null = null;
      if (this.plugin.settings.curatorToken) {
        try {
          const c = await connectEngine(this.plugin.settings.curatorUrl, this.plugin.settings.curatorToken);
          await c.listTools(); // validate reachability + scope now, inside the guard
          if (this.root === null) {
            await c.close().catch(() => {});
            return;
          }
          curatorConn = c;
          this.curatorConn = c;
        } catch (e) {
          new Notice(`Curator unreachable; continuing without curator tools: ${e instanceof Error ? e.message : String(e)}`);
          curatorConn = null;
        }
      }
      // present-viz's examples and default grouping field come from the vault map.
      // Names from this view's own Engine, which it keeps until it is reopened.
      const vaultMap = connectionVaultMap(conn.call, this.plugin.vaultMap.current());
      const { vault } = await vaultMap.load();
      const keys = providerKeys(this.plugin.settings);
      const relay = { engineUrl: this.plugin.settings.engineUrl, token: this.plugin.settings.token };
      const session = await openChatSession({
        engine: conn, ...(curatorConn ? { curator: curatorConn } : {}), vault, keys,
        makeModel: entry => makeRelayModel(entry, keys, relay),
        service: 'chat-plugin', modelName: CHAT_MODEL_NAME,
      });

      const newBoardName = (): string => this.plugin.app.workspace.getActiveFile()?.basename ?? 'Chat board';

      const onOpenPreview = async (ref: PreviewRef): Promise<void> => {
        if ('title' in ref) {
          void this.plugin.app.workspace.openLinkText(ref.title, '', false);
          return;
        }
        // nodeId → resolve file_path via get-node, then open it.
        // Wrapped in try/catch so a transport error (engine unreachable, token
        // expired, etc.) never becomes an unhandled rejection that crashes the leaf.
        try {
          const client = makeClient(conn.call);
          const env = await client.getNode({ node_id: ref.nodeId });
          const path = env.ok ? env.data?.file_path : undefined;
          if (path) void this.plugin.app.workspace.openLinkText(path, '', false);
        } catch {
          // a node-preview click must never crash the leaf
        }
      };

      const docScope = makeDocScope(this.plugin.app, conn.call);
      // Links to tasks, in replies and in views, are task chips (#564). This pane shows Engine's
      // data, so a chip's change goes through Engine (#840); it is the user's own action, so it
      // goes over the plain connection, without the mark a call chosen by the chat model carries.
      this.root.render(
        createElement(TaskChipProvider, { source: this.plugin.taskChips?.throughEngine(
          engineNoteWriter(conn.call),
          () => { const map = vaultMap.current(); return { vocabulary: map.vault, timeZone: map.timeZone }; },
        ) ?? null,
          children: createElement(TaskChipLinks, {
            children: createElement(VaultVizProvider, { call: conn.call, vaultMap,
              children: createElement(ChatPane, { ...session, docScope, boardSync: this.plugin.boardSync, newBoardName, onOpenPreview, notify: message => new Notice(message) }) }),
          }) }),
      );
    } catch (e) {
      this.root?.render(
        createElement('div', { className: 'vc-error', role: 'alert' }, `⚠ ${e instanceof Error ? e.message : String(e)}`),
      );
    }
  }

  async onClose(): Promise<void> {
    this.root?.unmount();
    this.root = null;
    await this.conn?.close().catch(() => {});
    this.conn = null;
    await this.curatorConn?.close().catch(() => {});
    this.curatorConn = null;
  }
}
