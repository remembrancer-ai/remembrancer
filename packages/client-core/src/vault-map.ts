import { vaultSettingsFrom, type VaultSettings } from '@vault/settings-registry';
import { unwrapEnvelope, type CallFn } from './envelope.js';

/** Engine's settings folder when it reports none (an Engine older than the vault map). */
export const DEFAULT_SETTINGS_DIR = 'Settings';

/** What a client reads from Engine about the user's vault: the vault map's names
 *  (`Settings/Vault.md`), the settings folder set at install, and the configured time zone. */
export interface VaultMap {
  vault: VaultSettings;
  settingsDir: string;
  /** Curator's `tz` setting, the zone dates are taken in (#459); null when empty or unknown, and
   *  then views use the viewer's zone. */
  timeZone: string | null;
}

/** The map before Engine has been read, or when it can't be: the map's defaults, today's names. */
export const DEFAULT_VAULT_MAP: VaultMap = { vault: vaultSettingsFrom(undefined), settingsDir: DEFAULT_SETTINGS_DIR, timeZone: null };

/** Curator's `tz` in a get-settings `domains` payload; null when unset, empty or not reported. */
export function timeZoneFrom(domains: Record<string, unknown> | undefined): string | null {
  const curator = domains?.['curator'];
  const effective = curator !== null && typeof curator === 'object' ? (curator as { effective?: unknown }).effective : undefined;
  const tz = effective !== null && typeof effective === 'object' ? (effective as { tz?: unknown }).tz : undefined;
  return typeof tz === 'string' && tz.trim() !== '' ? tz.trim() : null;
}

/** The settings folder in a get-settings payload; `Settings` when Engine reports none. */
export function settingsDirFrom(data: { settingsDir?: unknown } | undefined): string {
  const dir = data?.settingsDir;
  return typeof dir === 'string' && dir.trim() !== '' ? dir.trim() : DEFAULT_SETTINGS_DIR;
}

/** The map from a get-settings payload (no domain). An Engine older than the map reports no vault
 *  domain and no settings folder: the map is read from its old wiki and curator keys, and the folder
 *  is `Settings`. A null name stays null: none. */
export function vaultMapFrom(data: { settingsDir?: unknown; domains?: Record<string, unknown> } | undefined): VaultMap {
  return { vault: vaultSettingsFrom(data?.domains), settingsDir: settingsDirFrom(data), timeZone: timeZoneFrom(data?.domains) };
}

/** One get-settings read. Throws when Engine answers with an error or with no domains. */
export async function readVaultMap(call: CallFn): Promise<VaultMap> {
  const env = unwrapEnvelope<{ settingsDir?: unknown; domains?: Record<string, unknown> }>(
    await call({ name: 'get-settings', arguments: {} }));
  if (!env.ok || !env.data?.domains) throw Error(env.error?.message ?? 'Engine reported no settings');
  return vaultMapFrom(env.data);
}
