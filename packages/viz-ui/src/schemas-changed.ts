import { useSyncExternalStore } from 'react';

/** The views read a type's fields once and keep them. This says when they are out of date. */
let version = 0;
const listeners = new Set<() => void>();
const forget = new Set<() => void>();

/** A cache to empty when they change. */
export function onSchemasChanged(clear: () => void): void { forget.add(clear); }

/** Types' fields were changed: every view on screen reads them again. */
export function schemasChanged(): void {
  version++;
  for (const clear of forget) clear();
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Counts up with each change: an effect that reads fields depends on it. */
export const schemasVersion = (): number => version;
export const useSchemasVersion = (): number => useSyncExternalStore(subscribe, schemasVersion);
