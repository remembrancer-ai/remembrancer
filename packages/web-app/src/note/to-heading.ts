import { useSyncExternalStore } from 'react';

/** A heading a link named, and the address of the text it is in: only that text goes to it. */
export interface Wanted { heading: string; address: string }

let wanted: Wanted | null = null;
const listeners = new Set<() => void>();
const set = (next: Wanted | null): void => { wanted = next; for (const listener of [...listeners]) listener(); };
const here = (): string => location.pathname + location.search;

/** For the text whose address the page is at now: after it was told to open it. */
export const wantHeading = (heading: string): void => set({ heading, address: here() });

/** `go` leads from the name of a node to the node itself: what was wanted of the one is wanted of the other. */
export function sameNode(go: () => void): void {
  const from = here();
  go();
  if (wanted?.address === from) set({ ...wanted, address: here() });
}

/** Takes it, once. Null when it was for another text, which never came up. */
export function takeHeading(): string | null {
  const taken = wanted;
  if (taken !== null) set(null);
  return taken?.address === here() ? taken.heading : null;
}

export const useWanted = (): Wanted | null =>
  useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => wanted);
