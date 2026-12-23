import type { ToolSet } from 'ai';

/** Whether the chat model may do something: freely, once the owner says yes to each call, or not at all. */
export type Permission = 'on' | 'ask' | 'off';
/** What the owner decides about a chat. Reading the vault is always on. */
export interface ChatPermissions {
  /** Changing notes, memories, boards, types and settings. */
  changes: Permission;
  /** Starting work the Curator pays a model for: building wikis, typing notes. */
  curator: Permission;
  /** Searching the web and reading pages. */
  web: Permission;
}
export type PermissionGroup = keyof ChatPermissions;

/** A call that waits for the owner. */
export interface AskedCall { id: string; tool: string; args: Record<string, unknown>; group: PermissionGroup }

const WEB = new Set(['web-search', 'fetch-url']);
/** Tools that only read, besides those whose name says so. */
const READS = new Set([
  'vault-stats', 'vault-doctor', 'usage-report', 'cleanup-report', 'wiki-status', 'edit-note', 'present-viz', 'load-vault-tools', 'discover-models',
  'curator-status', 'curator-cost-report', 'wiki-refresh-status', 'preview-wiki-refresh',
]);
const READING = /^(?:get|list|query|describe|read|find|survey|summarize|classify|traverse|validate|infer|inspect)-|^project-evidence$/;

/** The parameters a tool declares. The server drops any other argument without a word, so a `dry_run` a tool doesn't have is no dry run. */
export type Declares = (parameter: string) => boolean;

/**
 * Whether a call only looks, and pays no model to. A dry run by itself does neither. But a wiki build's
 * `preview` runs the whole paid build, a paid run's preview tries the model on a sample unless told
 * `sample: 0`.
 */
function isFreeLook(tool: string, args: Record<string, unknown>, declares: Declares): boolean {
  const { action, dry_run: dryRun, preview, sample } = args;
  if (declares('action')) {
    if (action === 'status' || (action === undefined && tool === 'check-memories')) return true;
    if (action === undefined || action === 'preview') return declares('sample') && sample === 0;
    if (action === 'start') return false;
  }
  return declares('dry_run') && dryRun === true && preview !== true;
}

/** What a call needs leave for; null for one that only reads or previews for free. An unknown tool counts as a change. */
export function permissionNeeded(tool: string, args: Record<string, unknown>, isCurators: (tool: string) => boolean, declares: Declares): PermissionGroup | null {
  if (WEB.has(tool)) return 'web';
  if (READS.has(tool) || READING.test(tool) || isFreeLook(tool, args, declares)) return null;
  return isCurators(tool) ? 'curator' : 'changes';
}

/** From the JSON schema the tool came with. A tool without one declares nothing. */
function declaredBy(tool: ToolSet[string]): Declares {
  const properties = (tool as { inputSchema?: { jsonSchema?: { properties?: Record<string, unknown> } } }).inputSchema?.jsonSchema?.properties ?? {};
  return (parameter) => Object.hasOwn(properties, parameter);
}

const refusal = (code: string, message: string) => ({ ok: false, error: { code, message } });

type Executable = { execute?: (input: unknown, options: unknown) => Promise<unknown> };

/**
 * The model's tools with the owner's leave checked at each call, inside the call: the model waits for
 * the answer and reads a refusal as the tool's own. `ask` resolves to the owner's answer.
 */
export function withPermissions(tools: ToolSet, options: {
  permissions: () => ChatPermissions;
  isCurators: (tool: string) => boolean;
  ask: (call: AskedCall, abortSignal: AbortSignal | undefined) => Promise<boolean>;
}, abortSignal?: AbortSignal): ToolSet {
  return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
    const run = (tool as Executable).execute;
    if (!run) return [name, tool];
    const declares = declaredBy(tool);
    const execute = async (input: unknown, callOptions: unknown): Promise<unknown> => {
      const args = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      const group = permissionNeeded(name, args, options.isCurators, declares);
      const leave = group === null ? 'on' : options.permissions()[group];
      if (leave === 'off') return refusal('TURNED_OFF', 'The owner has turned this off for chats. Say what you would have done instead of trying another way.');
      if (leave === 'ask') {
        const id = (callOptions as { toolCallId?: string } | undefined)?.toolCallId ?? crypto.randomUUID();
        if (!(await options.ask({ id, tool: name, args, group: group! }, abortSignal))) return refusal('DECLINED', 'The owner said no to this call. Nothing was changed. Don’t try it again unless they ask.');
      }
      return run.call(tool, input, callOptions);
    };
    return [name, { ...tool, execute } as ToolSet[string]];
  }));
}
