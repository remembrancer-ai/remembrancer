import type { DocScope } from '@vault/board-core';
import { useSyncExternalStore } from 'react';

/** The note last opened in this tab: what "this note" means to Boards and chat, which follow it. */
export interface CurrentNote { id: string; title: string; path: string }

const KEY = 'remembrancer.note';
const listeners = new Set<() => void>();

function stored(): CurrentNote | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as CurrentNote | null;
    return value && typeof value.id === 'string' && typeof value.title === 'string' ? value : null;
  } catch { return null; }
}

let current: CurrentNote | null = stored();

export function setCurrentNote(note: CurrentNote | null): void {
  if (note?.id === current?.id && note?.title === current?.title && note?.path === current?.path) return;
  current = note;
  try {
    if (note) sessionStorage.setItem(KEY, JSON.stringify(note)); else sessionStorage.removeItem(KEY);
  } catch { /* Kept for this page load only. */ }
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useCurrentNote(): CurrentNote | null { return useSyncExternalStore(subscribe, () => current); }

/** The scope the shared Boards and chat panes read. */
export const currentNoteScope: DocScope = {
  current: async () => current?.id ?? null,
  currentKey: () => current?.path ?? null,
  subscribe,
};
