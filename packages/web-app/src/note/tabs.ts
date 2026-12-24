import { useSyncExternalStore } from 'react';
import { go, href } from '../lib/router.js';

/** A tab above the editor, as Obsidian has them: it holds one note at a time, or none yet. A pinned one keeps its note. */
export interface Tab { key: number; id: string | null; title: string; pinned?: boolean }
/** `active` is the tab the next note opens in. */
export interface Open { tabs: readonly Tab[]; active: number | null }

const EMPTY = { id: null, title: 'New tab' } as const;

/** A tab right after the active one, which becomes the active one. */
function insert(open: Open, tab: Omit<Tab, 'key'>): Open {
  const key = Math.max(0, ...open.tabs.map((other) => other.key)) + 1;
  const at = open.tabs.findIndex((other) => other.key === open.active);
  const tabs = [...open.tabs];
  tabs.splice(at === -1 ? tabs.length : at + 1, 0, { ...tab, key });
  return { tabs, active: key };
}

/** A note came on screen: its own tab if it has one, else the active tab, or a new one beside a pinned tab. */
export function arrive(open: Open, id: string, title: string): Open {
  const known = open.tabs.find((tab) => tab.id === id);
  if (known) {
    // A new tab opened for a note that turned out to be open already has nothing to hold.
    const tabs = open.tabs.filter((tab) => tab.id !== null || tab.key !== open.active);
    return { active: known.key, tabs: tabs.map((tab) => (tab === known ? { ...tab, title } : tab)) };
  }
  const active = open.tabs.find((tab) => tab.key === open.active);
  if (!active || active.pinned) return insert(open, { id, title });
  return { ...open, tabs: open.tabs.map((tab) => (tab === active ? { ...tab, id, title } : tab)) };
}

/** An empty tab to open a note in; one is enough. */
export function add(open: Open): Open {
  const empty = open.tabs.find((tab) => tab.id === null);
  return empty ? { ...open, active: empty.key } : insert(open, EMPTY);
}

/** Closing the active tab moves to the next one, or to the one before it at the end. */
export function close(open: Open, key: number): Open {
  const at = open.tabs.findIndex((tab) => tab.key === key);
  const tabs = open.tabs.filter((tab) => tab.key !== key);
  return { tabs, active: open.active === key ? (tabs[at] ?? tabs[at - 1])?.key ?? null : open.active };
}

/** The note is gone from the vault: the active tab is free for another, and any other tab of its closes. */
export function lose(open: Open, id: string): Open {
  const tab = open.tabs.find((other) => other.id === id);
  if (!tab) return open;
  return tab.key === open.active ? { ...open, tabs: open.tabs.map((other) => (other === tab ? { key: tab.key, ...EMPTY } : other)) } : close(open, tab.key);
}

const KEY = 'remembrancer.open-notes';

/** What was kept. Until 12-23 this was a list that every opened note joined; of that, the pinned ones still count. */
export function restore(text: string | null): Open {
  const isTab = (tab: Partial<Tab> | null): boolean => typeof tab?.title === 'string' && (typeof tab.id === 'string' || tab.id === null);
  try {
    const value = JSON.parse(text ?? '') as Open | Tab[];
    if (Array.isArray(value)) {
      const tabs = value.filter((tab) => isTab(tab) && tab.pinned).map((tab, i) => ({ key: i + 1, id: tab.id, title: tab.title, pinned: true }));
      return { tabs, active: tabs[0]?.key ?? null };
    }
    const tabs = value.tabs.filter((tab) => isTab(tab) && typeof tab.key === 'number');
    return { tabs, active: (tabs.find((tab) => tab.key === value.active) ?? tabs[0])?.key ?? null };
  } catch { return { tabs: [], active: null }; }
}

const listeners = new Set<() => void>();
let now = restore(((): string | null => { try { return localStorage.getItem(KEY); } catch { return null; } })());
const set = (next: Open): void => {
  now = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* Kept for this page load. */ }
  for (const listener of [...listeners]) listener();
};

export const tabHref = (tab: Tab | undefined): string => (tab?.id ? href('note', tab.id) : href('note'));

export const arrived = (id: string, title: string): void => set(arrive(now, id, title));
/** No note is on screen, as after going Back to a new tab: that tab is the active one again. */
export const emptied = (): void => { const empty = now.tabs.find((tab) => tab.id === null); if (empty && empty.key !== now.active) set({ ...now, active: empty.key }); };
export const lost = (id: string): void => set(lose(now, id));
export const chose = (key: number): void => set({ ...now, active: key });
export const togglePin = (key: number): void => set({ ...now, tabs: now.tabs.map((tab) => (tab.key === key ? { ...tab, pinned: !tab.pinned } : tab)) });

/** Closes a tab; when its note was on screen, the tab beside it comes up. */
export function closeTab(key: number, onScreen: boolean): void {
  set(close(now, key));
  if (onScreen) go(tabHref(now.tabs.find((tab) => tab.key === now.active)), { replace: true });
}

export function newTab(address = href('note')): void {
  // A note that is open already is gone to instead.
  if (!now.tabs.some((tab) => tab.id !== null && tabHref(tab) === address)) set(add(now));
  go(address);
}

/** A click that asks for a new tab: with Ctrl or Command, or with the middle button. */
export const wantsTab = (event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): boolean =>
  !event.shiftKey && !event.altKey && (event.button === 1 || (event.button === 0 && (event.metaKey || event.ctrlKey)));

/** Whether an address in the app is a note's, so a new tab for it is one of these. */
export const isNote = (address: string): boolean => address.startsWith(`${href('note')}/`) || address.startsWith(`${href('note')}?title=`);

export const useTabs = (): Open =>
  useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => now);
