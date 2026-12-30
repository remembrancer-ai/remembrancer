import type { MemoryDateFilters } from './date-filters.js';
import type { MemorySubject, SubjectSetBy } from './subjects.js';
import type { OpenQuestion, OwnerSays, OwnerWord } from './owner-word.js';
import type { MemoryEvidence } from '../mcp/tools/memory-evidence.js';
import type { MemorySource } from './sources.js';
import type { UsageService } from '../usage/recorder.js';

/**
 * Shared durable-memory domain types. Extracted from `mcp/tools/memories.ts`
 * (Task 1 of the durable-memory markdown-projection plan) so both the MCP
 * tool surface and the markdown note ingest path reuse one row model, one
 * versioning rule set, and one dedup posture.
 *
 * The service module (`service.ts`) is the single home for row serialization,
 * versioning, vector insertion, temporal predicates, and prepared statements.
 * It never imports from `mcp/` — the MCP tools are thin envelope wrappers over
 * it, and the note ingest path calls it directly without going through MCP.
 */

// ---------------------------------------------------------------------------
// Row + serialized shapes
// ---------------------------------------------------------------------------

/** Raw `memories` table row (one-for-one with the SELECT * columns). */
export interface MemoryRow {
  id: number;
  source: string;
  scope: string;
  node_id: string | null;
  content: string;
  category: string | null;
  metadata_json: string | null;
  vec_id: number | null;
  created_at: string;
  updated_at: string;
  expired_at: string | null;
  valid_at: string | null;
  invalid_at: string | null;
  superseded_by: number | null;
  evidence_kind: string;
  evidence_node_id: string | null;
  evidence_hash: string | null;
  evidence_ref: string | null;
  expire_reason: string | null;
  /** Absent on a database that predates the column. */
  changed_by?: string | null;
  /** The owner's word on the memory and an open question about it (`owner-word.ts`), as JSON.
   *  Absent on a database that predates the columns. */
  owner_word_json?: string | null;
  open_question_json?: string | null;
  always_show?: number;
}

/** Serialized memory returned by every read/mutate result. */
export interface Memory {
  id: number;
  source: string;
  scope: 'vault' | 'node';
  node_id: string | null;
  content: string;
  category: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  expired_at: string | null;
  valid_at: string | null;
  invalid_at: string | null;
  superseded_by: number | null;
  evidence_kind: string;
  evidence_node_id: string | null;
  evidence_hash: string | null;
  evidence_ref: string | null;
  expire_reason: string | null;
  /**
   * The signed-in chat client that last wrote this row through the memory tools: it minted
   * the row as a new version, edited its category or metadata, or retired or reactivated it.
   * Null when the suite itself wrote the row. `source` is kept across updates, so this is
   * what says an `owner` or `curator` memory is no longer in its source's own words (#532).
   */
  changed_by: string | null;
  /** What the vault's owner said about this memory, which no automatic check changes. Present only
   *  when they have ruled on it. On a retired memory it says they ruled it out. */
  owner_word?: OwnerWord;
  /** Present on a memory the owner settled when a newer source says otherwise: ask them. */
  open_question?: OpenQuestion;
  /** Shown to a chat whatever is asked. */
  always_show?: true;
  /** What the memory is about (#554): links to notes of the vault map's `entityTypes`, and
   *  names no note answers to yet. Present on get-memory, list-memories, create and update results. */
  subjects?: MemorySubject[];
}

// ---------------------------------------------------------------------------
// Service result envelope (domain-level, MCP-agnostic)
// ---------------------------------------------------------------------------

export interface ServiceError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface MemoryWarning {
  code: string;
  severity: 'warning';
  message: string;
}

export type ServiceResult<T> = { ok: true; data: T } | { ok: false; error: ServiceError };

// ---------------------------------------------------------------------------
// create-memory
// ---------------------------------------------------------------------------

export interface CreateMemoryArgs {
  source: string;
  content: string;
  scope: 'vault' | 'node';
  node_id?: string | undefined;
  category?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  dedup_threshold?: number | undefined;
  evidence?: MemoryEvidence | undefined;
  /** Spend attribution for the consolidation call this create may make (#298). */
  usage?: CreateMemoryUsage | undefined;
  /** Who or what the memory is about (#554): note titles, aliases, `[[links]]` or note ids. */
  subjects?: readonly string[] | undefined;
  /** How the subjects were set; the memory note's ingest passes `owner`. Default `tool`. */
  subjects_set_by?: SubjectSetBy | undefined;
  /** When the fact became true, as its source words it (#773): "early 2018", "July 2013", "2014". */
  true_since?: string | undefined;
  /** The last day it holds (YYYY-MM-DD), when its source gives one. */
  until?: string | undefined;
  /** The owner said this: the memory is marked with their word. Set by the tool layer and the memory note. */
  owner?: OwnerSays | undefined;
}

