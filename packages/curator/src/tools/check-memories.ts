import { z } from 'zod';
import { withScope, type ToolHandler } from '../auth/with-scope.js';
import type { CoreDeps } from '../core.js';
import { CHECK_LIMITS, applyMemoryCheck, memoryCheckStatus, startMemoryCheck, undoMemoryCheck, viewMemoryCheck } from '../memory-check/run.js';
import { refusal, refuse, reply } from '../on-demand/tool.js';

export const CHECK_MEMORIES_TOOL = 'check-memories';

/** Raw zod shape for registerTool. */
export const checkMemoriesInput = {
  action: z.enum(['status', 'preview', 'apply', 'run', 'undo']).default('status')
    .describe('status (default): recent checks, or one run\'s changes. preview: check memories and keep the changes for a decision. apply: make a preview\'s changes. run: check and change at once. undo: take changes back.'),
  run_id: z.string().min(1).optional().describe('status, apply, undo: the run.'),
  memory_ids: z.array(z.number().int().positive()).min(1).max(CHECK_LIMITS.maxIds).optional()
    .describe('preview, run: only these memories (default: the next in line). undo: the last change of each, for changes the user says are wrong; an earlier one goes back with its run_id.'),
  except: z.array(z.number().int().positive()).max(CHECK_LIMITS.maxChanges).optional()
    .describe('apply: memories the user wants left as they are. Only those they named.'),
  changes: z.number().int().min(1).max(CHECK_LIMITS.maxChanges).optional()
    .describe(`preview, run: stop once this many changes are found (default ${CHECK_LIMITS.defaultChanges}).`),
  limit_usd: z.number().positive().max(CHECK_LIMITS.maxLimitUsd).optional()
    .describe(`preview, run: the most it may spend, in USD (default ${CHECK_LIMITS.defaultLimitUsd}). Both make paid calls.`),
  offset: z.number().int().min(0).optional().describe('status with run_id: skip this many changes.'),
  dry_run: z.boolean().optional().describe('undo: true (default) reports what would be taken back; false does it.'),
};

type Args = {
  action: 'status' | 'preview' | 'apply' | 'run' | 'undo';
  run_id?: string | undefined; memory_ids?: number[] | undefined; except?: number[] | undefined; changes?: number | undefined;
  limit_usd?: number | undefined; offset?: number | undefined; dry_run?: boolean | undefined;
};

export const CHECK_MEMORIES_DESCRIPTION =
  'Check whether memories still stand: a model reads each one against the note or chat it came from and the newest notes about the same things, then keeps it, rewords it, marks it over, retires it as a repeat or as never said, or leaves a question for the user. '
  + 'The nightly check (curator setting memoryCheckEnabled) does this by itself; use this to look at what it did, to undo it, or to try it first: where the setting is off, let the user see a preview before they turn it on. '
  + 'What the user has settled themselves is never changed. preview and run answer at once and go on in the background, from minutes to an hour or more: follow them with status and the run_id. '
  + 'Show a preview\'s changes (before, after, because) and let the user name the ones they disagree with; then call apply with those in except. What a memory says once they turned a change to it down, in except or by undo with memory_ids, counts as their word: no later check changes it, it can only ask them. Undoing a whole run says nothing about each memory. A change can be undone, but not one that brings back what the user has ruled out since or before. An undone memory with replacement_stays has beside it the one the check had written in its place, changed or used since: ask the user which of the two holds. Requires the curate:trigger scope.';

const TAKES: Record<Args['action'], ReadonlyArray<keyof Args>> = {
  status: ['run_id', 'offset'], preview: ['memory_ids', 'changes', 'limit_usd'], run: ['memory_ids', 'changes', 'limit_usd'], apply: ['run_id', 'except'], undo: ['run_id', 'memory_ids', 'dry_run'],
};

/** Build the curate:trigger-guarded handler, closing over the shared deps. */
export function makeCheckMemoriesHandler(deps: CoreDeps): ToolHandler<Args> {
  return withScope<Args>('curate:trigger', async args => {
    const { action, run_id, memory_ids, dry_run = true } = args;
    const stray = (Object.keys(args) as Array<keyof Args>).filter(key => key !== 'action' && args[key] !== undefined && !TAKES[action].includes(key));
    if (stray.length > 0) return refuse('INVALID_PARAMS', `${action} takes ${TAKES[action].join(', ')}; not ${stray.join(', ')}.`);
    try {
      switch (action) {
        case 'status':
          return reply({ ok: true, ...(run_id === undefined ? await memoryCheckStatus(deps) : viewMemoryCheck(deps, run_id, args.offset)) });
        case 'preview':
        case 'run': {
          const run = startMemoryCheck(deps, { mode: action, limitUsd: args.limit_usd ?? CHECK_LIMITS.defaultLimitUsd, changes: args.changes ?? CHECK_LIMITS.defaultChanges, ...(memory_ids ? { ids: memory_ids } : {}) });
          return reply({ ok: true, started: true, ...viewMemoryCheck(deps, run.run_ref) });
        }
        case 'apply': {
          if (run_id === undefined) return refuse('INVALID_PARAMS', 'apply needs the run_id of a preview.');
          const { applied, declined, skipped } = await applyMemoryCheck(deps, run_id, args.except ?? []);
          return reply({ ok: true, run_id, changed: applied.length, declined, skipped, next: `status with this run_id lists the ${applied.length} changes made.${deps.config.memoryCheckEnabled === true ? '' : ' The nightly check is off: ask the user whether to turn it on (update-settings, curator memoryCheckEnabled).'}` });
        }
        case 'undo': {
          if ((run_id === undefined) === (memory_ids === undefined)) return refuse('INVALID_PARAMS', 'undo needs either run_id or memory_ids.');
          const all = await undoMemoryCheck(deps, run_id === undefined ? { ids: memory_ids! } : { run: run_id }, dry_run);
          const back = all.filter(one => one.undone);
          return reply({ ok: true, dry_run, undone: back.length, memories: back.slice(0, CHECK_LIMITS.shown).map(({ memory_id, content, replacement_stays }) => ({ memory_id, content, ...(replacement_stays ? { replacement_stays } : {}) })),
            left_alone: all.filter(one => !one.undone).map(({ memory_id, why }) => ({ memory_id, why })) });
        }
      }
    } catch (error) {
      return refusal(error);
    }
  });
}
