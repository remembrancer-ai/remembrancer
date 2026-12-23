import { connectEngine } from './transport.js';
import { DEFAULT_VAULT_MAP, readVaultMap, type VaultMap } from '@vault/client-core';
import type { CallFn } from './types.js';
import type { VaultPluginSettings } from '../settings.js';
import { ReadIndex } from './read-index.js';

export {
  DEFAULT_SETTINGS_DIR, DEFAULT_VAULT_MAP, readVaultMap, settingsDirFrom, timeZoneFrom, vaultMapFrom, type VaultMap,
} from '@vault/client-core';

/** Read the map over a short-lived connection: the same tool an AI caller has. */
export async function readVaultMapOver(settings: Pick<VaultPluginSettings, 'engineUrl' | 'token'>): Promise<VaultMap> {
  const conn = await connectEngine(settings.engineUrl, settings.token);
  try { return await readVaultMap(conn.call); } finally { await conn.close().catch(() => {}); }
}

/**
 * The vault map, known without waiting: a reading-view post-processor and a view's presets can't
 * wait for Engine. Read in the background when stale and served as last known (ReadIndex); until a
 * read succeeds, the map's defaults (today's names). Views subscribe and re-render when a read
 * changes it. When the Engine connection changes, the last known map stays until the new Engine
 * answers, so open views keep their names rather than falling back to the defaults.
 */
export class VaultMapIndex extends ReadIndex<VaultMap> {
  /** `initial` is the map served until the first read lands: the defaults unless given. */
  constructor(read: () => Promise<VaultMap>, now: () => number = Date.now, initial: VaultMap = DEFAULT_VAULT_MAP) {
    super(read, initial, now);
  }
}

/**
 * An open view's map: read over the view's own Engine connection, starting from `seed` (the
 * plugin's last known map) until that read lands. A view keeps the connection it opened with,
 * so its names must come from that Engine too; the plugin-wide map follows the settings and
 * switches to a new Engine at once, which would have a view read and write the new Engine's
 * field names on the old one.
 */
export function connectionVaultMap(call: CallFn, seed: VaultMap): VaultMapIndex {
  return new VaultMapIndex(() => readVaultMap(call), Date.now, seed);
}
