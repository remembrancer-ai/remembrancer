import { useSyncExternalStore } from 'react';
import { dataChanged } from './data.js';
import { errorText } from './server.js';
import { undoOperations } from './undo.js';

export interface Toast { id: number; text: string; tone: 'plain' | 'trouble'; undo?: () => Promise<unknown> }

let toasts: readonly Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const set = (next: readonly Toast[]): void => { toasts = next; for (const listener of [...listeners]) listener(); };

export function dismiss(id: number): void { set(toasts.filter((toast) => toast.id !== id)); }

function show(toast: Omit<Toast, 'id'>, ms: number): void {
  const id = nextId++;
  set([...toasts.slice(-2), { ...toast, id }]);
  setTimeout(() => dismiss(id), ms);
}

export function say(text: string): void { show({ text, tone: 'plain' }, 6_000); }
export function sayTrouble(error: unknown): void { show({ text: typeof error === 'string' ? error : errorText(error), tone: 'trouble' }, 12_000); }

async function undone(ids: string[], first?: () => () => void, then?: () => void): Promise<boolean> {
  const again = first?.();
  let done = false;
  try { done = await undoOperations(ids); } finally { if (!done) again?.(); }
  if (done) then?.();
  return done;
}

/** Says what a write did, with an Undo when it can be undone, and has the page read again. `first` is done before
 *  the undo, and what it throws is said instead of undoing. It answers how to take that back, for an undo that is called off.
 *  `then` is done once it is undone. */
export function wrote(text: string, operationId?: string | string[] | null, first?: () => () => void, then?: () => void): void {
  const ids = (Array.isArray(operationId) ? operationId : [operationId]).filter((id): id is string => typeof id === 'string' && id !== '');
  show({
    text, tone: 'plain',
    ...(ids.length > 0 ? { undo: () => undone(ids, first, then) } : {}),
  }, ids.length > 0 ? 15_000 : 6_000);
  dataChanged();
}

export function useToasts(): readonly Toast[] {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => toasts);
}
