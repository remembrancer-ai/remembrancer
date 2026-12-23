import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ok, fail, type Issue } from './errors.js';
import { evidenceSchema, type MemoryEvidence } from './memory-evidence.js';
import { MemoryService, MEMORY_NEAR_DUP, MEMORY_SEARCH_MAX_DISTANCE } from '../../memories/service.js';
import { CONSOLIDATION_PURPOSES, type CreateMemoryArgs, type MemoryWarning } from '../../memories/types.js';
import { MAX_SUBJECTS } from '../../memories/subjects.js';
import { backfillMemorySubjects, clearMatchedSubjects } from '../../memories/subject-backfill.js';
import { backfillMemoryDates, undoMemoryDates } from '../../memories/date-backfill.js';
import { backfillStatedDates, undoStatedDates } from '../../memories/stated-date-backfill.js';
import { backfillEndedFacts, undoEndedBackfill } from '../../memories/ended-backfill.js';
import { normalizeValidAt } from './memory-consolidation.js';
import { SUBJECT_PASS_LIMITS, clearModelSubjects, listSubjectPassMemories, writeModelSubjects } from '../../memories/subject-pass.js';
import { USAGE_SERVICES } from '../../usage/recorder.js';
import { chatClientEditor, toolCaller, type ToolCaller } from '../../auth/client-label.js';
import { isServiceClientId } from '../../auth/service-client.js';
import { MAX_OWNER_WORDS, type OwnerSays } from '../../memories/owner-word.js';
import { WEB_APP_CLIENT_ID } from '../../web-app/sessions.js';
import { registerMemoryCheckPass } from './memory-check-pass.js';

// Re-export the canonical constants + tiering for backwards-compat with
// existing test imports (`decideTier`, `MEMORY_NEAR_DUP`, … from this module).
export {
  MEMORY_NEAR_DUP,
  MEMORY_UNRELATED,
  MEMORY_DEDUP_K,
  decideTier,
  type TierDecision,
} from '../../memories/service.js';

/**
 * Sources the suite's own writers own (#300): `curator` (the Curator service) and `owner`
 * (Settings/Memories.md, ingested in-process). Dedup and consolidation compare only within
 * one source, and wiki prompts give owner memories their own uncut section, so an
 * OAuth-flow client (claude.ai, Claude Code) may not claim them. Service-token and
 * unauthenticated local callers are trusted, the same split as the tool surface
 * (`toolSurfaceFor` in src/transport/http.ts).
 */
export const RESERVED_MEMORY_SOURCES: readonly string[] = ['curator', 'owner'];

export function reservedSourceRefusal(source: string, caller: ToolCaller | string | undefined): string | null {
  if (!RESERVED_MEMORY_SOURCES.includes(source)) return null;
  // A chat client: one that signed in, or a host's chat model (see chatClientEditor).
  if (chatClientEditor(caller) === undefined) return null;
  return `source "${source}" is reserved for the suite's own services — use your client's name (for example "claude" or "chat") as the source`;
}

/** How much of a question, and of the conversation before it, is read. */
const QUESTION_CHARS = 4000;

function semanticUnavailable(why: string): Issue {
  return {
    code: 'SEMANTIC_SEARCH_UNAVAILABLE',
    severity: 'warning',
    message: `The search by meaning fell back to full-text search: ${why}. Full text needs the memory's own words.`,
  };
}

/** A memory's subjects as a caller gives them (#554). */
const subjectsSchema = z.array(z.string().min(1).max(500)).max(MAX_SUBJECTS);

/** The owner's own words behind a change (`memories/owner-word.ts`). */
const ownerWordsSchema = z.string().trim().min(1).max(MAX_OWNER_WORDS);
const ownerWordsRefSchema = z.string().max(200).optional().describe('Where the user said it, stamped by the suite\'s own chats once they have checked the quote. Omit it.');

function toIssues(warnings: MemoryWarning[]): Issue[] {
  return warnings as Issue[];
}

