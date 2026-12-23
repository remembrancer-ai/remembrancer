import { useSyncExternalStore } from 'react';
import type { AskedCall, ChatPermissions, Permission } from '@vault/client-core/chat';

const KEY = 'remembrancer.chat-permissions';
/** Reading is always on. A change to the vault, and work the Curator pays for, waits for a yes. */
const FIRST: ChatPermissions = { changes: 'ask', curator: 'ask', web: 'on' };
const PERMISSIONS: readonly Permission[] = ['on', 'ask', 'off'];

function stored(): ChatPermissions {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ChatPermissions>;
    return Object.fromEntries(Object.entries(FIRST).map(([group, first]) => {
      const kept = value[group as keyof ChatPermissions];
      return [group, kept !== undefined && PERMISSIONS.includes(kept) ? kept : first];
    })) as unknown as ChatPermissions;
  } catch { return FIRST; }
}

/** A value outside React that components follow. */
function kept<T>(first: T) {
  let value = first;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) { value = next; for (const listener of [...listeners]) listener(); },
    use: () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => value),
  };
}

const permissions = kept<ChatPermissions>(stored());
export const usePermissions = permissions.use;
export const currentPermissions = permissions.get;
export function setPermission(group: keyof ChatPermissions, permission: Permission): void {
  permissions.set({ ...permissions.get(), [group]: permission });
  try { localStorage.setItem(KEY, JSON.stringify(permissions.get())); } catch { /* For this page load. */ }
}

export interface WaitingCall extends AskedCall { answer: (yes: boolean) => void }
const waiting = kept<readonly WaitingCall[]>([]);
export const useWaitingCalls = waiting.use;

/** Puts a call in front of the owner. Stopping the turn is a no. */
export function askOwner(call: AskedCall, abortSignal: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    const answer = (yes: boolean): void => {
      abortSignal?.removeEventListener('abort', stopped);
      waiting.set(waiting.get().filter((other) => other !== entry));
      resolve(yes);
    };
    const stopped = (): void => answer(false);
    const entry: WaitingCall = { ...call, answer };
    if (abortSignal?.aborted) { resolve(false); return; }
    abortSignal?.addEventListener('abort', stopped, { once: true });
    waiting.set([...waiting.get(), entry]);
  });
}

const text = (value: unknown): string => (Array.isArray(value) ? value.map(text).join(', ') : value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value));
const named = (args: Record<string, unknown>, title?: string): string => {
  const name = title ?? args['title'] ?? args['file_path'] ?? args['name'] ?? args['project'] ?? args['topic'] ?? args['node_id'] ?? args['id'];
  return name === undefined ? '' : ` “${text(name)}”`;
};

/** A call in words: what it would do, and to what. The arguments are shown beside it, so nothing is hidden
 *  by the wording. `title` is the note's, for a call that gives its id. */
export function callInWords(tool: string, args: Record<string, unknown>, title?: string): string {
  const fields = args['set_fields'];
  switch (tool) {
    case 'create-node': return `Create the note${named(args, title)}`;
    case 'delete-node': return `Delete the note${named(args, title)}`;
    case 'create-memory': return `Remember: ${text(args['content'])}`;
    case 'expire-memory': return 'End or remove a memory';
    case 'update-node': {
      if (args['query'] !== undefined) return 'Change every note that matches a query';
      const what = [
        ...(fields !== null && typeof fields === 'object' ? Object.entries(fields).map(([field, value]) => (value === null ? `clear ${field}` : `set ${field} to ${text(value)}`)) : []),
        ...(args['set_title'] !== undefined ? [`rename it “${text(args['set_title'])}”`] : []),
        ...(args['set_body'] !== undefined ? ['replace its text'] : []), ...(args['append_body'] !== undefined ? ['add to its text'] : []),
        ...(args['set_directory'] !== undefined ? [`move it to ${text(args['set_directory'])}`] : []),
        ...(['set_types', 'add_types', 'remove_types'] as const).flatMap((key) => (args[key] !== undefined ? [`${key.split('_')[0]} kinds: ${text(args[key])}`] : [])),
      ];
      return `Change the note${named(args, title)}${what.length > 0 ? `: ${what.join(', ')}` : ''}`;
    }
    default: return `${tool}${named(args, title)}`;
  }
}