/** Who a create's consolidation call is spent for: the calling service and its run or
 *  conversation. Omitted, the call stays on the Engine's own account. */
export interface CreateMemoryUsage {
  service: UsageService;
  run_ref?: string | undefined;
  source_ref?: string | undefined;
  conversation_id?: string | undefined;
  /** What the consolidation call is recorded as: `memory-consolidation-run` for a Curator run paid
   *  from its own limit (#659), so the Curator's daily tally can leave it out by purpose. */
  purpose?: ConsolidationPurpose | undefined;
}

/** The purposes a consolidation call may be recorded under. */
export const CONSOLIDATION_PURPOSES = ['memory-consolidation', 'memory-consolidation-run'] as const;
export type ConsolidationPurpose = (typeof CONSOLIDATION_PURPOSES)[number];

export type CreateMemoryOk = Omit<Memory, 'valid_at'> & {
  /** Present on add/noop/contradict; omitted on the update-in-create path (matches pre-extraction JSON). */
  dedup_checked?: boolean;
  /** Present on add/noop/contradict; omitted on the update-in-create path. */
  embedding?: boolean;
  operation: 'add' | 'noop' | 'update' | 'contradict';
  superseded: Array<{ id: number; content: string; reason: string }>;
  valid_at: string;
  /** Present when this create made a consolidation model call: what it cost, or null when
   *  unknown. Lets a caller with its own spend cap count the charge as it happens (#298). */
  consolidation_cost_usd?: number | null;
  /** Present when look-alike memories were left out of the comparison because their subjects
   *  are different things of the same kind (#718): none of them could merge with this one. */
  kept_apart?: number[];
  /** Present when the merge check would have replaced or ended a memory the owner settled: it was
   *  left as it is and both are kept. */
  owner_kept?: number[];
  /** Where the nightly check compares memories, not this save: the ones close to it, the closest first. */
  similar?: Array<{ id: number; content: string }>;
};

// ---------------------------------------------------------------------------
// update-memory
// ---------------------------------------------------------------------------

export interface UpdateMemoryArgs {
  id: number;
  content?: string | undefined;
  category?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
  evidence?: MemoryEvidence | undefined;
  /** The chat client making the change, recorded on the row it writes. Set by the tool layer. */
  changed_by?: string | undefined;
  /** The memory's subjects, replacing the ones it has (#554). An empty list removes them all. */
  subjects?: readonly string[] | undefined;
  /** How the subjects were set; the memory note's ingest passes `owner`. Default `tool`. */
  subjects_set_by?: SubjectSetBy | undefined;
  /** Show it to a chat whatever is asked, or stop. */
  always_show?: boolean | undefined;
  /** The owner said this: with a new text, they corrected the memory; without one, they confirmed it
   *  as it stands (true, over, or ruled out). */
  owner?: OwnerSays | undefined;
}

export interface UpdateMemoryOk extends Memory {
  operation: 'update';
  superseded: Array<{ id: number; content: string; reason: string }>;
}

// ---------------------------------------------------------------------------
// expire-memory
// ---------------------------------------------------------------------------

export interface ExpireMemoryArgs {
  id: number;
  reason: string;
  superseded_by?: number | undefined;
  invalid_at?: string | undefined;
  reactivate?: boolean | undefined;
  /** End the fact instead of retiring the memory (#903): it was true and changed. The memory stays
   *  live, read as true until `invalid_at` (default: the superseding memory's date, else now, never
   *  before this memory's start), and every reader shows it as a past fact. Retiring (the default)
   *  is for a memory that was never right or repeats another. */
  keep_readable?: boolean | undefined;
  /** With superseded_by: refuse (CONFLICT, `details.subjects_apart`) when the subject rule keeps the
   *  two apart, checked in the write's transaction (#718). The Curator's reconcile sets it: subjects
   *  can change while its model call runs (Codex, #726). */
  unless_subjects_apart?: boolean | undefined;
  /** The chat client retiring or reactivating the memory. Set by the tool layer. */
  changed_by?: string | undefined;
  /** The owner said this: the memory is marked as ended, ruled out or brought back by them. */
  owner?: OwnerSays | undefined;
}

export type ExpireMemoryOk = Memory & {
  already_expired?: boolean;
  already_live?: boolean;
  reactivated?: boolean;
  /** `keep_readable`: the memory was ended now, or had been ended before (#903). */
  ended?: boolean;
  already_ended?: boolean;
};

// ---------------------------------------------------------------------------
// delete-memory
// ---------------------------------------------------------------------------

export interface DeleteMemoryArgs {
  id: number;
  purge: boolean;
  confirm: boolean;
  /** The chat client deleting the memory. A purge leaves no row, so it is logged. Set by the tool layer. */
  changed_by?: string | undefined;
  /** The owner said this. A purge of a memory they settled needs it. */
  owner?: OwnerSays | undefined;
}

