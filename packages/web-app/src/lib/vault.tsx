import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { ModelCatalogEntry } from '@vault/settings-registry';
import { DEFAULT_VAULT_MAP, vaultMapFrom, type VaultMap } from '@vault/client-core';
import { VizClientProvider, type PreviewRef } from '@vault/viz-ui';
import { useTool, type Read } from './data.js';
import type { Session } from './http.js';
import { go, href } from './router.js';
import { engine } from './server.js';
import { newTab, wantsTab } from '../note/tabs.js';

/** One domain of get-settings: what is in effect, and what was set by hand. */
export interface SettingsDomain {
  effective: Record<string, unknown>;
  stored: Record<string, unknown>;
  version: number;
  issues: Array<{ key?: string; message?: string } | string>;
}

export interface SettingsData {
  settingsDir: string;
  attachmentDir: string;
  typeKey: string;
  domains: Record<string, SettingsDomain> & { models?: { catalog: ModelCatalogEntry[]; providers?: Record<string, boolean>; issues?: SettingsDomain['issues'] } };
}

interface Vault { map: VaultMap; settings: Read<SettingsData>; session: Session }

const VaultContext = createContext<Vault | null>(null);

/** The vault's own names (Settings/Vault.md), read once for every page, and the Engine for every shared view. */
export function VaultProvider({ session, children }: { session: Session; children: ReactNode }) {
  const settings = useTool<SettingsData>(engine, 'get-settings');
  const map = useMemo(() => (settings.data?.domains ? vaultMapFrom(settings.data as never) : DEFAULT_VAULT_MAP), [settings.data]);
  const value = useMemo(() => ({ map, settings, session }), [map, settings, session]);
  return (
    <VaultContext.Provider value={value}>
      <VizClientProvider call={engine.call} vocabulary={map.vault} timeZone={map.timeZone} titleClick="open">{children}</VizClientProvider>
    </VaultContext.Provider>
  );
}

export function useVault(): Vault {
  const vault = useContext(VaultContext);
  if (!vault) throw new Error('useVault needs a VaultProvider');
  return vault;
}

/** A note's address in the app, by id or by title. */
export function noteHref(ref: PreviewRef): string {
  return 'nodeId' in ref ? href('note', ref.nodeId) : href('note', { title: ref.title });
}

/** Opens a note in the active tab, or in a new one when the click now being handled asks for that. */
export function openNote(ref: PreviewRef, options: { newTab?: boolean } = {}): void {
  const click = window.event;
  (options.newTab ?? (click instanceof MouseEvent && wantsTab(click)) ? newTab : go)(noteHref(ref));
}
