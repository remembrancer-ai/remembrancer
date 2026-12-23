import { useMemo, useRef } from 'react';
import { makeBoardPipelines, type BoardInterpret } from '@vault/client-core/boards';
import { availabilityOf, chatSettingsOf, engineCall, keysOf, KEYS_ARE_SET, makeModel, recordUsage } from './models.js';
import { useVault } from './vault.js';

/**
 * "Describe a view…": a plain sentence into a view, on the board model (Settings/Chat.md).
 * Undefined while the Engine holds no provider key at all, so what needs it isn't offered.
 */
export function useInterpret(): BoardInterpret | undefined {
  const { session, settings, map } = useVault();
  const latest = useRef({ settings: settings.data, map });
  latest.current = { settings: settings.data, map };
  return useMemo(() => {
    if (!Object.values(availabilityOf(session)).some(Boolean)) return undefined;
    return makeBoardPipelines({
      engineCall,
      effective: async () => chatSettingsOf(latest.current.settings),
      keys: keysOf(session),
      makeModel: (entry) => makeModel(entry, session),
      recordUsage,
      log: (message) => console.warn(`[web-app] ${message}`),
      vault: () => latest.current.map.vault,
      service: 'chat-web',
      keysAreSet: KEYS_ARE_SET,
    });
  }, [session]);
}