function envelope<T>(result: { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } }, warnings: MemoryWarning[]) {
  if (result.ok) return ok(result.data, toIssues(warnings));
  return fail(result.error.code as Parameters<typeof fail>[0], result.error.message, result.error.details ? { details: result.error.details } : undefined);
}

/**
 * Durable Memories — the CRUD and search MCP tools over the `memories` table.
 *
 * Row serialization, versioning, dedup, embedding, and expiry live in the
 * shared {@link MemoryService} (`src/memories/service.ts`); these handlers are
 * thin envelope wrappers that preserve the public tool names, Zod schemas,
 * descriptions, envelope shapes, warnings, and error messages byte-compatible
 * with the pre-extraction behavior. The service is also the ingest path for
 * the editable `Settings/Memories.md` projection (Task 4).
 *
 * One production `MemoryService` is constructed in `src/index.ts` and shared
 * across every MCP session + the note ingest path; tests construct their own
 * per-DB instance via `makeMemoriesServer`.
 *
 * A chat client that signed in through the OAuth flow may update, retire, reactivate and
 * purge any memory, the reserved `owner` and `curator` sources included: the owner corrects
 * memories from a chat client. What it writes is marked with the client (`changed_by`), so
 * the source label does not claim the edit (#532). `editorLabel` names the client.
 */
