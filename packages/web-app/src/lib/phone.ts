import { useSyncExternalStore } from 'react';

/** The width below which the app is laid out for a phone. The style sheet's phone section uses the same one. */
export const PHONE = '(max-width: 760px)';

const media = (): MediaQueryList | undefined => globalThis.matchMedia?.(PHONE);
const watch = (changed: () => void): (() => void) => {
  const list = media();
  list?.addEventListener('change', changed);
  return () => list?.removeEventListener('change', changed);
};

/** Whether the window is as narrow as a phone. */
export const usePhone = (): boolean => useSyncExternalStore(watch, () => media()?.matches ?? false);
