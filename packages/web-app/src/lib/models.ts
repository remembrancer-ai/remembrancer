import { providerAvailability, resolveModel, type EngineCall, type ProviderKeys, type ToolCallResultLike } from '@vault/chat-core';
import { makeStreamingRelayFetch } from '@vault/client-core';
import { effectiveSettings, isModelProvider, SEED_MODELS, type ChatSettings, type ModelCatalogEntry } from '@vault/settings-registry';
import { API, appFetch, type Session } from './http.js';
import { engine } from './server.js';
import type { SettingsData } from './vault.js';

/** Where a missing provider key is set, for messages. */
export const KEYS_ARE_SET = "the Engine's .env file";

/**
 * The browser holds no provider key. A placeholder stands for each provider the Engine has one
 * for; the Engine's relay throws it away and adds the real key.
 */
export function keysOf(session: Session): ProviderKeys {
  return Object.fromEntries(session.providers.filter(isModelProvider).map((provider) => [provider, 'held-by-the-engine']));
}

export const availabilityOf = (session: Session) => providerAvailability(keysOf(session));

const relayFetch = makeStreamingRelayFetch({ relayUrl: `${API}/model`, fetchImpl: appFetch });

export function makeModel(entry: ModelCatalogEntry, session: Session) {
  return resolveModel(entry, keysOf(session), { fetch: relayFetch });
}

/** Chat's settings and the model catalog from a get-settings answer; the registry's defaults before one lands. */
export function chatSettingsOf(settings: SettingsData | undefined): { settings: ChatSettings; catalog: ModelCatalogEntry[] } {
  return {
    settings: (settings?.domains.chat?.effective ?? effectiveSettings<ChatSettings>('chat', {})) as unknown as ChatSettings,
    catalog: settings?.domains.models?.catalog ?? [...SEED_MODELS],
  };
}

export const engineCall: EngineCall = (name, args) => engine.call({ name, arguments: args }) as Promise<ToolCallResultLike>;

/** Spend goes to the ledger; a failed record never fails the work it is about. */
export function recordUsage(args: Record<string, unknown>): void {
  void engine.call({ name: 'record-usage', arguments: args }).catch((error: unknown) => console.warn('[web-app] usage not recorded:', error));
}