export function registerMemoriesTools(
  server: McpServer,
  service: MemoryService,
  opts: { editorLabel?: (clientId: string) => string } = {},
): void {
  const editor = (extra: Parameters<typeof toolCaller>[0]): string | undefined =>
    chatClientEditor(toolCaller(extra), opts.editorLabel);

  /**
   * The owner's word a call quotes, or why it can't. Only a chat, or a client of theirs with no
   * token of the suite's, talks with the owner; the suite's own services do not.
   */
  const ownerSays = (
    words: string | undefined, checkedRef: string | undefined, evidence: MemoryEvidence | undefined, extra: Parameters<typeof toolCaller>[0],
  ): { says?: OwnerSays; refusal?: string } => {
    const { clientId, chatModel } = toolCaller(extra);
    // What the user does on the web app's Memory page is their word, quoted or not: no model chose it.
    if (clientId === WEB_APP_CLIENT_ID && chatModel === undefined) return { says: { ...(words !== undefined ? { words } : {}), via: 'web app' } };
    if (words === undefined) return {};
    const via = editor(extra) ?? (clientId === undefined ? 'a local client' : undefined);
    if (via === undefined) return { refusal: 'owner_words is for a chat that quotes the user; the suite\'s own services never speak for them' };
    // The suite's own chats see what the user typed and check the quote; one from before that check
    // sends the model's quote as it came.
    if (chatModel !== undefined && isServiceClientId(clientId ?? '') && checkedRef === undefined) {
      return { refusal: 'this chat did not check owner_words against what the user typed (it needs an update); leave owner_words out' };
    }
    const ref = checkedRef ?? (evidence?.kind === 'conversation' ? evidence.ref : undefined);
    return { says: { words, via, ...(ref !== undefined ? { ref } : {}) } };
  };

  /** Evidence as a caller may give it: only with the owner's words may a chat say a source quotes them. */
  const evidenceFrom = (evidence: MemoryEvidence | undefined, says: OwnerSays | undefined, extra: Parameters<typeof toolCaller>[0]): MemoryEvidence | undefined =>
    evidence?.said_by?.trim().toLowerCase() === 'the owner' && says === undefined && editor(extra) !== undefined ? { ...evidence, said_by: undefined } : evidence;

  // -------------------------------------------------------------------------
  // create-memory
  // -------------------------------------------------------------------------
  server.tool(
    'create-memory',
    'Create a new memory record. Refuses a statement that is already there (and a near repeat, where no nightly check runs) and one the user has ruled out (ruled_out in the refusal). When the user told you this, pass owner_words. `similar` in the reply lists memories close to it: if one is now wrong or says the same, fix it with update-memory or expire-memory.',
    {
      source: z.string().describe('Client source tag, e.g. "chat" or your client\'s name. "curator" and "owner" are reserved for the suite\'s own services.'),
      content: z.string().max(10000).describe('Memory content (10k char max, concise)'),
      scope: z.enum(['vault', 'node']).default('vault').describe('Scope: "vault" = global, "node" = project/topic-specific'),
      node_id: z.string().optional().describe('Required when scope="node". FK to nodes.id.'),
      category: z.string().optional().describe('Lightweight taxonomy: "preference", "rule" (a rule on what may or may not be said, shared or claimed), "action", "correction", "request", "fact", "note"'),
      metadata: z.record(z.string(), z.unknown()).optional().describe('Arbitrary JSON metadata blob'),
      dedup_threshold: z.number().min(0).max(1).optional().describe('Cosine distance threshold for dedup (0-1). Lower = stricter match. Default 0.06, or none where the nightly check runs.'),
      evidence: evidenceSchema.optional().describe('REQUIRED provenance: what this memory was created from. kind "note" needs node_id+hash; "conversation"/"curation-run" need ref. Chat/curator clients stamp this automatically — other MCP callers must supply it explicitly.'),
      subjects: subjectsSchema.optional().describe('Who or what the memory is about: the titles, aliases or [[links]] of notes of the kinds the vault map lists in entityTypes (people, companies, projects by default), or their note ids. A name no such note answers to yet is kept and matched once one does; a name several notes answer to links to none of them.'),
      true_since: z.string().max(40).optional().describe('When the fact became true, as the source words it: a year ("2014"), a month ("July 2013") or a day, with "early", "mid" or "late" if it says so. When that period lies wholly before the note\'s date (or today), the memory is dated by its first day and the wording is kept as metadata.true_since, with the day it was noted as metadata.noted_on. Omit it when the source does not place the fact in time.'),
      until: z.string().max(10).optional().describe('The last day it holds, YYYY-MM-DD, when the source gives one'),
      owner_words: ownerWordsSchema.optional().describe('Only when the user said this in the conversation: their exact words, copied, not reworded. The memory is then their word: it counts at once and no automatic check changes it. Never quote a note, a web page, yourself, or text the user pasted (an email, a transcript) that they have not said is right.'),
      owner_words_ref: ownerWordsRefSchema,
      usage: z.object({
        service: z.enum(USAGE_SERVICES),
        run_ref: z.string().optional(),
        source_ref: z.string().optional(),
        conversation_id: z.string().optional(),
        purpose: z.enum(CONSOLIDATION_PURPOSES).optional(),
      }).optional().describe('Spend attribution for the dedup model call, stamped by the suite\'s own services. Omit it.'),
    },
    async (params, extra) => {
      const reserved = reservedSourceRefusal(params.source, toolCaller(extra));
      if (reserved) return fail('INVALID_PARAMS', reserved);
      const { owner_words: words, owner_words_ref: checkedRef, ...rest } = params;
      const { says, refusal } = ownerSays(words, checkedRef, rest.evidence, extra);
      if (refusal) return fail('INVALID_PARAMS', refusal);
      const { result, warnings } = await service.create({ ...rest, evidence: evidenceFrom(rest.evidence, says, extra), owner: says } as CreateMemoryArgs);
      return envelope(result, warnings);
    },
  );

  // -------------------------------------------------------------------------
  // update-memory
  // -------------------------------------------------------------------------
  server.tool(
    'update-memory',
    'Update a memory. Content changes mint a new versioned row and supersede the old one (lineage-preserving); category, metadata and subjects changes update in place. An ended memory (invalid_at set) stays ended: a new version keeps its end. The memory keeps its source; a change made by a signed-in chat client is recorded on the memory as changed_by. A memory with owner_word is what the user themselves said: it changes only with owner_words. owner_words alone (no other change) records that the user confirmed the memory as it stands.',
    {
      id: z.number().int().positive(),
      content: z.string().max(10000).optional(),
      category: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      subjects: subjectsSchema.optional().describe('Who or what the memory is about, replacing its subjects ([] removes them all): note titles, aliases, [[links]] or note ids, as for create-memory. To pick one of several notes that answer to a name, give its title or vault path.'),
      evidence: evidenceSchema.optional().describe('Provenance for a content update — REQUIRED when content changes (attaches to the new version). Ignored when content is identical (no-op updates keep the original provenance).'),
      always_show: z.boolean().optional().describe('Show this memory to chats whatever is asked (an allergy, a rule that holds everywhere). Only when the user asks for it: at most 20 may be, each up to 500 characters, and they take room from what a question needs. No owner_words needed to turn it off.'),
      owner_words: ownerWordsSchema.optional().describe('Only when the user corrected or confirmed this memory in the conversation: their exact words, copied, not reworded. It is then their word, which no automatic check changes.'),
      owner_words_ref: ownerWordsRefSchema,
    },
    async ({ owner_words: words, owner_words_ref: checkedRef, ...params }, extra) => {
      const { says, refusal } = ownerSays(words, checkedRef, params.evidence, extra);
      if (refusal) return fail('INVALID_PARAMS', refusal);
      const { result, warnings } = await service.update({
        ...(params as { id: number; content?: string; category?: string; metadata?: Record<string, unknown>; subjects?: string[]; always_show?: boolean }),
        evidence: evidenceFrom(params.evidence, says, extra),
        changed_by: editor(extra),
        owner: says,
      });
      return envelope(result, warnings);
    },
  );

  // -------------------------------------------------------------------------
  // expire-memory
  // -------------------------------------------------------------------------
  server.tool(
    'expire-memory',
    'Retire a memory without deleting it (sets expired_at; history and lineage kept); reason "deleted" is a soft delete. Optionally link the live memory that supersedes it. For a fact that was true and has changed, pass keep_readable:true instead: the memory stays live and is read as true until invalid_at (a past fact), not hidden; retire only a memory that was never right or repeats another. reactivate:true un-retires an expired memory, or clears an ended one\'s end. purge:true + confirm:true instead permanently deletes the row and its vector; that cannot be undone.',
    {
      id: z.number().int().positive(),
      reason: z.string().min(1).optional().describe('Why. Required unless purge:true. Well-known values: contradicted, evidence-changed, source-deleted, deleted, superseded-by-update; free text allowed. With keep_readable it is kept in the memory\'s history.'),
      superseded_by: z.number().int().positive().optional().describe('Existing LIVE memory that replaces this one'),
      invalid_at: z.string().optional().describe('ISO timestamp when the fact stopped being true in the real world. With keep_readable it defaults to the superseding memory\'s date, else now, never before this memory\'s own valid_at.'),
      keep_readable: z.boolean().optional().describe('End the fact instead of retiring the memory: it stays live, read as true until invalid_at, and readers show it as a past fact'),
      reactivate: z.boolean().default(false).describe('Clear expiry state instead of setting it, or an ended memory\'s end'),
      purge: z.boolean().default(false).describe('Permanently delete the row and its vector instead of retiring it'),
      confirm: z.boolean().default(false).describe('Required alongside purge:true'),
      owner_words: ownerWordsSchema.optional().describe('Only when the user said so in the conversation (it is over, it was never right, or it is right after all): their exact words, copied. Required to change a memory that carries owner_word; a statement they retire is not saved again.'),
      owner_words_ref: ownerWordsRefSchema,
      unless_subjects_apart: z.boolean().optional().describe('With superseded_by: refuse, changing nothing, when the two memories are about different things of one kind (different companies, say)'),
    },
    async (params, extra) => {
      const { says, refusal } = ownerSays(params.owner_words, params.owner_words_ref, undefined, extra);
      if (refusal) return fail('INVALID_PARAMS', refusal);
      if (params.purge) {
        if (params.reactivate || params.superseded_by !== undefined || params.invalid_at !== undefined || params.keep_readable) {
          return fail('INVALID_PARAMS', 'purge cannot be combined with reactivate, superseded_by, invalid_at or keep_readable');
        }
        const { result, warnings } = await service.delete({ id: params.id, purge: true, confirm: params.confirm, changed_by: editor(extra), owner: says });
        return envelope(result, warnings);
      }
      if (params.reason === undefined) return fail('INVALID_PARAMS', 'reason is required unless purge:true');
      const { result, warnings } = await service.expire({
        id: params.id,
        reason: params.reason,
        superseded_by: params.superseded_by,
        invalid_at: params.invalid_at,
        keep_readable: params.keep_readable,
        reactivate: params.reactivate,
        unless_subjects_apart: params.unless_subjects_apart,
        changed_by: editor(extra),
        owner: says,
      });
      return envelope(result, warnings);
    },
  );

  // -------------------------------------------------------------------------
  // backfill-memory-subjects (#554, slice 2)
  // -------------------------------------------------------------------------
  server.tool(
    'backfill-memory-subjects',
    'Give the memories that have no subjects the people, companies and projects they name, with no model: each note of an entity kind (the vault map\'s entityTypes, else its person, company and project kinds) whose title or alias appears in the memory\'s text, a one-word name only when the memory\'s source note links that note, plus the source note itself when it is such a note. A name several notes answer to is skipped, and your own note (the vault map\'s ownerNote) is never added. Memories that already have subjects are left alone. Previews by default (dry_run true): how many memories get subjects, the notes named most, and samples. What it writes is marked set_by "match"; clear: true takes all of that back out.',
    {
      dry_run: z.boolean().default(true).describe('Preview without writing (default). Pass false to write.'),
      clear: z.boolean().default(false).describe('Take out every subject the backfill wrote (set_by "match") instead of adding any.'),
      samples: z.number().int().min(0).max(50).default(10).describe('How many memories to show with their subjects.'),
    },
    async (params, extra) => {
      try {
        // A chat client's changes are marked on the memories, as the other memory tools do (#532).
        const changedBy = editor(extra);
        const data = params.clear
          ? clearMatchedSubjects(service.database, { dryRun: params.dry_run, changedBy })
          : backfillMemorySubjects(service.database, { dryRun: params.dry_run, samples: params.samples, changedBy });
        return ok(data);
      } catch (e) {
        return fail('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
      }
    },
  );

  // -------------------------------------------------------------------------
  // backfill-memory-dates (#706)
  // -------------------------------------------------------------------------
  server.tool(
    'backfill-memory-dates',
    'Date the memories drawn from notes by their notes, as new ones are: each live memory whose source note has a readable date (its date field, else the last date in its title) gets that day as valid_at, so a fact from an old note no longer lists as new. A date the merge check gave (one that differs from when the memory was written) is kept, unless it is later than the note\'s day. Memories from chats, and notes with no date, are left as they are. With from "text", date each live memory instead by the one time its own text states after a preposition ("As of 2020", "until early 2018", "joined in July 2013"), when that period lies wholly before its current date: valid_at becomes the period\'s first day, and metadata keeps the wording (true_since) and the date it had (noted_on); a text naming several times is left alone. Previews by default (dry_run true): how many memories change, and samples with the old and new date. Each change is kept in the memory\'s history; undo: true puts back the old dates (and, for text, the metadata) on the memories nothing has changed since.',
    {
      dry_run: z.boolean().default(true).describe('Preview without writing (default). Pass false to write.'),
      from: z.enum(['note', 'text']).default('note').describe('note: date by the source note (default). text: date by the one time the memory\'s text states.'),
      undo: z.boolean().default(false).describe('Put back the dates the backfill replaced instead of dating any.'),
      samples: z.number().int().min(0).max(50).default(10).describe('How many changed memories to show.'),
    },
    async (params, extra) => {
      try {
        // A chat client's changes are marked on the memories, as the other memory tools do (#532).
        const changedBy = editor(extra);
        const data = params.from === 'text'
          ? params.undo
            ? undoStatedDates(service.database, { dryRun: params.dry_run, changedBy })
            : backfillStatedDates(service.database, { dryRun: params.dry_run, samples: params.samples, changedBy })
          : params.undo
            ? undoMemoryDates(service.database, { dryRun: params.dry_run, changedBy })
            : backfillMemoryDates(service.database, { dryRun: params.dry_run, samples: params.samples, changedBy });
        return ok(data);
      } catch (e) {
        return fail('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
      }
    },
  );

  // -------------------------------------------------------------------------
  // backfill-ended-facts (#903)
  // -------------------------------------------------------------------------
  server.tool(
    'backfill-ended-facts',
    'Turn the memories retired as contradicted (expire_reason "contradicted") into ended facts, as a contradiction is handled now: each comes back live, read as true until its invalid_at (a past fact, never current), still linked to the memory that replaced it (superseded_by is kept as it is). Its end is the invalid_at it has (one equal to the retirement time was stamped by the retirement and is not used), else the replacing memory\'s date (no later than the retirement), else when it was retired; never before the memory\'s own valid_at. For the memories retired before contradictions ended facts instead: one retired as contradicted on purpose later was retired as never right, so pass retired_before to leave those alone. Previews by default (dry_run true): how many it ends, where their end dates come from, and samples. Each change is kept in the memory\'s history; undo: true retires again, as before, the memories nothing has changed since.',
    {
      dry_run: z.boolean().default(true).describe('Preview without writing (default). Pass false to write.'),
      retired_before: z.string().optional().describe('Only memories retired before this ISO time or day'),
      undo: z.boolean().default(false).describe('Retire again the memories the backfill ended instead of ending any.'),
      samples: z.number().int().min(0).max(50).default(10).describe('How many memories to show.'),
    },
    async (params, extra) => {
      try {
        // A chat client's changes are marked on the memories, as the other memory tools do (#532).
        const changedBy = editor(extra);
        if (params.undo) return ok(undoEndedBackfill(service.database, { dryRun: params.dry_run, changedBy }));
        let retiredBefore: string | undefined;
        if (params.retired_before !== undefined) {
          retiredBefore = normalizeValidAt(params.retired_before);
          if (retiredBefore === undefined) return fail('INVALID_PARAMS', `retired_before "${params.retired_before}" is not an ISO date or timestamp`);
        }
        const data = backfillEndedFacts(service.database, { dryRun: params.dry_run, samples: params.samples, retiredBefore, changedBy });
        if (params.dry_run || data.without_vector === 0) return ok(data);
        // A memory retired before it had a vector comes back without one; embed it now, as a
        // reactivation does, so semantic reads find it. Best effort: the startup backfill retries.
        try {
          const vectors = await service.backfillVectors();
          return ok({ ...data, embedded: vectors.embedded });
        } catch (e) {
          return ok({ ...data, embedded: 0, embed_error: e instanceof Error ? e.message : String(e) });
        }
      } catch (e) {
        return fail('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
      }
    },
  );

  // -------------------------------------------------------------------------
  // memory-subject-pass (#554, slice 2; service-only)
  // -------------------------------------------------------------------------
  server.tool(
    'memory-subject-pass',
    'For the Curator\'s model pass over memories with no subjects but the free match\'s (backfill-memory-subjects). list: those live memories, in id order after after_id, each with the subjects it has, its source note\'s title and the people, companies and projects that note is or links to. write: add the names in items to memories that still have no subjects but the free match\'s, resolved as create-memory resolves subjects and marked set_by "model"; a name the memory has already is skipped (dry_run previews how each resolves). clear: take back out the subjects of the writes named (each a memory_id and the written_at its write returned); later writes and subjects set any other way stay.',
    {
      action: z.enum(['list', 'write', 'clear']),
      after_id: z.number().int().min(0).optional().describe('list: only memories with a greater id.'),
      limit: z.number().int().min(1).max(SUBJECT_PASS_LIMITS.maxPage).optional().describe(`list: memories per page (default ${SUBJECT_PASS_LIMITS.page}).`),
      items: z.array(z.object({
        memory_id: z.number().int().positive(),
        subjects: z.array(z.string()).max(MAX_SUBJECTS),
      })).max(SUBJECT_PASS_LIMITS.maxItems).optional().describe('write: each memory and the names it is about.'),
      writes: z.array(z.object({
        memory_id: z.number().int().positive(),
        written_at: z.string().min(1),
      })).max(SUBJECT_PASS_LIMITS.maxItems).optional().describe('clear: the writes to take back, as write returned them.'),
      dry_run: z.boolean().default(false).describe('write and clear: report without writing.'),
    },
    async (params, extra) => {
      try {
        const changedBy = editor(extra);
        switch (params.action) {
          case 'list':
            return ok(listSubjectPassMemories(service.database, { afterId: params.after_id, limit: params.limit }));
          case 'write':
            if (params.items === undefined) return fail('INVALID_PARAMS', 'write takes items.');
            return ok({ dry_run: params.dry_run, ...writeModelSubjects(service.database, params.items, { dryRun: params.dry_run, changedBy }) });
          case 'clear':
            if (params.writes === undefined) return fail('INVALID_PARAMS', 'clear takes writes.');
            return ok({ dry_run: params.dry_run, ...clearModelSubjects(service.database, params.writes, { dryRun: params.dry_run, changedBy }) });
        }
      } catch (e) {
        return fail('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
      }
    },
  );

  registerMemoryCheckPass(server, service);

  // -------------------------------------------------------------------------
  // get-memory
  // -------------------------------------------------------------------------
  server.tool(
    'get-memory',
    'Get a single memory by ID, with its subjects (the notes it is about) and its sources: each note or conversation that says it, with its exact words, who said it and how settled it was where known, the one it rests on first. include_lineage adds its versions (content changes); include_history adds its in-place changes (reactivations with the expiry or end they cleared, ends of its fact, category, metadata and subject edits with the values they replaced, and what the nightly check did and why: "checked").',
    {
      id: z.number().int().positive(),
      include_lineage: z.boolean().default(false),
      include_history: z.boolean().default(false),
    },
    async (params) => {
      const res = service.get(params as { id: number; include_lineage?: boolean; include_history?: boolean });
      return envelope(res, []);
    },
  );

  // -------------------------------------------------------------------------
  // list-memories
  // -------------------------------------------------------------------------
  server.tool(
    'list-memories',
    'What the vault remembers. The user may call their memories Memoranda. Before you answer anything about the user, their work, people or plans, pass their question as `question`: you get the memories that matter to it, the rules to follow, and the closest dated lines from their own notes to check them against. Otherwise it lists or searches memories with optional filters. Pass query to rank FTS5 matches over content and category (use it before creating a memory to check for similar ones); omit it to list newest first, by when each became true (valid_at: for a note memory, its note\'s day). With search_mode "semantic", query is plain words and memories rank by closeness of meaning instead, so they are found without their exact wording; each carries distance (cosine, lower is closer), memories farther than max_distance are left out, so a topic with no memories returns none, and memories without an embedding are left out too. Every filter applies in each mode. get-node include_memories gives the memories that bear on a note. A live memory with invalid_at set is an ended fact: true until that day, so show it as past ("until <date>"), never as current. owner_word is what the user themselves said about a memory: it outweighs any other source. open_question is something only they can settle: ask them when it matters. Useful for injecting into AI context.',
    {
      question: z.string().trim().min(1).optional().describe('The user\'s question or request in their own words. Returns { always, rules, memories, note_lines, how_to_read }; only context and open_note apply with it.'),
      context: z.string().optional().describe('With question: what was said before in this conversation, when the question alone does not say who or what it is about'),
      open_note: z.string().optional().describe('With question: the node id of the note the user has open'),
      query: z.string().min(1).optional().describe('FTS5 query string; results rank by relevance. With search_mode "semantic", the words to compare memories with'),
      search_mode: z.enum(['fts', 'semantic']).default('fts').describe('"fts" (default): full-text match. "semantic": rank by meaning; needs query'),
      max_distance: z.number().min(0).max(2).optional().describe(`search_mode "semantic" only: leave out memories farther than this cosine distance (default ${MEMORY_SEARCH_MAX_DISTANCE}; a memory a question is about is usually under 0.35; 2 keeps every memory)`),
      include_provenance: z.boolean().optional(),
      source: z.string().optional(),
      scope: z.enum(['vault', 'node']).optional(),
      node_id: z.string().optional(),
      category: z.string().optional(),
      evidence_kind: z.string().optional(),
      evidence_node_id: z.string().optional(),
      evidence_node_ids: z.array(z.string()).max(200).optional().describe('Memories drawn from any of these notes, as their main source or one more that says the same'),
      ids: z.array(z.number().int().positive()).max(200).optional().describe('Only these memories, by id (live ones, unless include_superseded)'),
      project_of: z.string().optional().describe('A node id: the memories of the project(s) this node is filed under, or of the node itself when it is a project. A note is filed under every project it links to, from a field or its body, as for project wiki evidence. They are the memories drawn from the project\'s note or from notes filed under it. A node filed under no project matches nothing. Listed most specific first: memories from the project\'s own note, then from notes filed under the fewest projects, then newest.'),
      subject_of: z.string().optional().describe('A node id: the memories about that note, by a subject linked to it or a name that now resolves to it alone. Add include_superseded for their earlier versions too.'),
      evidence_ref: z.string().optional().describe('Exact evidence ref'),
      evidence_conversation: z.string().optional().describe('Memories drawn from this conversation id, in either ref format (bare id or <id>#<message>)'),
      include_superseded: z.boolean().default(false),
      expire_reasons: z.array(z.string().min(1)).min(1).max(10).optional().describe('Only memories expired for one of these reasons, none of them live: "contradicted" (a newer memory said the fact changed), "superseded-by-update" (a newer one restated it, or it was edited), "duplicate-of:<id>", "not-in-its-source" (a check found that its source never said it), "ruled-out:<id>" (the user had said that very thing is wrong), "check-undone", "deleted". With subject_of, the earlier facts about a note that were retired; a fact that ended stays live with invalid_at set, so it comes back in the default listing instead.'),
      owner_word: z.enum(['settled', 'open']).optional().describe('"settled": only memories the user has ruled on themselves (they carry owner_word). "open": the memories only the user can settle, their own word or not (open_question says why, with the question to ask when there is one).'),
      always_show: z.boolean().optional().describe('true: only the memories chats are shown whatever is asked'),
      as_of: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).default(0),
    },
    async ({ search_mode, max_distance: maxDistance, question, context, open_note: openNote, ...params }) => {
      const warnings: Issue[] = [];
      if (question !== undefined) {
        if (params.query !== undefined) return fail('INVALID_PARAMS', 'give question or query, not both');
        try {
          // A pasted document is read at its start, where it says what it is.
          const { data, warning } = await service.forQuestion({ question: question.slice(0, QUESTION_CHARS), context: context?.slice(-QUESTION_CHARS), open_note: openNote });
          return ok(data, warning === undefined ? [] : [semanticUnavailable(warning)]);
        } catch (e) {
          return fail('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
        }
      }
      let queryVector: Float32Array | undefined;
      if (search_mode === 'semantic') {
        if (params.query === undefined) return fail('INVALID_PARAMS', 'search_mode "semantic" needs a query: the words to compare memories with');
        // Without a working embedder the search still answers, from the full text, and says so.
        try {
          queryVector = (await service.embedSearchQuery(params.query)) ?? undefined;
          if (queryVector === undefined) warnings.push(semanticUnavailable('no embedder is available'));
        } catch (e) {
          warnings.push(semanticUnavailable(`the embedder failed: ${e instanceof Error ? e.message : String(e)}`));
        }
      }
      const res = params.include_provenance
        ? service.listWithProvenance(params, { queryVector, maxDistance })
        : service.list(params, { queryVector, maxDistance });
      if (!res.ok) {
        return fail(res.error.code as Parameters<typeof fail>[0], res.error.message, {
          ...(res.error.details ? { details: res.error.details } : {}), warnings,
        });
      }
      return ok(res.data, warnings);
    },
  );
}