export type DeleteMemoryOk =
  | (Memory & { already_expired?: boolean; operation?: 'expired' })
  | { deleted: { id: number; content: string } };

// ---------------------------------------------------------------------------
// reads
// ---------------------------------------------------------------------------

/** `get-memory`: the memory with every source it rests on, the main one first. */
export type MemoryDetails = Memory & { sources: MemorySource[]; lineage?: Memory[]; history?: MemoryHistoryEntry[] };

export interface GetMemoryArgs {
  id: number;
  include_lineage?: boolean | undefined;
  include_history?: boolean | undefined;
}

/**
 * One in-place change to a memory (#300): a reactivation, with the expiry it cleared, or an
 * edit of its category, metadata or (from a consolidation replay, #346) valid_at, with the
 * values it replaced. Content changes version the memory instead (see lineage).
 */
export interface MemoryHistoryEntry {
  changed_at: string;
  /** `ended`: the fact stopped being true and the memory stayed live as a past fact (#903). */
  /** `owner`: the owner's word was put on it as it stands, or replaced an earlier one. */
  /** `checked`: the memory check changed it or asked about it (`check-pass.ts`). */
  change: 'reactivated' | 'edited' | 'ended' | 'owner' | 'checked';
  reason: string | null;
  previous: Record<string, unknown>;
}

/** The startup vector backfill's tally (#300). */
export interface VectorBackfillResult {
  embedded: number;
  failed: number;
  /** Live memories still without a vector afterwards. */
  remaining: number;
}

export interface ListMemoriesArgs extends MemoryDateFilters {
  /** FTS5 query; when set, results rank by relevance instead of newest first. */
  query?: string | undefined;
  source?: string | undefined;
  scope?: 'vault' | 'node' | undefined;
  node_id?: string | undefined;
  category?: string | undefined;
  evidence_kind?: string | undefined;
  evidence_node_id?: string | undefined;
  /** Any of these evidence nodes: the memories drawn from a set of notes (#297). */
  evidence_node_ids?: readonly string[] | undefined;
  /** Only these memories, by id: a wiki page keeps a rule while its memory is live (#474). */
  ids?: readonly number[] | undefined;
  /** A node id: memories of the project(s) it is filed under, or of it when it is a project (#352). */
  project_of?: string | undefined;
  /** A node id: the memories about that note (#554), by a subject linked to it or a name that
   *  now resolves to it alone. */
  subject_of?: string | undefined;
  evidence_ref?: string | undefined;
  /** Conversation evidence in either ref format: the bare id or `<id>#<message>` (#300). */
  evidence_conversation?: string | undefined;
  include_superseded?: boolean | undefined;
  /** Only the memories shown whatever is asked. */
  always_show?: boolean | undefined;
  /** Only memories expired for one of these reasons (#717): the ones another replaced, with no live ones. */
  expire_reasons?: readonly string[] | undefined;
  /** `settled`: only memories the owner has ruled on. `open`: only those a newer source disagrees with. */
  owner_word?: 'settled' | 'open' | undefined;
  /** What the memory held at this ISO time: recorded by then, not yet retired, and true then. */
  as_of?: string | undefined;
  limit: number;
  offset: number;
}

/** How `MemoryService.list` ranks, beyond its filters. */
export interface ListMemoriesOptions {
  /** Rank by closeness of meaning to this vector (`embedSearchQuery`) instead of full text (#560). */
  queryVector?: Float32Array | undefined;
  /** With `queryVector`: leave out memories farther than this cosine distance (default `MEMORY_SEARCH_MAX_DISTANCE`). */
  maxDistance?: number | undefined;
}

// ---------------------------------------------------------------------------
// Projection snapshot (Task 2)
// ---------------------------------------------------------------------------

/**
 * One row of a consistent full-stock snapshot for the markdown projection.
 * `embedded` is derived from `vec_id IS NOT NULL` — never exposes the raw
 * `vec_id` or vector bytes. `predecessors` is derived by reverse
 * `superseded_by` mapping (the rows that were superseded by this one),
 * oldest-first.
 */
export interface MemoryProjectionRow {
  id: number;
  source: string;
  scope: 'vault' | 'node';
  node_id: string | null;
  content: string;
  category: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  expired_at: string | null;
  valid_at: string | null;
  invalid_at: string | null;
  superseded_by: number | null;
  predecessors: number[];
  evidence_kind: string;
  evidence_node_id: string | null;
  evidence_hash: string | null;
  evidence_ref: string | null;
  expire_reason: string | null;
  changed_by: string | null;
  owner_word?: OwnerWord | null;
  open_question?: OpenQuestion | null;
  embedded: boolean;
  /** The memory's subject names as they were given (#554), in the order they were set. */
  subjects: string[];
}
