import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ok, fail } from './errors.js';
import { checkQueue, markDue, markFromChangedNote, nightlyCheckRuns, noteNight } from '../../memories/attention.js';
import { PASSAGE_FROM } from '../../memories/check-packets.js';
import { VERDICTS, endPast, undoChecks } from '../../memories/check-pass.js';
import { closeDeadQuestions, markAsked, questionsForOwner } from '../../memories/questions.js';
import type { MemoryService } from '../../memories/service.js';

/** The most of each that one call takes. */
export const CHECK_PASS_LIMITS = { memories: 40, notes: 10, verdicts: 100, marks: 500, queue: 500 } as const;

const passageSchema = z.object({
  from: z.enum(PASSAGE_FROM), node_id: z.string().optional(), memory_id: z.number().int().positive().optional(), hash: z.string().optional(), day: z.string().nullable(), text: z.string(),
});

const verdictSchema = z.object({
  memory_id: z.number().int().positive(),
  read: z.object({
    updated_at: z.string(), source: z.enum(['read', 'in part', 'none']), marks: z.number().int().min(0), told: z.array(z.number().int().positive()).optional(),
    sources: z.array(z.object({ key: z.string(), hash: z.string().nullable(), note_hash: z.string().nullable() })),
  }).describe('The packet\'s own read, unchanged.'),
  verdict: z.enum(VERDICTS),
  same_as: z.number().int().positive().optional(),
  now_reads: z.string().optional(),
  day: z.string().optional(),
  ask: z.string().optional(),
  source_says: z.enum(['fully', 'says_less', 'no']),
  rests_on: passageSchema.optional(),
  details: z.object({
    quote: z.string(), said_by: z.string().optional(), standing: z.enum(['settled', 'planned', 'view']).optional(), reach: z.string().optional(),
  }).optional(),
  turned_down: z.literal(true).optional().describe('The user was shown a change to this memory and wants it left as it is: that is their word on it, whatever the verdict.'),
});

/**
 * `memory-check-pass` (memory plan step 4; service-only): the Engine's half of the nightly check. The
 * Curator reads here what to check and what to check it against, asks the model, and sends the
 * verdicts back; the rules about what a verdict may do are the Engine's (`check-pass.ts`).
 */
export function registerMemoryCheckPass(server: McpServer, service: MemoryService): void {
  server.tool(
    'memory-check-pass',
    'For the Curator\'s nightly memory check. queue: the memories to check next, those due first, and whether memories are compared as they are saved. night: the nightly check began, or ran. packets: each memory in ids with the passages that can settle it. known: each note in node_ids with what is remembered about its matters. mark_due: put memories in line. note_read: the memories of a note that reads differently now are put in line. apply: carry out verdicts on packets under a run\'s name (dry_run tells what each would do by itself). end_past: end the memories whose last day has passed. undo: take back a run, or what the check last did to the memories in ids; with turned_down, what those say is the user\'s word from then on. questions: open questions for the user that no journal entry has put to them yet, those that matter most first. asked: the ones in ids were put to them.',
    {
      action: z.enum(['queue', 'night', 'packets', 'known', 'mark_due', 'note_read', 'apply', 'end_past', 'undo', 'questions', 'asked']),
      state: z.enum(['began', 'ran']).optional(),
      limit: z.number().int().min(1).max(CHECK_PASS_LIMITS.queue).default(50).describe('queue and questions: how many.'),
      exclude: z.array(z.number().int()).optional().describe('queue: memories to leave out.'),
      ids: z.array(z.number().int().positive()).max(CHECK_PASS_LIMITS.queue).optional(),
      since: z.record(z.string(), z.string()).optional().describe('asked: when the question put to them was raised, by memory id. A later one stays unasked.'),
      node_ids: z.array(z.string()).max(CHECK_PASS_LIMITS.notes).optional(),
      marks: z.array(z.object({ memory_id: z.number().int().positive(), why: z.string(), note_id: z.string().optional(), other_id: z.number().int().positive().optional() })).max(CHECK_PASS_LIMITS.marks).optional(),
      verdicts: z.array(verdictSchema).max(CHECK_PASS_LIMITS.verdicts).optional(),
      run: z.string().min(1).max(200).optional().describe('apply, end_past and undo: the run\'s name.'),
      turned_down: z.boolean().optional().describe('undo with ids: the user named these themselves, because the change was wrong.'),
      dry_run: z.boolean().default(false),
    },
    async (params) => {
      const db = service.database;
      const missing = (what: string) => fail('INVALID_PARAMS', `${params.action} takes ${what}.`);
      try {
        switch (params.action) {
          case 'queue':
            return ok({ ...checkQueue(db, { limit: params.limit, exclude: params.exclude }), compared_when_saved: !nightlyCheckRuns(db) });
          case 'night':
            if (!params.state) return missing('state');
            noteNight(db, params.state);
            if (params.state === 'began') closeDeadQuestions(db);
            return ok({ state: params.state });
          case 'questions':
            closeDeadQuestions(db);
            return ok({ questions: questionsForOwner(db, params.limit) });
          case 'asked':
            return params.ids ? ok({ marked: markAsked(db, params.ids, params.since) }) : missing('ids');
          case 'mark_due':
            return params.marks ? ok({ marked: markDue(db, params.marks) }) : missing('marks');
          case 'note_read':
            return params.node_ids ? ok({ marked: params.node_ids.reduce((sum, id) => sum + markFromChangedNote(db, id), 0) }) : missing('node_ids');
          case 'packets':
          case 'known': {
            const { ids, node_ids: nodeIds, action } = params;
            if (action === 'packets' ? !ids : !nodeIds) return missing(action === 'packets' ? 'ids' : 'node_ids');
            if (action === 'packets' && ids!.length > CHECK_PASS_LIMITS.memories) return fail('INVALID_PARAMS', `packets takes at most ${CHECK_PASS_LIMITS.memories} ids.`);
            const reader = await service.checkReader();
            if (!reader) return fail('NOT_ELIGIBLE', 'The memory check needs the embedder to tell what is close.');
            if (action === 'packets') {
              const packets = [];
              for (const id of ids!) packets.push(await reader.packet(id));
              return ok({ packets: packets.filter((packet) => packet !== null) });
            }
            const notes = [];
            for (const id of nodeIds!) notes.push(await reader.knownFor(id));
            return ok({ notes: notes.filter((note) => note !== null) });
          }
          case 'apply':
            if (!params.run || !params.verdicts) return missing('run and verdicts');
            return ok({ dry_run: params.dry_run, results: await service.applyChecks(params.run, params.verdicts, { dryRun: params.dry_run }) });
          case 'end_past':
            return params.run ? ok({ dry_run: params.dry_run, results: endPast(db, params.run, { dryRun: params.dry_run }) }) : missing('run');
          case 'undo':
            if (!params.run && !params.ids) return missing('run or ids');
            if (params.turned_down && !params.ids) return missing('ids with turned_down');
            return ok({ dry_run: params.dry_run, results: undoChecks(db, { run: params.run, memoryIds: params.ids }, { dryRun: params.dry_run, turnedDown: params.turned_down, ruledOut: (row) => service.ruledOutElsewhere(row) }) });
        }
      } catch (e) {
        return fail('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
      }
    },
  );
}
