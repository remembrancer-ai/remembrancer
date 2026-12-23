import { useSyncExternalStore } from 'react';

/** Notes kept at hand above the editor: the last few opened, and the pinned ones. */
export interface OpenNote { id: string; title: string; pinned?: boolean }

const KEY = 'remembrancer.open-notes';
const MOST = 8;
const listeners = new Set<() => void>();

function stored(): readonly OpenNote[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((note): note is OpenNote => typeof note?.id === 'string' && typeof note?.title === 'string') : [];
  } catch { return []; }
}

let notes = stored();
const set = (next: readonly OpenNote[]): void => {
  notes = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* Kept for this page load. */ }
  for (const listener of [...listeners]) listener();
};

/** Adds a note at the end, or keeps its place under its present title. The oldest unpinned one makes room. */
export function opened(id: string, title: string): void {
  const known = notes.find((note) => note.id === id);
  if (known) { if (known.title !== title) set(notes.map((note) => (note.id === id ? { ...note, title } : note))); return; }
  const next = [...notes, { id, title }];
  const extra = next.length > MOST ? next.find((note) => !note.pinned && note.id !== id) : undefined;
  set(next.filter((note) => note !== extra));
}

export const closed = (id: string): void => set(notes.filter((note) => note.id !== id));
export const togglePin = (id: string): void => set(notes.map((note) => (note.id === id ? { ...note, pinned: !note.pinned } : note)));

export const useOpenNotes = (): readonly OpenNote[] =>
  useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => notes);
