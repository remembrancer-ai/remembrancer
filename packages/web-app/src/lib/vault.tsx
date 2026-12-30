import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import type { ModelCatalogEntry } from '@vault/settings-registry';
import { definedRows } from '@vault/client-core/fields';
import { DEFAULT_VAULT_MAP, vaultMapFrom, type VaultMap } from '@vault/client-core';
import { VaultCodeProvider } from '@vault/chat-ui/markdown';
import { noteTypesByName, schemasChanged, TaskChipProvider, VizClientProvider, type PreviewRef } from '@vault/viz-ui';
import { chips } from './chips.js';
import { useTool, type Read } from './data.js';
import type { Session } from './http.js';
import { go, href } from './router.js';
import { engine } from './server.js';
import { renderCode } from '../note/code-block.js';
import { newTab, wantsTab } from '../note/tabs.js';
import { wantHeading } from '../note/to-heading.js';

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
  // The settings are read again after every change; only other names are news to the chips.
  const typeKey = settings.data?.typeKey ?? 'types';
  const names = JSON.stringify([map.vault, map.timeZone, typeKey]);
  useEffect(() => { chips.use({ vocabulary: map.vault, timeZone: map.timeZone, wikiType: map.vault.wikiType, typeKey }); }, [names]);
  // Types change seldom: read again when one is changed here, and every few minutes for elsewhere.
  const types = useTool<unknown>(engine, 'list-schemas', {}, { quiet: true, pollMs: 5 * 60_000 });
  const { reload } = types;
  useEffect(() => {
    const answered = (tool: string): void => {
      if (tool.startsWith('describe-')) return;
      if (/-schema$/.test(tool)) reload();
      if (/-(schema|global-field)$|^undo-operations$/.test(tool)) schemasChanged();
    };
    engine.answered.add(answered);
    return () => { engine.answered.delete(answered); };
  }, [reload]);
  const rows = Array.isArray(types.data) ? types.data : null;
  const looks = JSON.stringify(rows && definedRows(rows));
  useEffect(() => { chips.useTypes(noteTypesByName(rows ? definedRows(rows) : [])); }, [looks]);
  useEffect(() => { const stop = chips.follow(); return () => { stop(); chips.forget(); }; }, []);
  return (
    <VaultContext.Provider value={value}>
      <VizClientProvider call={engine.call} vocabulary={map.vault} timeZone={map.timeZone} titleClick="open">
        <TaskChipProvider source={chips}><VaultCodeProvider render={renderCode}>{children}</VaultCodeProvider></TaskChipProvider>
      </VizClientProvider>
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

/** Opens a note in the active tab, or in a new one when the click now being handled asks for that, at the heading a link names in it. */
export function openNote(ref: PreviewRef, options: { newTab?: boolean } = {}): void {
  const click = window.event;
  (options.newTab ?? (click instanceof MouseEvent && wantsTab(click)) ? newTab : go)(noteHref(chips.opens(ref)));
  if ('title' in ref && ref.heading !== undefined) wantHeading(ref.heading);
}
