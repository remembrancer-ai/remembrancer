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

/** Says what a write did, with an Undo when it can be undone, and has the page read again. */
export function wrote(text: string, operationId?: string | string[] | null): void {
  const ids = (Array.isArray(operationId) ? operationId : [operationId]).filter((id): id is string => typeof id === 'string' && id !== '');
  show({
    text, tone: 'plain',
    ...(ids.length > 0 ? { undo: () => undoOperations(ids) } : {}),
  }, ids.length > 0 ? 15_000 : 6_000);
  dataChanged();
}

export function useToasts(): readonly Toast[] {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => toasts);
}
