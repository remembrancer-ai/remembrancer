import { useSyncExternalStore } from 'react';
import { CHAT_MODEL_META_KEY } from '@vault/chat-core';
import type { AskedCall, ChatPermissions, Permission } from '@vault/client-core/chat';
import { counted } from './format.js';
import { engine, readReply, type ToolReply } from './server.js';

/** What the Engine records as the caller of what a chat's model does, and `whoMade` reads. */
export const CHAT_NAME = 'web app chat';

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
    case 'create-node': return `Create the node${named(args, title)}`;
    case 'delete-node': return `Delete the node${named(args, title)}`;
    case 'create-memory': return `Remember: ${text(args['content'])}`;
    case 'expire-memory': return 'End or remove a memory';
    case 'batch-mutate': return 'Change several nodes at once';
    case 'merge-nodes': return 'Merge nodes into one';
    case 'update-node': {
      if (args['query'] !== undefined) return 'Change every node that matches a query';
      const what = [
        ...(fields !== null && typeof fields === 'object' ? Object.entries(fields).map(([field, value]) => (value === null ? `clear ${field}` : `set ${field} to ${text(value)}`)) : []),
        ...(args['set_title'] !== undefined ? [`rename it “${text(args['set_title'])}”`] : []),
        ...(args['set_body'] !== undefined ? ['replace its text'] : []), ...(args['append_body'] !== undefined ? ['add to its text'] : []),
        ...(args['set_directory'] !== undefined ? [`move it to ${text(args['set_directory'])}`] : []),
        ...(['set_types', 'add_types', 'remove_types'] as const).flatMap((key) => (args[key] !== undefined ? [`${key.split('_')[0]} types: ${text(args[key])}`] : [])),
      ];
      return `Change the node${named(args, title)}${what.length > 0 ? `: ${what.join(', ')}` : ''}`;
    }
    default: return `${tool}${named(args, title)}`;
  }
}

/** What the Engine's dry runs of these tools say, as far as `reachInWords` reads it. */
export interface DryRun {
  /** update-node with a query */
  would_update?: number; would_skip?: number; would_fail?: number;
  /** batch-mutate; `message` when it would be refused */
  would_apply?: Array<{ op: 'create' | 'update' | 'delete'; node_id: string }>; message?: string;
  /** delete-node */
  title?: string | null; unresolved_reference_count?: number;
  /** merge-nodes */
  kept?: { title: string }; merged?: Array<{ title: string }>; links?: { notes: number };
}

/** The call as a dry run, for the ones that can touch many nodes; null for any other. */
export function dryRunOf(tool: string, args: Record<string, unknown>): Record<string, unknown> | null {
  const many = tool === 'batch-mutate' || tool === 'delete-node' || tool === 'merge-nodes' || (tool === 'update-node' && args['query'] !== undefined);
  return many ? { ...args, dry_run: true } : null;
}

/** Makes the dry run as the chat, not as the owner: the Engine refuses a chat some things the owner may do. */
export async function runDry(tool: string, dry: Record<string, unknown>): Promise<ToolReply<DryRun>> {
  return readReply<DryRun>(await engine.call({ name: tool, arguments: dry, _meta: { [CHAT_MODEL_META_KEY]: CHAT_NAME } }), tool);
}

/** Without being told to, these only preview. */
const onlyPreviews = (tool: string, args: Record<string, unknown>): boolean =>
  (tool === 'delete-node' ? args['confirm'] !== true : tool !== 'batch-mutate' && args['dry_run'] === undefined);

/** How far a waiting call goes, by its dry run: how many nodes it changes, and what it does to links. */
export function reachInWords(tool: string, args: Record<string, unknown>, run: DryRun): string {
  const reach = ((): string => {
    if (tool === 'delete-node') return run.unresolved_reference_count ? `${counted(run.unresolved_reference_count, 'link')} to it would stop working.` : 'No link would stop working.';
    if (tool === 'merge-nodes') {
      const linking = run.links?.notes ?? 0;
      return `${(run.merged ?? []).map(({ title }) => `“${title}”`).join(', ')} would go into “${run.kept?.title ?? ''}” and be removed.${linking > 0 ? ` Links in ${counted(linking, 'other node')} would follow.` : ''}`;
    }
    if (tool === 'batch-mutate') {
      if (run.message !== undefined) return `It would be refused, and nothing would change: ${run.message}`;
      const of = (op: string): number => new Set((run.would_apply ?? []).filter((one) => one.op === op).map((one) => one.node_id)).size;
      const parts = ([['create', 'create'], ['update', 'change'], ['delete', 'delete']] as const).flatMap(([op, verb]) => (of(op) > 0 ? [`${verb} ${counted(of(op), 'node')}`] : []));
      return parts.length > 0 ? `It would ${parts.join(', ')}.` : 'It would change nothing.';
    }
    const { would_update: changed = 0, would_skip: already = 0, would_fail: refused = 0 } = run;
    return `${counted(changed, 'node')} would change.${already > 0 ? ` ${counted(already, 'node')} already ${already === 1 ? 'is' : 'are'} that way.` : ''}${refused > 0 ? ` ${counted(refused, 'node')} would be refused.` : ''}`;
  })();
  return onlyPreviews(tool, args) ? `This call is only a preview, so nothing changes yet. ${reach}` : reach;
}
