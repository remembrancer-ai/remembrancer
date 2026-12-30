import { observeMemory } from '../provenance/observations.js';
import type { SourceObservation } from '../provenance/types.js';
import type Database from 'better-sqlite3';
import { classifyFailure, readStatedTime } from '@vault/contract';
import { recordFallback } from '../fallbacks/record.js';
import { EmbedderUnavailableError, type Embedder } from '../search/embedder.js';
import { buildFtsMatchQuery } from '../search/search.js';
import { validateEvidence, type MemoryEvidence } from '../mcp/tools/memory-evidence.js';
import type {
  ConsolidationOp,
  ConsolidationVerdict,
  MemoryCandidate,
  MemoryConsolidator,
  MemoryNoteContext,
} from '../mcp/tools/memory-consolidation.js';
import { getWikiConfig } from '../wiki/config.js';
import { getVaultSettings } from '../settings/vault.js';
import { entityKinds } from '@vault/settings-registry';
import { ConsolidationError, normalizeValidAt } from '../mcp/tools/memory-consolidation.js';
import { SubjectGuard, linkedSubjects } from './subject-guard.js';
import { matchNewMemorySubjects } from './subject-match.js';
import {
  OwnerSettledError, isRuledOut, markOpen, openQuestionOf, ownerSettledMessage, ownerWord, ownerWordOf, standingAct, statementOf, writeOwnerWord,
  type OwnerWord,
} from './owner-word.js';
import { calendarDate, wikiTimeZone } from '../wiki/today.js';
import { addsTo, contextForQuestion, LineVectors, markShown, MAX_ALWAYS_SHOWN, ALWAYS_SHOWN_CHARS, type QuestionArgs, type QuestionContext } from './for-question.js';
import { addDateConditions, MEMORY_DAY_FILTERS } from './date-filters.js';
import { deleteMergeScores, type CreateMergeScore, type MergeScoreRecorder } from './merge-scores.js';
import {
  EntityIndex, MAX_SUBJECTS, addSubjects, allSubjectNames, carrySubjects, deleteSubjects, replaceSubjects,
  resolveSubjects, subjectOfCondition, subjectsOf, type ResolvedSubject, type SubjectSetBy,
} from './subjects.js';
import { addSource, carrySources, drawnFromSql, sourcesOf } from './sources.js';
import { carryAttention, markDue, nightlyCheckRuns, NOT_COMPARED } from './attention.js';
import { CheckReader } from './check-packets.js';
import { askOwner, standingQuestion } from './questions.js';
import { applyChecks, forgetChecked, type CheckResult, type CheckVerdict } from './check-pass.js';
import {
  type MemoryRow,
  type Memory,
  type CreateMemoryArgs,
  type CreateMemoryOk,
  type UpdateMemoryArgs,
  type UpdateMemoryOk,
  type ExpireMemoryArgs,
  type ExpireMemoryOk,
  type DeleteMemoryArgs,
  type DeleteMemoryOk,
  type GetMemoryArgs,
  type ListMemoriesArgs,
  type ListMemoriesOptions,
  type ServiceResult,
  type ServiceError,
  type MemoryWarning,
  type MemoryProjectionRow,
  type MemoryDetails, MemoryHistoryEntry,
  type VectorBackfillResult,
} from './types.js';

// ---------------------------------------------------------------------------
// Canonical dedup constants + tiering (owned here; the MCP tool re-exports
// these from its own module for backwards-compat with existing test imports)
// ---------------------------------------------------------------------------

export const MEMORY_NEAR_DUP = 0.06;
export const MEMORY_UNRELATED = 0.35;
/** Memories this close may say one thing: of 40 pairs a band, most of those that did were within it
 *  (2026-12-16, `packages/curator/CLAUDE.md`). */
export const MEMORY_MAY_REPEAT = 0.12;
/** How close, and how many, the memories a save names to its caller are, where nothing compares them. */
const SIMILAR = { within: 0.2, most: 3 } as const;

/**
 * How far a memory may be from a meaning-based search and still be returned (#560); without a
 * cut-off a topic with no memories still got a full page of the least unrelated ones. Measured with
 * the production embedder on 15 sample memories: the memory a question was about sat at 0.15-0.32,
 * other memories on the same client or project at 0.28-0.42, and the closest memory to an
 * off-topic question at 0.47 or more.
 */
export const MEMORY_SEARCH_MAX_DISTANCE = 0.45;

export type TierDecision =
  | { tier: 'duplicate' }
  | { tier: 'add' }
  | { tier: 'gray'; candidates: MemoryCandidate[] };

const ISO_DAY = /\d{4}-\d{2}-\d{2}/g;

export function isRealDay(day: string): boolean {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/**
 * The date a note can be read to have, from its date field's stored text and its title: the
 * field when it starts with a real YYYY-MM-DD day, else the last such day in the title. The one
 * rule behind `evidenceNoteDate`; date recovery (#647) reads many notes with it.
 */
export function readableNoteDate(fieldText: string | null | undefined, title: string | null | undefined): string | null {
  const fromField = fieldText?.trim().slice(0, 10) ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromField) && isRealDay(fromField)) return fromField;
  return (title?.match(ISO_DAY) ?? []).filter(isRealDay).at(-1) ?? null;
}

/** When a memory's source note was written: its date field (the vault map's `dateField`; none
 *  reads only the title), else the last date in its title (the Curator's rule, #318), never the
 *  file time. Null with no note, or a note with no date. */
export function evidenceNoteDate(db: Database.Database, nodeId: string | null | undefined): string | null {
  if (!nodeId) return null;
  const dateField = getVaultSettings(db).dateField;
  const note = dateField === null
    ? db.prepare<[string], { title: string | null; field: string | null }>(
      'SELECT n.title, NULL AS field FROM nodes n WHERE n.id = ?',
    ).get(nodeId)
    : db.prepare<[string, string], { title: string | null; field: string | null }>(
      `SELECT n.title, COALESCE(f.value_date, f.value_text) AS field
       FROM nodes n LEFT JOIN node_fields f ON f.node_id = n.id AND f.field_name = ?
       WHERE n.id = ?`,
    ).get(dateField, nodeId);
  if (!note) return null;
  return readableNoteDate(note.field, note.title);
}

/**
 * When a memory drawn from a note became true (#706), or null for a memory not drawn from a note
 * with a readable date (`evidenceNoteDate`), whose date stays the verdict's or the write's. A fact
 * from a 2021 meeting read today is dated 2021, so it no longer pushes newer memories out of what
 * lists newest first. The consolidation verdict's date is kept when the model gave one, but never a
 * day later than the note's (owner, 2026-11-20): a plan's date in the future must not make a fact
 * look newer than its note. Otherwise it is the note's day, midnight UTC (the date-only convention
 * of `normalizeValidAt`). Either is never later than `now`: a note dated ahead is read today.
 */
export function noteDatedValidAt(
  db: Database.Database,
  evidence: { kind: string; node_id?: string | null | undefined },
  verdictValidAt: string | undefined,
  now: string,
): string | null {
  if (evidence.kind !== 'note') return null;
  const day = evidenceNoteDate(db, evidence.node_id);
  return day === null ? null : datedByNote(day, verdictValidAt, now);
}

/** `noteDatedValidAt`'s rule for a note day already read (`YYYY-MM-DD`); tidying reads many
 *  memories of one note with it. */
export function datedByNote(day: string, verdictValidAt: string | undefined, now: string): string {
  const dated = verdictValidAt !== undefined && verdictValidAt.slice(0, 10) <= day ? verdictValidAt : `${day}T00:00:00.000Z`;
  // A verdict's date as well as the note's: a date ahead would outrank today's facts (Codex, #708).
  return dated < now ? dated : now;
}

/** The metadata keys a stated time writes (#773): the time as its source words it, and the day
 *  the memory would have had without it (its note's, else the day it was written). */
export const STATED_TIME_KEYS = ['true_since', 'noted_on'] as const;

export interface StatedDating {
  /** The first day of the stated period, as `valid_at`. */
  readonly validAt: string;
  readonly wording: string;
  /** The day the memory would otherwise be dated (`YYYY-MM-DD`). */
  readonly notedOn: string;
}

/**
 * A memory's date from the time its source states (#773; owner, 2026-12-06): the first day of the
 * period, when the whole period lies before the day the memory would otherwise get (its note's,
 * else the day it is written). A period that reaches that day says nothing the note's date does
 * not ("in 2026" from a note of August 2026), so the note's date stands. Null when there is no
 * time, or it is not one: `readStatedTime` reads a year, a month or a day.
 */
export function statedDating(
  db: Database.Database,
  trueSince: string | undefined,
  evidence: { kind: string; node_id?: string | null | undefined },
  now: string,
): StatedDating | 'unread' | null {
  if (trueSince === undefined || trueSince.trim() === '') return null;
  const time = readStatedTime(trueSince);
  if (time === null) return 'unread';
  const noteDay = evidence.kind === 'note' ? evidenceNoteDate(db, evidence.node_id) : null;
  const notedOn = noteDay !== null && noteDay < now.slice(0, 10) ? noteDay : now.slice(0, 10);
  if (time.end > notedOn) return null;
  return { validAt: `${time.day}T00:00:00.000Z`, wording: time.wording, notedOn };
}

/**
 * When the vault last heard a memory, the key of every newest-first order (#706, #773). A memory
 * dated by a time its source states sorts by the day it was noted (`metadata.noted_on`), not by that
 * time: "has led the team since early 2021" from last week's note is recent news, and a page that
 * keeps the newest few must not drop it (owner, 2026-12-06, after a side agent pointed this out).
 * Any other memory sorts by `valid_at`, else `created_at`, as before.
 */
export function memoryRecency(memory: { valid_at?: string | null; created_at: string; metadata?: Record<string, unknown> | null }): string {
  const noted = memory.metadata?.noted_on;
  if (typeof noted === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(noted)) return `${noted}T00:00:00.000Z`;
  return memory.valid_at ?? memory.created_at;
}

/** `memoryRecency` in SQL, for the memories table under `alias`. Malformed metadata reads as none. */
export function memoryRecencySql(alias: string): string {
  const m = alias === '' ? '' : `${alias}.`;
  return `COALESCE(CASE WHEN json_valid(${m}metadata_json) AND json_type(${m}metadata_json, '$.noted_on') = 'text'
    THEN json_extract(${m}metadata_json, '$.noted_on') || 'T00:00:00.000Z' END, ${m}valid_at, ${m}created_at)`;
}

/** The time a memory's metadata says its source stated (#773), or null. */
export function statedTimeOf(metadataJson: string | null): string | null {
  if (metadataJson === null) return null;
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown> | null;
    return parsed !== null && typeof parsed === 'object' && typeof parsed.true_since === 'string' ? parsed.true_since : null;
  } catch {
    return null;
  }
}

/** Metadata with a stated time's keys, or without them: a memory that keeps another's metadata
 *  (a new version, an update) is not dated by that memory's stated time (#773). */
export function withStatedTime(metadataJson: string | null, stated: StatedDating | null): string | null {
  let metadata: Record<string, unknown> = {};
  if (metadataJson !== null) {
    try {
      const parsed = JSON.parse(metadataJson) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return metadataJson;
      metadata = parsed as Record<string, unknown>;
    } catch {
      return metadataJson;
    }
  }
  const had = STATED_TIME_KEYS.some((key) => key in metadata);
  if (stated === null && !had) return metadataJson;
  for (const key of STATED_TIME_KEYS) delete metadata[key];
  if (stated !== null) Object.assign(metadata, { true_since: stated.wording, noted_on: stated.notedOn });
  // Metadata that held only a stated time is gone with it.
  return Object.keys(metadata).length === 0 ? null : JSON.stringify(metadata);
}

/** Metadata with the last day its source says it holds, or without one: like a stated time, it is
 *  the wording's own, so a memory that keeps another's metadata doesn't keep that. */
export function withUntil(metadataJson: string | null, until: string | null): string | null {
  const metadata = metadataJson === null ? {} : parseMetadata(metadataJson);
  if (until === null && !('until' in metadata)) return metadataJson;
  delete metadata.until;
  if (until !== null) metadata.until = until;
  return Object.keys(metadata).length === 0 ? null : JSON.stringify(metadata);
}

/** The last day a memory holds (`YYYY-MM-DD`), when it still held on the day it was noted. One its
 *  source already tells of in the past ("was on leave through January") stays true as it is worded. */
function untilDay(until: string | undefined, notedOn: string): string | null {
  return until !== undefined && isRealDay(until) && until >= notedOn ? until : null;
}

/**
 * A memory's source note as merge decisions see it (#352): its title, its date (`evidenceNoteDate`)
 * and the projects it is filed under (`filedProjects`). At most five projects. Null with no note.
 */
export function memoryNoteContext(db: Database.Database, nodeId: string | null | undefined): MemoryNoteContext | null {
  if (!nodeId) return null;
  const note = db.prepare<[string], { title: string | null }>('SELECT title FROM nodes WHERE id = ?').get(nodeId);
  if (!note) return null;
  const projects = [...new Set(filedProjects(db, nodeId).map(project => project.title))].slice(0, 5);
  return { title: note.title ?? nodeId, date: evidenceNoteDate(db, nodeId), projects };
}

/**
 * The projects a node is filed under (#352): the node itself when it is of the wiki project
 * type, then every node of that type it links to, from a field or from its body. That is the
 * rule project wikis use for their evidence (`fetchAssociatedRows` in `wiki/digest.ts`), so a
 * note behind a project's wiki also lends its memories to that project's set (#453). Projects
 * it links to from a field come before those it only mentions in its body, then by title, so a
 * caller that keeps only the first few keeps the ones the note is filed under by its metadata.
 */
export function filedProjects(db: Database.Database, nodeId: string): Array<{ id: string; title: string }> {
  const projectType = getWikiConfig(db).projectType;
  if (projectType === null) return []; // no project kind (none): nothing is filed under a project
  const own = db.prepare<[string, string], { id: string; title: string | null }>(
    `SELECT n.id, n.title FROM nodes n JOIN node_types t ON t.node_id = n.id AND t.schema_type = ? WHERE n.id = ?`,
  ).get(projectType, nodeId);
  const filed = db.prepare<[string, string], { id: string; title: string | null }>(
    `SELECT p.id, p.title FROM relationships r
     JOIN nodes p ON p.id = r.resolved_target_id
     JOIN node_types t ON t.node_id = p.id AND t.schema_type = ?
     WHERE r.source_id = ? AND p.id != r.source_id
     GROUP BY p.id
     ORDER BY MIN(r.rel_type = 'wiki-link'), p.title`,
  ).all(projectType, nodeId);
  return [...(own ? [own] : []), ...filed].map(row => ({ id: row.id, title: row.title ?? row.id }));
}

/**
 * Why the source notes' dates rule out a verdict that would replace the candidate, or null when
 * they don't. Callers keep both. "update" and "contradict" keep the new memory and expire the
 * candidate, which is only right when the new one is the later word. The memory sweep works newest
 * note first, so in a backfill the "new" memory is usually the older fact, and the model sees
 * neither date (#349). A "contradict" needs a strictly later note: the model can see that two
 * memories conflict but not which is right, and a date tie gives it nothing to go on (#351). An
 * "update" on the same date stands, because it must already cover everything the candidate says.
 * A new memory with no dated note leaves the verdict alone, so chat corrections still work. A
 * candidate drawn from a chat (the conversation sweep's) is dated by its write, which is when it
 * was said: a fact from an old note read today must not replace what a chat said last week. What a
 * note says now is a later word than what it said before (`readAgain`), on whatever day it is dated.
 */
export function noteDateBlock(
  db: Database.Database,
  operation: 'update' | 'contradict',
  evidence: MemoryEvidence | undefined,
  candidate: SourceOf & Pick<MemoryRow, 'created_at'> | null | undefined,
): 'from an earlier note' | 'from a same-day note' | null {
  if (candidate && readAgain(db, candidate, evidence)) return null;
  const newDate = evidenceNoteDate(db, evidence?.node_id);
  const candidateDate = candidateSourceDay(db, candidate);
  if (newDate === null || candidateDate === null) return null;
  if (newDate < candidateDate) return 'from an earlier note';
  return operation === 'contradict' && newDate === candidateDate ? 'from a same-day note' : null;
}

type SourceOf = Pick<MemoryRow, 'evidence_kind' | 'evidence_node_id' | 'evidence_ref' | 'evidence_hash'>;

/** Whether a memory was drawn from this same note or chat, as it read before. Of a note, what it says now is
 *  the later word: a reading that comes in late may be the older of the two (Codex, #930). */
function readAgain(db: Database.Database, row: SourceOf, evidence: MemoryEvidence | undefined): boolean {
  if (evidence?.hash === undefined || row.evidence_hash === null || row.evidence_hash === evidence.hash || row.evidence_kind !== evidence.kind) return false;
  return evidence.kind === 'note'
    ? row.evidence_node_id === evidence.node_id && db.prepare('SELECT content_hash FROM nodes WHERE id = ?').pluck().get(evidence.node_id) === evidence.hash
    : evidence.kind === 'conversation' && evidence.ref !== undefined && row.evidence_ref?.split('#')[0] === evidence.ref.split('#')[0];
}

/**
 * The day a candidate memory's source is from, for `noteDateBlock`: its note's date for a note
 * memory (null when the note has none), else the day it was written. A chat memory is written
 * hours after the chat, so its write is when it was said.
 */
function candidateSourceDay(
  db: Database.Database,
  candidate: Pick<MemoryRow, 'evidence_kind' | 'evidence_node_id' | 'created_at'> | null | undefined,
): string | null {
  if (!candidate) return null;
  if (candidate.evidence_kind === 'note') return evidenceNoteDate(db, candidate.evidence_node_id);
  return candidate.created_at.slice(0, 10);
}

/**
 * Whether a source came after the owner's word on a memory, so that it may be news to them: its
 * note's day against the day they spoke, in the owner's zone. On the same day the note's own creation
 * decides, since a note they had already written is what they were ruling on; so it does for a note with
 * no day, however often it is read again (Codex, #920). A chat read again
 * later (the conversation sweep) is from when it was last held, and the chat they ruled in is never
 * news: had they changed their mind there, that would be their word too. Anything else is from when
 * it was written.
 */
export function newerThanWord(
  db: Database.Database,
  word: OwnerWord,
  source: { nodeId: string | null | undefined; ref?: string | null | undefined; at: string },
): boolean {
  const spokenAt = Date.parse(word.at);
  const noteDay = evidenceNoteDate(db, source.nodeId);
  const madeSince = (): boolean => {
    const created = db.prepare<[string], { created_at: number | null }>('SELECT created_at FROM nodes WHERE id = ?').get(source.nodeId!)?.created_at;
    return created !== null && created !== undefined && created > spokenAt;
  };
  if (noteDay === null) {
    if (source.ref == null) return source.nodeId == null ? source.at > word.at : madeSince();
    const chat = source.ref.replace(/#\d+$/, '');
    if (word.ref !== undefined && word.ref.replace(/#\d+$/, '') === chat) return false;
    // A ref that names one message is stamped by the chat as it is held.
    const held = chat === source.ref ? conversationHeldAt(db, chat) : undefined;
    return (held !== undefined && held < source.at ? held : source.at) > word.at;
  }
  const spoken = Number.isFinite(spokenAt) ? calendarDate(spokenAt, wikiTimeZone(db)) : word.at.slice(0, 10);
  return noteDay === spoken ? madeSince() : noteDay > spoken;
}

/** When a stored chat was last held; undefined for one the vault does not keep. */
function conversationHeldAt(db: Database.Database, id: string): string | undefined {
  try {
    return db.prepare<[string], { updated_at: string }>('SELECT updated_at FROM conversations WHERE id = ?').get(id)?.updated_at;
  } catch {
    return undefined; // a database that keeps no chats
  }
}

/** candidates MUST be sorted ascending by distance. */
export function decideTier(
  candidates: MemoryCandidate[],
  nearDup: number = MEMORY_NEAR_DUP,
  unrelated: number = MEMORY_UNRELATED,
): TierDecision {
  if (candidates.length === 0) return { tier: 'add' };
  const nearest = candidates[0]!.distance;
  if (nearest < nearDup) return { tier: 'duplicate' };
  if (nearest > unrelated) return { tier: 'add' };
  return {
    tier: 'gray',
    candidates: candidates.filter((c) => c.distance >= nearDup && c.distance <= unrelated),
  };
}

// Large k for the dedup KNN — see memories.ts for the rationale (needs every
// same-source neighbor within striking distance, not just the global top few).
const MEMORY_DEDUP_K = 200;
export { MEMORY_DEDUP_K };
// How many memories_fts candidates to inspect for the embedder-unavailable
// near-exact fallback check.
const FTS_DEDUP_CANDIDATES = 5;
/** With subjects given, the text-only check reads this many: copies kept apart (the same words
 *  about other companies) must not hide this one's duplicate behind them (Codex, #726). */
const FTS_DEDUP_CANDIDATES_WITH_SUBJECTS = 100;

// ---------------------------------------------------------------------------
// Pure helpers (kept module-level for reuse by tests + the projection path)
// ---------------------------------------------------------------------------

export function toMemory(row: MemoryRow): Memory {
  const word = ownerWordOf(row);
  const question = openQuestionOf(row);
  return {
    id: row.id,
    source: row.source,
    scope: row.scope === 'node' ? 'node' : 'vault',
    node_id: row.node_id,
    content: row.content,
    category: row.category,
    metadata: row.metadata_json !== null ? (JSON.parse(row.metadata_json) as Record<string, unknown>) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    expired_at: row.expired_at,
    valid_at: row.valid_at,
    invalid_at: row.invalid_at,
    superseded_by: row.superseded_by,
    evidence_kind: row.evidence_kind,
    evidence_node_id: row.evidence_node_id,
    evidence_hash: row.evidence_hash,
    evidence_ref: row.evidence_ref,
    expire_reason: row.expire_reason,
    changed_by: row.changed_by ?? null,
    ...(word !== null ? { owner_word: word } : {}),
    ...(question !== null ? { open_question: question } : {}),
    ...(row.always_show === 1 ? { always_show: true as const } : {}),
  };
}

/**
 * Record the chat client that just wrote a memory row (#532). Call inside the write's
 * transaction, and only with a client: a write by the suite itself leaves the column alone.
 */
export function markChangedBy(db: Database.Database, memoryId: number, changedBy: string): void {
  db.prepare('UPDATE memories SET changed_by = ? WHERE id = ?').run(changedBy, memoryId);
}

/** Lowercase + collapse whitespace, for the embedder-unavailable near-exact dedup check. */
export function normalizeForDedup(text: string): string {
  return text.toLowerCase().trim().replace(/\s+/g, ' ');
}

export function floatsToBytes(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

export function sameScopeBucket(
  row: Pick<MemoryRow, 'scope' | 'node_id'>,
  scope: string,
  nodeId: string | undefined,
): boolean {
  if (scope === 'node') return row.scope === 'node' && row.node_id === (nodeId ?? null);
  return row.scope !== 'node';
}

interface VecDedupHit extends SourceOf {
  id: number;
  content: string;
  category: string | null;
  source: string;
  scope: string;
  node_id: string | null;
  valid_at: string | null;
  expired_at: string | null;
  invalid_at: string | null;
  evidence_node_id: string | null;
  updated_at: string;
  expire_reason: string | null;
  owner_word_json: string | null;
  distance: number;
}

interface InsertMemoryInput {
  source: string;
  scope: string;
  node_id: string | null;
  content: string;
  category: string | null;
  metadata_json: string | null;
  created_at: string;
  updated_at: string;
  valid_at: string;
  evidence_kind: string;
  evidence_node_id: string | null;
  evidence_hash: string | null;
  evidence_ref: string | null;
}

// ---------------------------------------------------------------------------
// Row-level operations (transactional helpers; kept as pure functions so the
// service and the receipt-backed ingest path can compose them inside one txn)
// ---------------------------------------------------------------------------

export function getMemoryRow(db: Database.Database, id: number): MemoryRow | undefined {
  return db.prepare<[number], MemoryRow>('SELECT * FROM memories WHERE id = ?').get(id);
}

export function insertMemoryRow(db: Database.Database, input: InsertMemoryInput): number {
  const result = db.prepare(
    `INSERT INTO memories (source, scope, node_id, content, category, metadata_json, created_at, updated_at, valid_at,
                           evidence_kind, evidence_node_id, evidence_hash, evidence_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.source,
    input.scope,
    input.node_id,
    input.content,
    input.category,
    input.metadata_json,
    input.created_at,
    input.updated_at,
    input.valid_at,
    input.evidence_kind,
    input.evidence_node_id,
    input.evidence_hash,
    input.evidence_ref,
  );
  return Number(result.lastInsertRowid);
}

export function insertMemoryVector(db: Database.Database, memoryId: number, vec: Float32Array): number {
  const result = db.prepare<[Uint8Array]>('INSERT INTO memory_embedding_vec (vector) VALUES (?)').run(floatsToBytes(vec));
  const vecId = Number(result.lastInsertRowid);
  db.prepare('UPDATE memories SET vec_id = ? WHERE id = ?').run(vecId, memoryId);
  return vecId;
}

/**
 * Put the owner's word on a memory as it stands, keeping an earlier word or an open question it
 * replaces in the history. Call inside the change's transaction.
 */
export function recordOwnerWord(db: Database.Database, id: number, word: OwnerWord, now: string): void {
  const before = getMemoryRow(db, id);
  const previous = {
    ...(before?.owner_word_json ? { owner_word: ownerWordOf(before) } : {}),
    ...(before?.open_question_json ? { open_question: openQuestionOf(before) } : {}),
  };
  if (word.act === 'confirmed' || Object.keys(previous).length > 0) {
    recordMemoryHistory(db, id, 'owner', `${word.act.replace('_', ' ')} by the user (${word.via})`, previous, now);
  }
  writeOwnerWord(db, id, word);
}

/** Put a new word of the owner's on a memory whose text stands. Call inside a transaction. */
export function restateMemory(db: Database.Database, id: number, word: OwnerWord, now: string): void {
  recordOwnerWord(db, id, word, now);
  db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(now, id);
}

const isSettled = (row: MemoryRow | undefined): boolean => row !== undefined && ownerWordOf(row) !== null;

/** Refuse a change to a memory the owner settled, unless the change is their word too. */
function assertNotSettled(row: MemoryRow | undefined, owner: OwnerWord | undefined): void {
  const word = row && owner === undefined ? ownerWordOf(row) : null;
  if (row && word) throw new OwnerSettledError(row.id, word);
}

/**
 * Retire a live memory row. Returns false when it was already expired (no-op). One the owner settled
 * is retired only by their own word (`owner`); anything else throws `OwnerSettledError`.
 */
export function expireMemoryRow(
  db: Database.Database,
  id: number,
  opts: { reason: string; supersededBy?: number | undefined; invalidAt?: string | undefined; now: string; owner?: OwnerWord | undefined; /** What supersedes it says the same. */ sameFact?: boolean | undefined },
): boolean {
  const current = getMemoryRow(db, id);
  if (current?.expired_at === null) assertNotSettled(current, opts.owner);
  const result = db.prepare(
    `UPDATE memories
     SET expired_at = ?, expire_reason = ?,
         invalid_at = COALESCE(?, invalid_at),
         superseded_by = COALESCE(?, superseded_by),
         updated_at = ?
     WHERE id = ? AND expired_at IS NULL`,
  ).run(opts.now, opts.reason, opts.invalidAt ?? null, opts.supersededBy ?? null, opts.now, id);
  if (result.changes === 1) followQuestions(db, id, opts.supersededBy, opts.now, opts.sameFact ?? opts.reason.startsWith('duplicate-of:'));
  return result.changes === 1;
}

/**
 * A memory is gone, or over: a question it raised about another goes to what says the same in its place.
 * Where nothing does it is closed, as it is where that other one replaced it, and the memory it was about
 * is checked again: what replaced it may say something else (Codex, #931). One retired before it keeps
 * its question, for the undo of both.
 */
function followQuestions(db: Database.Database, id: number, next: number | undefined, now: string, sameFact = false): void {
  const asked = db.prepare(
    `UPDATE memories SET open_question_json = CASE WHEN @same AND id <> @next THEN json_set(open_question_json, '$.memory_id', @next) END
      WHERE expired_at IS NULL AND open_question_json IS NOT NULL AND json_valid(open_question_json) AND json_extract(open_question_json, '$.memory_id') = @id RETURNING id, invalid_at`,
  ).all({ next: next ?? null, id, same: sameFact && next !== undefined ? 1 : 0 }) as Array<Pick<MemoryRow, 'id' | 'invalid_at'>>;
  if (sameFact && next !== undefined) return;
  markDue(db, asked.filter((row) => row.id !== next && row.invalid_at === null).map((row) => ({ memory_id: row.id, why: 'what raised a question about it has changed' })), now);
}

/**
 * The end a memory's fact gets from another date (its replacement's, a verdict's), held to no
 * earlier than the memory's own start (`valid_at`, else when it was written): a fact cannot end
 * before it was true. A replacement drawn from an older note carries an older date, though the
 * judge read it as the later state in most such pairs measured on production (2026-12-22: 30 of
 * the 166 memories retired as contradicted, 16 of them "changed over time"); one dated 2010 would
 * otherwise end a fact a 2026 note stated in 2010. An `invalid_at` a caller gives is not held.
 */
export function endNoEarlierThanStart(memory: Pick<MemoryRow, 'valid_at' | 'created_at'>, at: string): string {
  const start = memory.valid_at ?? memory.created_at;
  return at < start ? start : at;
}

/**
 * End a live memory's fact (#903): it was true and changed. The memory stays live, read as true
 * until `invalidAt`, with `supersededBy` naming the memory that said so; a history row keeps what
 * the end cleared, so bringing it back restores it. Returns false when the memory is expired, gone
 * or already ended (no-op). As with `expireMemoryRow`, one the owner settled ends only by their word.
 * Call inside the change's transaction.
 */
export function endMemoryRow(
  db: Database.Database,
  id: number,
  opts: {
    invalidAt: string; supersededBy?: number | undefined; reason: string | null; now: string; owner?: OwnerWord | undefined;
    /** Ended by the memory check: what its history row keeps for the undo. */
    check?: Record<string, unknown> | undefined;
  },
): boolean {
  const current = getMemoryRow(db, id);
  if (!current || current.expired_at !== null || current.invalid_at !== null) return false;
  assertNotSettled(current, opts.owner);
  recordMemoryHistory(db, id, opts.check ? 'checked' : 'ended', opts.reason, { ...opts.check, invalid_at: null, superseded_by: current.superseded_by }, opts.now);
  const result = db.prepare(
    `UPDATE memories SET invalid_at = ?, superseded_by = COALESCE(?, superseded_by), updated_at = ?
     WHERE id = ? AND expired_at IS NULL AND invalid_at IS NULL`,
  ).run(opts.invalidAt, opts.supersededBy ?? null, opts.now, id);
  if (result.changes === 1) followQuestions(db, id, opts.supersededBy, opts.now);
  return result.changes === 1;
}

/**
 * Version a live memory: mint a new row carrying the old row's identity
 * (source/scope/node_id, evidence unless overridden), then expire the old row
 * with superseded_by → new. The one lineage-preserving way content changes.
 * `vec` (if provided) must be embedded by the caller BEFORE calling — the
 * transaction callback must stay synchronous.
 */
export function versionMemory(
  db: Database.Database,
  old: MemoryRow,
  input: {
    content: string; category: string | null; metadataJson: string | null; evidence?: MemoryEvidence | undefined; now: string;
    /** The chat client whose edit this version is; never carried over from the old row. */
    changedBy?: string | undefined;
    /** When the new version became true; `now` without it. A create's update verdict passes its
     *  source note's date (`noteDatedValidAt`, #706). */
    validAt?: string | undefined;
    /** The new text also says what the old one said, so the old one's sources hold for it. Always so
     *  without new evidence. */
    keepSources?: boolean | undefined;
    /** The owner's word the new version rests on. A `corrected` one is put on the old version too:
     *  its text is what they ruled out. Without it, a memory they settled throws `OwnerSettledError`. */
    owner?: OwnerWord | undefined;
    /** The same fact in other words. */
    sameFact?: boolean | undefined;
  },
  vec?: Float32Array,
): number {
  const txn = db.transaction(() => {
    const newId = insertMemoryRow(db, {
      source: old.source,
      scope: old.scope,
      node_id: old.node_id,
      content: input.content,
      category: input.category,
      metadata_json: input.metadataJson,
      created_at: input.now,
      updated_at: input.now,
      valid_at: input.validAt ?? input.now,
      evidence_kind: input.evidence?.kind ?? old.evidence_kind,
      evidence_node_id: input.evidence ? input.evidence.node_id ?? null : old.evidence_node_id,
      evidence_hash: input.evidence ? input.evidence.hash ?? null : old.evidence_hash,
      evidence_ref: input.evidence ? input.evidence.ref ?? null : old.evidence_ref,
    });
    if (vec) insertMemoryVector(db, newId, vec);
    if (input.changedBy !== undefined) markChangedBy(db, newId, input.changedBy);
    // The new version is about what the old one was about (#554).
    carrySubjects(db, old.id, newId, input.now);
    carryAttention(db, old.id, newId);
    if (input.evidence) addSource(db, newId, input.evidence, input.now);
    if (input.keepSources || !input.evidence) carrySources(db, old, newId, input.now);
    // A new version of an ended fact (#903: its text fixed in a chat or the memory note) is still
    // the fact that ended: it keeps the end and the memory that ended it, read from the row now.
    const ended = getMemoryRow(db, old.id);
    if (ended && ended.expired_at === null && ended.invalid_at !== null) {
      db.prepare('UPDATE memories SET invalid_at = ?, superseded_by = ? WHERE id = ?').run(ended.invalid_at, ended.superseded_by, newId);
    }
    if (!expireMemoryRow(db, old.id, { reason: 'superseded-by-update', supersededBy: newId, now: input.now, owner: input.owner, sameFact: input.sameFact })) {
      throw new Error(`memory ${old.id} was expired concurrently — versioning aborted`);
    }
    if (input.owner !== undefined) {
      writeOwnerWord(db, newId, input.owner);
      if (input.owner.act === 'corrected') recordOwnerWord(db, old.id, input.owner, input.now);
    }
    return newId;
  });
  return txn();
}

export function addTemporalReadConditions(
  conditions: string[],
  args: unknown[],
  params: { include_superseded?: boolean | undefined; as_of?: string | undefined },
  qualifier = '',
): void {
  const p = qualifier ? `${qualifier}.` : '';
  if (params.as_of !== undefined) {
    conditions.push(`${p}created_at <= ?`);
    args.push(params.as_of);
    conditions.push(`(${p}expired_at IS NULL OR ${p}expired_at > ?)`);
    args.push(params.as_of);
    conditions.push(`(${p}valid_at IS NULL OR ${p}valid_at <= ?)`);
    args.push(params.as_of);
    conditions.push(`(${p}invalid_at IS NULL OR ${p}invalid_at > ?)`);
    args.push(params.as_of);
  } else if (params.include_superseded !== true) {
    conditions.push(`${p}expired_at IS NULL`);
  }
}

export function lineageOf(db: Database.Database, id: number): MemoryRow[] {
  const byId = db.prepare<[number], MemoryRow>('SELECT * FROM memories WHERE id = ?');
  const bySupersededBy = db.prepare<[number], MemoryRow>(
    'SELECT * FROM memories WHERE superseded_by = ? ORDER BY id DESC LIMIT 1',
  );
  const requested = byId.get(id);
  if (!requested) return [];

  const seen = new Set<number>();
  const chain: MemoryRow[] = [requested];
  seen.add(requested.id);

  let cur: MemoryRow | undefined = requested;
  while (cur) {
    const previous = bySupersededBy.get(cur.id);
    if (!previous || seen.has(previous.id)) break;
    seen.add(previous.id);
    chain.unshift(previous);
    cur = previous;
  }

  let nextId = requested.superseded_by;
  while (nextId !== null && !seen.has(nextId)) {
    const next = byId.get(nextId);
    if (!next) break;
    seen.add(next.id);
    chain.push(next);
    nextId = next.superseded_by;
  }

  return chain;
}

/** A failed consolidation call's reason for callers: the provider's text
 *  with URLs removed (a provider's key-management link names the key) and its length capped. */
export function consolidationFailureReason(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error))
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

function parseMetadata(json: string): Record<string, unknown> {
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Append one in-place change to a memory's history (#300). Call inside the change's transaction. */
export function recordMemoryHistory(
  db: Database.Database,
  memoryId: number,
  change: MemoryHistoryEntry['change'],
  reason: string | null,
  previous: Record<string, unknown>,
  now: string,
): void {
  db.prepare(
    'INSERT INTO memory_history (memory_id, changed_at, change, reason, previous_json) VALUES (?, ?, ?, ?, ?)',
  ).run(memoryId, now, change, reason, JSON.stringify(previous));
}

/** A memory's in-place changes, oldest first. */
export function memoryHistory(db: Database.Database, memoryId: number): MemoryHistoryEntry[] {
  const rows = db.prepare<[number], { changed_at: string; change: string; reason: string | null; previous_json: string }>(
    'SELECT changed_at, change, reason, previous_json FROM memory_history WHERE memory_id = ? ORDER BY id ASC',
  ).all(memoryId);
  return rows.map((r) => ({
    changed_at: r.changed_at,
    change: r.change as MemoryHistoryEntry['change'],
    reason: r.reason,
    previous: parseMetadata(r.previous_json),
  }));
}

function err(code: string, message: string, details?: Record<string, unknown>): ServiceError {
  return details ? { code, message, details } : { code, message };
}

function ok<T>(data: T): ServiceResult<T> {
  return { ok: true, data };
}

/** The refusal of a change to a memory the owner settled; `open`: they are now to be asked about it. */
function settledError(id: number, word: OwnerWord, open = false): ServiceError {
  return err('CONFLICT', ownerSettledMessage(id, word), { owner_settled: true, owner_word: word, ...(open ? { open_question: true } : {}) });
}

/** A write's failure as the caller sees it. */
function writeError(e: unknown): ServiceError {
  if (e instanceof OwnerSettledError) return settledError(e.memoryId, e.word);
  return err('INTERNAL_ERROR', e instanceof Error ? e.message : String(e));
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface MemoryServiceDeps {
  embedder?: Embedder | undefined;
  consolidator?: MemoryConsolidator | undefined;
  /** The #775 trial's recorder: scores merge decisions beside their verdicts, changing none. */
  mergeScores?: MergeScoreRecorder | undefined;
  /** The settings folder, whose notes give a question no lines. */
  settingsDir?: string | undefined;
}

/** SQLite errors a bad FTS5 query string raises; a hyphen or `word:` reads as a column filter. */
/** Newest first by when each memory became true (#706), so a fact from an old note read today
 *  ranks with its note's day rather than ahead of newer facts. `created_at` only breaks ties and
 *  stands in where a row has no `valid_at`. */
const NEWEST_FIRST = `${memoryRecencySql('m')} DESC, m.created_at DESC, m.id DESC`;

const FTS_QUERY_ERROR = /fts5|no such column|syntax error|unterminated string|unknown special query/i;

/** The columns of `memories_fts`, which a search may name as a column filter (`category:preference`). */
const MEMORY_FTS_COLUMNS: ReadonlySet<string> = new Set(['content', 'category']);

/**
 * The search string with each bare term that contains a hyphen or a colon put in double quotes
 * (#558). FTS5 reads `vault-engine` and `word:` as column filters, so they failed with "no such
 * column"; quoted, the term matches as a phrase, as the tokenizer splits it. A filter on a real
 * column (`category:preference`, `-content:draft`, `category:`) is kept, with only its term quoted
 * when that has punctuation. Quoted phrases, AND/OR/NOT/NEAR, parentheses and a trailing `*` prefix
 * marker are kept too.
 */
export function quoteFtsPunctuatedTerms(query: string): string {
  return query.replace(/"[^"]*"?|[^\s"()]+/g, (token) => {
    if (token.startsWith('"')) return token;
    const column = /^(-?)([^:]+):(.*)$/u.exec(token);
    if (column && MEMORY_FTS_COLUMNS.has(column[2]!.toLowerCase())) {
      const term = column[3]!;
      return `${column[1]}${column[2]}:${term === '' ? '' : quoteTerm(term)}`;
    }
    return quoteTerm(token);
  });
}

/** One bare term, quoted when it has a hyphen or a colon; a trailing `*` stays outside the quotes. */
function quoteTerm(term: string): string {
  if (!/[-:]/.test(term)) return term;
  const prefix = term.endsWith('*');
  const body = prefix ? term.slice(0, -1) : term;
  return `"${body}"${prefix ? '*' : ''}`;
}

export class MemoryService {
  private readonly db: Database.Database;
  private readonly embedder?: Embedder;
  private readonly consolidator?: MemoryConsolidator;
  private readonly mergeScores?: MergeScoreRecorder;
  private readonly settingsDir: string | undefined;
  private readonly lineVectors: LineVectors | undefined;

  private readonly stmtGetById: Database.Statement<[number], MemoryRow>;
  private readonly stmtDeleteVec: Database.Statement<[number]>;
  private readonly stmtVecDedupKnn: Database.Statement<[Uint8Array, number], VecDedupHit>;
  private readonly stmtFtsDedupCandidates: Database.Statement<[string, string, number], MemoryRow>;
  private readonly stmtDeleteMemory: Database.Statement<[number]>;
  private readonly stmtSettled: Database.Statement<[], MemoryRow>;

  constructor(db: Database.Database, deps: MemoryServiceDeps = {}) {
    this.settingsDir = deps.settingsDir;
    this.lineVectors = deps.embedder ? new LineVectors(deps.embedder) : undefined;
    this.db = db;
    this.embedder = deps.embedder;
    this.consolidator = deps.consolidator;
    this.mergeScores = deps.mergeScores;
    this.stmtGetById = db.prepare<[number], MemoryRow>('SELECT * FROM memories WHERE id = ?');
    this.stmtDeleteVec = db.prepare<[number]>('DELETE FROM memory_embedding_vec WHERE id = ?');
    this.stmtVecDedupKnn = db.prepare<[Uint8Array, number], VecDedupHit>(
      `SELECT m.id, m.content, m.category, m.source, m.scope, m.node_id, m.valid_at, m.expired_at, m.invalid_at, m.evidence_node_id,
              m.evidence_kind, m.evidence_ref, m.evidence_hash, m.updated_at, m.expire_reason, m.owner_word_json, v.distance
       FROM memory_embedding_vec v
       JOIN memories m ON m.vec_id = v.id
       WHERE v.vector MATCH ? AND k = ?`,
    );
    this.stmtFtsDedupCandidates = db.prepare<[string, string, number], MemoryRow>(
      `SELECT m.*
       FROM memories_fts f
       JOIN memories m ON m.id = f.rowid
       WHERE memories_fts MATCH ? AND m.source = ? AND m.expired_at IS NULL AND m.invalid_at IS NULL
       ORDER BY rank
       LIMIT ?`,
    );
    this.stmtDeleteMemory = db.prepare<[number]>('DELETE FROM memories WHERE id = ?');
    this.stmtSettled = db.prepare<[], MemoryRow>('SELECT * FROM memories WHERE owner_word_json IS NOT NULL ORDER BY id DESC');
  }

  get database(): Database.Database {
    return this.db;
  }

  get hasEmbedder(): boolean {
    return this.embedder !== undefined;
  }

  /** What the nightly check reads (memory plan step 4). Null without an embedder: it can't tell what is close. */
  async checkReader(): Promise<CheckReader | null> {
    return this.embedder && this.lineVectors ? CheckReader.open(this.db, { embedder: this.embedder, lineVectors: this.lineVectors, settingsDir: this.settingsDir }) : null;
  }

  /** Carry out the check's verdicts (`check-pass.ts`). */
  async applyChecks(run: string, verdicts: readonly CheckVerdict[], opts: { dryRun?: boolean | undefined } = {}): Promise<CheckResult[]> {
    const { embedder } = this;
    if (!embedder) throw new Error('no embedder is available');
    return applyChecks(this.db, run, verdicts, {
      embed: (text) => embedder.embedQuery(text), ruledOut: (content, linked) => this.answeredByOwner(content, linked, undefined)?.refusal !== undefined,
    }, opts);
  }

  /** Memories with their subjects (#554). */
  withSubjects<T extends Memory>(memories: T[]): T[] {
    const subjects = subjectsOf(this.db, memories.map(memory => memory.id));
    return memories.map(memory => ({ ...memory, subjects: subjects.get(memory.id) ?? [] }));
  }

  private withSubjectsOf<T extends Memory>(memory: T): T {
    return this.withSubjects([memory])[0]!;
  }

  /**
   * Caller input resolved to subjects, with a warning for names no note answers to yet and
   * names several do (#554). An error when there are too many.
   */
  private resolveSubjectInput(
    inputs: readonly string[] | undefined, warnings: MemoryWarning[],
    opts: { setBy: SubjectSetBy; evidenceNodeId: string | null | undefined },
  ): ResolvedSubject[] | ServiceError | undefined {
    if (inputs === undefined) return undefined;
    if (inputs.length > MAX_SUBJECTS) return err('INVALID_PARAMS', `subjects takes at most ${MAX_SUBJECTS} names`);
    const index = EntityIndex.build(this.db);
    const resolved = resolveSubjects(this.db, index, inputs, opts);
    const held = resolved.filter(subject => subject.held).map(subject => `"${subject.name}"`);
    const unresolved = resolved.filter(subject => subject.status === 'unresolved' && !subject.held).map(subject => `"${subject.name}"`);
    if (held.length > 0) {
      warnings.push({
        code: 'MEMORY_SUBJECT_UNRESOLVED', severity: 'warning',
        message: `${held.join(', ')}: a one-word name links to a person's note only when the memory's source note links that note, so ${held.length === 1 ? 'it is' : 'they are'} kept as ${held.length === 1 ? 'a name' : 'names'}. Give the full name, or the note's title or vault path.`,
      });
    }
    const ambiguous = resolved.filter(subject => subject.status === 'ambiguous').map(subject => `"${subject.name}"`);
    if (unresolved.length > 0) {
      const kinds = entityKinds(getVaultSettings(this.db));
      warnings.push({
        code: 'MEMORY_SUBJECT_UNRESOLVED', severity: 'warning',
        message: kinds.length === 0
          ? `no type of note is set for memories to be about (the vault map's entityTypes, or its person, company and project types, are none), so ${unresolved.join(', ')} ${unresolved.length === 1 ? 'is' : 'are'} kept as names only`
          : `no ${kinds.join(', ')} note answers to ${unresolved.join(', ')} yet: kept as ${unresolved.length === 1 ? 'a name' : 'names'}, matched once such a note does`,
      });
    }
    if (ambiguous.length > 0) {
      warnings.push({
        code: 'MEMORY_SUBJECT_UNRESOLVED', severity: 'warning',
        message: `several notes answer to ${ambiguous.join(', ')}: kept as ${ambiguous.length === 1 ? 'a name linked to none of them' : 'names linked to none of them'}. Name the note by its title or vault path to link it.`,
      });
    }
    return resolved;
  }

  // -------------------------------------------------------------------------
  // vector backfill (#300)
  // -------------------------------------------------------------------------

  /**
   * Embed live memories that have no vector — created while the Engine ran without an
   * embedder — so vector dedup and the nightly check can see them. Walks them in id order in
   * small batches, attaches a vector only to a row that still lacks one, and stops after
   * three consecutive embed failures (the embedder is down; the next start retries).
   * Content never changes in place, so a vector embedded outside the transaction still
   * matches its row.
   */
  async backfillVectors(opts: { batchSize?: number } = {}): Promise<VectorBackfillResult> {
    const countRemaining = () => (this.db.prepare(
      'SELECT COUNT(*) AS c FROM memories WHERE expired_at IS NULL AND vec_id IS NULL',
    ).get() as { c: number }).c;
    if (!this.embedder) return { embedded: 0, failed: 0, remaining: countRemaining() };
    const batchSize = opts.batchSize ?? 50;
    const nextBatch = this.db.prepare<[number, number], { id: number; content: string }>(
      'SELECT id, content FROM memories WHERE expired_at IS NULL AND vec_id IS NULL AND id > ? ORDER BY id LIMIT ?',
    );
    let lastId = 0;
    let embedded = 0;
    let failed = 0;
    let consecutiveFailures = 0;
    for (;;) {
      const rows = nextBatch.all(lastId, batchSize);
      if (rows.length === 0) break;
      for (const row of rows) {
        lastId = row.id;
        let vec: Float32Array;
        try {
          vec = await this.embedder.embedQuery(row.content);
        } catch (e) {
          failed += 1;
          consecutiveFailures += 1;
          console.warn(`[memories] vector backfill: memory ${row.id} not embedded: ${e instanceof Error ? e.message : String(e)}`);
          // A model that didn't start does no better on the next memory (#1098).
          if (consecutiveFailures >= 3 || e instanceof EmbedderUnavailableError) return { embedded, failed, remaining: countRemaining() };
          continue;
        }
        consecutiveFailures = 0;
        const attached = this.db.transaction(() => {
          const current = getMemoryRow(this.db, row.id);
          if (!current || current.vec_id !== null || current.content !== row.content) return false;
          insertMemoryVector(this.db, row.id, vec);
          return true;
        })();
        if (attached) embedded += 1;
      }
    }
    return { embedded, failed, remaining: countRemaining() };
  }

  // -------------------------------------------------------------------------
  // create-memory
  // -------------------------------------------------------------------------

  /**
   * The write, then the free match (#738) for the memory it wrote or kept when that memory has no
   * subjects: chat, wiki builds and the memory note's new blocks name none, and a subject set should
   * hold their memories without anyone tidying up. Best effort: a match that fails is
   * logged and the write stands.
   */
  async create(params: CreateMemoryArgs): Promise<{ result: ServiceResult<CreateMemoryOk>; warnings: MemoryWarning[] }> {
    const trial: { judged?: Omit<CreateMergeScore, 'memoryId'> } = {};
    const written = await this.createUnmatched(params, trial);
    if (!written.result.ok) return written;
    const data = written.result.data;
    // Scored after the answer is in hand, so the trial never delays a create (#775).
    if (trial.judged) this.mergeScores?.recordCreate({ ...trial.judged, memoryId: data.operation === 'noop' ? null : data.id });
    try {
      if (matchNewMemorySubjects(this.db, data.id) > 0) {
        const row = this.stmtGetById.get(data.id);
        if (row) {
          const fresh = this.withSubjectsOf(toMemory(row));
          return { ...written, result: ok({ ...data, subjects: fresh.subjects, updated_at: fresh.updated_at }) };
        }
      }
    } catch (error) {
      console.warn(`[memories] subject match for memory ${data.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return written;
  }

  private async createUnmatched(
    params: CreateMemoryArgs,
    trial: { judged?: Omit<CreateMergeScore, 'memoryId'> },
  ): Promise<{ result: ServiceResult<CreateMemoryOk>; warnings: MemoryWarning[] }> {
    const warnings: MemoryWarning[] = [];
    try {
      if (params.scope === 'node' && !params.node_id) {
        return { result: { ok: false, error: err('INVALID_PARAMS', 'node_id is required when scope is "node"') }, warnings };
      }
      if (!params.evidence) {
        return {
          result: {
            ok: false,
            error: err(
              'INVALID_PARAMS',
              'evidence is required: kind "note" needs evidence.node_id + evidence.hash; kinds "conversation" and "curation-run" need evidence.ref (chat and curator clients stamp this automatically — do not fabricate it)',
            ),
          },
          warnings,
        };
      }
      const evidenceError = validateEvidence(params.evidence);
      if (evidenceError) return { result: { ok: false, error: err('INVALID_PARAMS', evidenceError) }, warnings };
      const setBy = params.subjects_set_by ?? 'tool';
      const subjects = this.resolveSubjectInput(params.subjects, warnings, { setBy, evidenceNodeId: params.evidence.node_id });
      if (subjects !== undefined && !Array.isArray(subjects)) return { result: { ok: false, error: subjects }, warnings };
      const evidenceFields = {
        evidence_kind: params.evidence.kind,
        evidence_node_id: params.evidence.node_id ?? null,
        evidence_hash: params.evidence.hash ?? null,
        evidence_ref: params.evidence.ref ?? null,
      };

      let vec: Float32Array | undefined;
      // The live memory closest to it, whatever its source.
      let likeIt: { id: number; distance: number } | undefined;
      let verdict: ConsolidationVerdict = { operation: 'add', reason: 'no similar memories' };
      // Why the consolidation call failed, when it did: the memory is then added unmerged and
      // put in line for the nightly check (#346).
      let consolidationFailure: string | undefined;
      // The consolidation call's cost, once one is made (#298); see CreateMemoryOk.
      let consolidationCost: number | null | undefined;
      // Where the nightly check runs, it compares memories: nothing but the same statement is turned
      // away here, and no model is asked. What the owner says still meets the merge check at once.
      const comparedTonight = params.owner === undefined && nightlyCheckRuns(this.db);
      let similar: { id: number; content: string }[] = [];
      // Look-alikes left out of the comparison because their subjects keep them apart (#718).
      let keptApart: number[] = [];
      // A memory the owner settled that the merge check would have changed (`owner-word.ts`): both
      // are kept, and when this one contradicts it, it is marked for the owner to be asked.
      let settled: { id: number; contradicts: boolean } | undefined;
      // A contradiction the owner has already answered: nothing is saved, and it says nothing for the memory it meets.
      let answered = false;
      const costed = <T extends object>(data: T): T => ({
        ...data,
        ...(consolidationCost === undefined ? {} : { consolidation_cost_usd: consolidationCost }),
        ...(keptApart.length === 0 ? {} : { kept_apart: keptApart }),
        ...(similar.length === 0 ? {} : { similar }),
        ...(settled === undefined ? {} : { owner_kept: [settled.id] }),
      });
      const ownLinked = linkedSubjects(subjects);
      if (params.owner === undefined) {
        const answered = this.answeredByOwner(params.content, ownLinked, params.evidence);
        if (answered?.refusal) return { result: { ok: false, error: answered.refusal }, warnings };
        // They said it is over and a newer source says it still holds: both are kept, and they are asked.
        if (answered) settled = { id: answered.id, contradicts: true };
      }
      if (this.embedder) {
        vec = await this.embedder.embedQuery(params.content);
        const bytes = floatsToBytes(vec);
        const rows = this.stmtVecDedupKnn.all(bytes, MEMORY_DEDUP_K);
        // An ended fact (#903) is settled: a new memory is never a repeat of it, nor its replacement.
        likeIt = rows.find((r) => r.expired_at === null && r.invalid_at === null);
        const sameBucket = rows.filter((r) => r.source === params.source && r.expired_at === null && r.invalid_at === null
          && sameScopeBucket(r, params.scope, params.node_id));
        // A look-alike about a different thing of the same kind is a different fact: it is never a
        // duplicate of this one and never offered for a merge verdict (#718).
        const apart = ownLinked.length > 0 ? SubjectGuard.build(this.db).keptApart(ownLinked, rows.map((r) => r.id)) : new Set<number>();
        keptApart = sameBucket.filter((r) => apart.has(r.id) && r.distance <= MEMORY_UNRELATED).map((r) => r.id);
        const live = sameBucket.filter((r) => !apart.has(r.id));
        const sourceNotes = new Map(live.map((r) => [r.id, r.evidence_node_id]));
        const candidates = live
          .map((r): MemoryCandidate => ({
            id: r.id,
            content: r.content,
            category: r.category,
            valid_at: r.valid_at,
            distance: r.distance,
          }))
          .sort((a, b) => a.distance - b.distance);
        // A date or a name corrected in a note reads almost as it did, so what the same note or chat
        // says now goes to the merge check instead of being turned away as a repeat.
        const closest = live.find((r) => r.id === candidates[0]?.id);
        const corrects = closest !== undefined && readAgain(this.db, closest, params.evidence) && statementOf(closest.content) !== statementOf(params.content);
        const nearDup = params.dedup_threshold ?? (comparedTonight || corrects ? Number.NEGATIVE_INFINITY : MEMORY_NEAR_DUP);
        const same = comparedTonight ? candidates.find((c) => statementOf(c.content) === statementOf(params.content)) : undefined;
        if (comparedTonight) {
          similar = rows.filter((r) => r.expired_at === null && r.invalid_at === null && r.distance <= SIMILAR.within
            && !apart.has(r.id) && (r.scope !== 'node' || sameScopeBucket(r, params.scope, params.node_id)))
            .slice(0, SIMILAR.most).map((r) => ({ id: r.id, content: r.content }));
        }
        const unrelated = MEMORY_UNRELATED;
        // The owner's words are never turned away as a near repeat, since two values of one fact read
        // almost alike: only the same words are one statement (`confirmRepeat`), and the merge check
        // reads the rest.
        const decision = same ? { tier: 'duplicate' as const } : decideTier(candidates, params.owner === undefined ? nearDup : Number.NEGATIVE_INFINITY, unrelated);
        if (params.owner !== undefined && candidates[0]) {
          const confirmed = this.confirmRepeat(params, candidates[0], subjects, setBy);
          if (confirmed) return { result: confirmed, warnings };
        }
        if (decision.tier === 'duplicate') {
          const best = same ?? candidates[0]!;
          // Two values of one fact read almost alike too, so only the same statement is one more source.
          if (statementOf(best.content) === statementOf(params.content)) addSource(this.db, best.id, params.evidence, new Date().toISOString());
          return {
            result: {
              ok: false,
              error: err('DUPLICATE_MEMORY', `A near-duplicate memory already exists in source "${params.source}" (cosine distance ${best.distance.toFixed(4)})`, {
                existing_id: best.id,
                content: best.content,
                distance: best.distance,
                dedup_method: 'vector',
              }),
            },
            warnings,
          };
        }
        if (decision.tier === 'gray' && comparedTonight) verdict = { operation: 'add', reason: 'the nightly check compares it' };
        else if (decision.tier === 'gray') {
          try {
            verdict = this.consolidator
              ? await this.consolidator.consolidate({
                  content: params.content,
                  category: params.category ?? null,
                  // Each memory's source note, so different contexts read as different facts (#352).
                  note: memoryNoteContext(this.db, params.evidence.node_id),
                  candidates: decision.candidates.map((c) => ({ ...c, note: memoryNoteContext(this.db, sourceNotes.get(c.id)) })),
                }, params.usage && {
                  service: params.usage.service,
                  runRef: params.usage.run_ref,
                  sourceRef: params.usage.source_ref,
                  conversationId: params.usage.conversation_id,
                  purpose: params.usage.purpose,
                })
              : { operation: 'add', reason: 'no consolidator' };
            if (this.consolidator) consolidationCost = verdict.costUsd ?? null;
            // The model's own verdict, before the guards below may keep both (#775).
            if (this.consolidator) {
              trial.judged = {
                content: params.content,
                candidates: decision.candidates,
                verdict: verdict.operation,
                targetId: verdict.target_id ?? null,
              };
            }
            // A candidate's subjects can change while the model call runs: ask the guard again on
            // what is stored now, before any merge is applied (Codex, #726). Nothing awaits between
            // here and the write.
            if (verdict.operation !== 'add' && verdict.target_id !== undefined && ownLinked.length > 0) {
              const guard = SubjectGuard.build(this.db);
              if (guard.apart(ownLinked, guard.linkedOf([verdict.target_id]).get(verdict.target_id) ?? [])) {
                keptApart = [...new Set([...keptApart, verdict.target_id])];
                verdict = {
                  operation: 'add',
                  reason: `subjects now keep it apart from candidate ${verdict.target_id}; both kept`,
                  ...(verdict.valid_at !== undefined ? { valid_at: verdict.valid_at } : {}),
                };
              }
            }
            const dated = verdict.valid_at !== undefined ? { valid_at: verdict.valid_at } : {};
            if ((verdict.operation === 'update' || verdict.operation === 'contradict') && verdict.target_id !== undefined) {
              // Ahead of the note-date guard: a claim older than the owner's word is one they have
              // already answered, so it is not saved beside it.
              const target = getMemoryRow(this.db, verdict.target_id);
              const word = target ? ownerWordOf(target) : null;
              const contradicts = verdict.operation === 'contradict';
              // What they say now outweighs what they said before: it ends that, as it would any memory.
              if (target && word && !(contradicts && params.owner !== undefined)) {
                if (contradicts && !newerThanWord(this.db, word, { nodeId: params.evidence.node_id, ref: params.evidence.ref, at: new Date().toISOString() })) {
                  verdict = { operation: 'noop', target_id: target.id, reason: ownerSettledMessage(target.id, word) };
                  answered = true;
                } else {
                  settled = { id: target.id, contradicts };
                  verdict = { operation: 'add', reason: `candidate ${target.id} is the user's own word; both kept`, ...dated };
                }
              }
            } else if (verdict.operation === 'noop' && params.owner !== undefined
              && (verdict.target_id === undefined || !isSettled(getMemoryRow(this.db, verdict.target_id)))) {
              // The owner's own words are kept as they said them, beside a memory of someone else's
              // that already says so. One of theirs that does is enough.
              verdict = { operation: 'add', reason: `said by the user; candidate ${verdict.target_id} says it too`, ...dated };
            }
            if ((verdict.operation === 'update' || verdict.operation === 'contradict') && verdict.target_id !== undefined) {
              const candidate = getMemoryRow(this.db, verdict.target_id);
              const blocked = candidate && noteDateBlock(this.db, verdict.operation, params.evidence, candidate);
              if (candidate && blocked) {
                verdict = {
                  operation: 'add',
                  reason: `${blocked} (candidate ${candidate.id}); both kept`,
                  ...(verdict.valid_at !== undefined ? { valid_at: verdict.valid_at } : {}),
                };
              }
            }
          } catch (e) {
            console.warn(`[memories] consolidation failed; falling back to add: ${e instanceof Error ? e.message : String(e)}`);
            verdict = { operation: 'add', reason: 'consolidation-failed' };
            if (e instanceof ConsolidationError) consolidationCost = e.costUsd;
            consolidationFailure = consolidationFailureReason(e);
            recordFallback(this.db, {
              service: 'memory-consolidation', failed: 'the consolidation model', fallback: 'added without merging',
              ...classifyFailure(consolidationFailure, { paid: true }), detail: consolidationFailure,
            });
            warnings.push({
              code: 'MEMORY_CONSOLIDATION_FAILED',
              severity: 'warning',
              message: `consolidation failed, so this memory was added without merging; the memory check compares it (check-memories): ${consolidationFailure}`,
            });
          }
        }
      } else {
        const matchQuery = buildFtsMatchQuery(params.content);
        const candidates = matchQuery
          ? this.stmtFtsDedupCandidates.all(matchQuery, params.source,
            ownLinked.length > 0 ? FTS_DEDUP_CANDIDATES_WITH_SUBJECTS : FTS_DEDUP_CANDIDATES).filter((r) => sameScopeBucket(r, params.scope, params.node_id))
          : [];
        const normalizedNew = normalizeForDedup(params.content);
        // The same subject rule without an embedder (Codex, #726): the same words about another
        // company are another fact.
        const textApart = ownLinked.length > 0 ? SubjectGuard.build(this.db).keptApart(ownLinked, candidates.map((r) => r.id)) : new Set<number>();
        const sameText = candidates.filter((r) => normalizeForDedup(r.content) === normalizedNew);
        keptApart = sameText.filter((r) => textApart.has(r.id)).map((r) => r.id);
        const exactHit = sameText.find((r) => !textApart.has(r.id));
        if (exactHit) {
          const confirmed = this.confirmRepeat(params, exactHit, subjects, setBy);
          if (confirmed) return { result: confirmed, warnings };
          addSource(this.db, exactHit.id, params.evidence, new Date().toISOString());
          return {
            result: {
              ok: false,
              error: err('DUPLICATE_MEMORY', `A near-exact duplicate memory already exists in source "${params.source}"`, {
                existing_id: exactHit.id,
                content: exactHit.content,
                dedup_method: 'fts',
              }),
            },
            warnings,
          };
        }
        warnings.push({
          code: 'MEMORY_DEDUP_DEGRADED',
          severity: 'warning',
          message: 'dedup_degraded: no embedder available — dedup used a normalized exact-text/FTS check only, not semantic similarity.',
        });
      }

      if (params.owner === undefined && this.embedder) {
        // They may have ruled this very statement out while the vector or the verdict was made: ask
        // again on what is stored now (Codex, #920). Nothing awaits between here and the write.
        const answered = this.answeredByOwner(params.content, ownLinked, params.evidence);
        if (answered?.refusal) return { result: { ok: false, error: answered.refusal }, warnings };
        if (answered) settled = { id: answered.id, contradicts: true };
      }

      const now = new Date().toISOString();
      const word = params.owner !== undefined ? ownerWord('stated', params.owner, now) : undefined;
      // Whatever becomes of this statement, it is one more that disagrees with what they settled (Codex, #920).
      const asks = (id: number): void => { if (settled?.contradicts) this.asksAgain(settled.id, { id, content: params.content, node_id: params.evidence?.node_id }, now); };
      // A memory drawn from a dated note is dated by it (#706); any other keeps the verdict's date or now.
      const noteValidAt = noteDatedValidAt(this.db, params.evidence, verdict.valid_at, now);
      // A time the source states dates the memory by its own period (#773), ahead of the note's.
      const dating = statedDating(this.db, params.true_since, params.evidence, now);
      if (dating === 'unread') {
        warnings.push({
          code: 'TRUE_SINCE_UNREAD',
          severity: 'warning',
          message: `true_since ${JSON.stringify(params.true_since)} is not a year, a month or a day, so the memory is dated as without it`,
        });
      }
      const stated = dating === 'unread' ? null : dating;
      const validAt = stated?.validAt ?? noteValidAt ?? verdict.valid_at ?? now;
      const until = untilDay(params.until, stated?.notedOn ?? validAt.slice(0, 10));
      const metadataJson = withUntil(withStatedTime(params.metadata !== undefined ? JSON.stringify(params.metadata) : null, stated), until);

      if (verdict.operation === 'noop' && verdict.target_id !== undefined) {
        const existing = getMemoryRow(this.db, verdict.target_id);
        // A target retired or ended while the call ran (#903) is no longer what this memory repeats:
        // the memory is added instead.
        if (existing && existing.expired_at === null && existing.invalid_at === null) {
          // The same fact: what this create says it is about, the existing memory is about too (#554).
          this.db.transaction(() => {
            if (!answered && subjects && subjects.length > 0) addSubjects(this.db, existing.id, subjects, setBy, now);
            if (!answered) addSource(this.db, existing.id, params.evidence!, now);
            // They said again what is already their word: it is as of now, and any question about it is answered.
            if (params.owner !== undefined && isSettled(existing)) restateMemory(this.db, existing.id, ownerWord('confirmed', params.owner, now), now);
            // A contradiction they have already answered raises no question either: this one says the opposite (#937).
            if (!answered) asks(existing.id);
          })();
          return {
            result: ok(costed({ ...this.withSubjectsOf(toMemory(getMemoryRow(this.db, existing.id) ?? existing)), dedup_checked: true, embedding: this.hasEmbedder, operation: 'noop', superseded: [], valid_at: existing.valid_at ?? existing.created_at })),
            warnings,
          };
        }
      }

      if (verdict.operation === 'update' && verdict.target_id !== undefined) {
        const target = getMemoryRow(this.db, verdict.target_id);
        if (target && target.expired_at === null && target.invalid_at === null) {
          const newId = this.db.transaction(() => {
            const id = versionMemory(this.db, target, {
              content: params.content,
              category: params.category ?? target.category,
              // The old memory's metadata, with this memory's stated time or none in place of its
              // own (#773): the rest of it is kept, as before (Codex, #801).
              metadataJson: params.metadata !== undefined ? metadataJson : withUntil(withStatedTime(target.metadata_json, stated), until),
              evidence: params.evidence,
              keepSources: true,
              now,
              ...(stated !== null ? { validAt: stated.validAt } : noteValidAt !== null ? { validAt: noteValidAt } : {}),
              // It says all the old one did, so what that one was asked about still goes against it.
              sameFact: params.owner === undefined,
              // Their words take the place of the old text, as when they edit it (Codex, #920). Where
              // they only add to it, it was no mistake.
              owner: params.owner !== undefined ? ownerWord(addsTo(params.content, target.content) ? 'stated' : 'corrected', params.owner, now) : undefined,
            }, vec);
            if (subjects) addSubjects(this.db, id, subjects, setBy, now);
            asks(id);
            return id;
          })();
          const created = getMemoryRow(this.db, newId);
          if (!created) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${newId} vanished during update`) }, warnings };
          return {
            result: ok(costed({ ...this.withSubjectsOf(toMemory(created)), operation: 'update', superseded: [{ id: target.id, content: target.content, reason: 'superseded-by-update' }], valid_at: created.valid_at ?? created.created_at })),
            warnings,
          };
        }
      }

      if (verdict.operation === 'contradict' && verdict.target_id !== undefined) {
        const loser = getMemoryRow(this.db, verdict.target_id);
        let superseded: Array<{ id: number; content: string; reason: string }> = [];
        const newId = this.db.transaction(() => {
          const id = insertMemoryRow(this.db, {
            source: params.source,
            scope: params.scope,
            node_id: params.node_id ?? null,
            content: params.content,
            category: params.category ?? null,
            metadata_json: metadataJson,
            created_at: now,
            updated_at: now,
            valid_at: validAt,
            ...evidenceFields,
          });
          if (vec) insertMemoryVector(this.db, id, vec);
          if (subjects) addSubjects(this.db, id, subjects, setBy, now);
          addSource(this.db, id, params.evidence!, now);
          if (word) writeOwnerWord(this.db, id, word);
          if (loser) {
            // The fact changed: it is ended, not retired, and stays readable as true until the new
            // memory's date (#903). A wrong verdict then costs a label, not a lost fact.
            // Where the owner says so, that is their word on the old one too, whoever had saved it.
            const over = params.owner === undefined ? undefined : ownerWord('ended', params.owner, now);
            const changed = endMemoryRow(this.db, loser.id, {
              invalidAt: endNoEarlierThanStart(loser, validAt), supersededBy: id, reason: verdict.reason, now, owner: over,
            });
            if (changed && over) recordOwnerWord(this.db, loser.id, over, now);
            if (changed) superseded = [{ id: loser.id, content: loser.content, reason: verdict.reason }];
            // What replaces a memory is about what it was about (#554).
            if (changed) carrySubjects(this.db, loser.id, id, now);
          }
          asks(id);
          return id;
        })();
        const created = getMemoryRow(this.db, newId);
        if (!created) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${newId} vanished during contradict`) }, warnings };
        const op: ConsolidationOp = superseded.length > 0 ? 'contradict' : 'add';
        return {
          result: ok(costed({ ...this.withSubjectsOf(toMemory(created)), dedup_checked: true, embedding: this.hasEmbedder, operation: op, superseded, valid_at: validAt })),
          warnings,
        };
      }

      // The nightly check reads first what was saved without one: what a chat or a wiki build gave,
      // since nothing else compares those, and what reads much like a memory there is.
      const dueWhy = word ? undefined
        : consolidationFailure !== undefined ? NOT_COMPARED
        : params.evidence.kind === 'conversation' ? 'it was saved in a chat'
        : params.evidence.kind === 'curation-run' ? 'a wiki build wrote it'
        : likeIt !== undefined && likeIt.distance <= MEMORY_MAY_REPEAT ? `it reads much like memory ${likeIt.id}` : undefined;
      const txn = this.db.transaction(() => {
        const newId = insertMemoryRow(this.db, {
          source: params.source,
          scope: params.scope,
          node_id: params.node_id ?? null,
          content: params.content,
          category: params.category ?? null,
          metadata_json: metadataJson,
          created_at: now,
          updated_at: now,
          valid_at: validAt,
          ...evidenceFields,
        });
        if (vec) insertMemoryVector(this.db, newId, vec);
        if (subjects) addSubjects(this.db, newId, subjects, setBy, now);
        addSource(this.db, newId, params.evidence!, now);
        if (dueWhy !== undefined) markDue(this.db, [{ memory_id: newId, why: dueWhy }], now);
        if (word) writeOwnerWord(this.db, newId, word);
        asks(newId);
        return newId;
      });
      const id = txn();
      const created = getMemoryRow(this.db, id);
      if (!created) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${id} vanished during create`) }, warnings };
      return {
        result: ok(costed({ ...this.withSubjectsOf(toMemory(created)), dedup_checked: true, embedding: this.hasEmbedder, operation: 'add', superseded: [], valid_at: validAt })),
        warnings,
      };
    } catch (e) {
      return { result: { ok: false, error: writeError(e) }, warnings };
    }
  }

  /**
   * Whether the owner has already answered this very statement (`statementOf`): they ruled it out, or
   * they said it is over and the source is no newer than that. Asked across sources and scopes, since
   * what they rule on is the statement, not where it is filed. Their latest word on it counts: a
   * memory that says it and stands on a later one lets it through, a copy nobody ruled on does not.
   * The same words about another company are another statement (#718).
   */
  answeredByOwner(
    content: string, linked: readonly string[], evidence: { node_id?: string | undefined; ref?: string | undefined; at?: string } | undefined, except?: number,
  ): { id: number; refusal?: ServiceError } | undefined {
    const statement = statementOf(content);
    if (statement === '') return undefined;
    const same = this.stmtSettled.all().filter((row) => row.id !== except && (row.expired_at === null || isRuledOut(row)) && statementOf(row.content) === statement);
    if (same.length === 0) return undefined;
    const apart = linked.length > 0 ? SubjectGuard.build(this.db).keptApart(linked, same.map((row) => row.id)) : new Set<number>();
    const stands = (row: MemoryRow): number => Number(row.expired_at === null && row.invalid_at === null);
    // One change can leave both texts with one word: a correction of a capital letter, say.
    const row = same.filter((r) => !apart.has(r.id))
      .sort((a, b) => ownerWordOf(b)!.at.localeCompare(ownerWordOf(a)!.at) || stands(b) - stands(a))[0];
    if (!row || stands(row)) return undefined;
    const word = ownerWordOf(row)!;
    if (row.expired_at === null && newerThanWord(this.db, word, { nodeId: evidence?.node_id, ref: evidence?.ref, at: evidence?.at ?? new Date().toISOString() })) return { id: row.id };
    return {
      id: row.id,
      refusal: err('DUPLICATE_MEMORY', ownerSettledMessage(row.id, word), {
        existing_id: row.id, content: row.content, ...(row.expired_at === null ? { over: true } : { ruled_out: true }),
      }),
    };
  }

  /** A newer source says what the owner said is over: a question for them. Call inside a transaction. */
  private asksAgain(over: number, by: { id: number; content: string; node_id: string | null | undefined }, now: string): void {
    askOwner(this.db, over, { since: now, says: by.content, memory_id: by.id, ...(by.node_id != null ? { node_id: by.node_id } : {}) });
  }

  /**
   * A memory brought back says what it says again, so it is held to what the owner has said of that
   * statement since, whichever copy they said it of (Codex, #920). Call inside its transaction.
   */
  private saidAgain(row: MemoryRow, now: string): void {
    const about = SubjectGuard.build(this.db).linkedOf([row.id]).get(row.id) ?? [];
    const source = { node_id: row.evidence_node_id ?? undefined, ref: row.evidence_ref ?? undefined, at: row.created_at };
    const answered = this.answeredByOwner(row.content, about, source, row.id);
    if (answered?.refusal) throw new OwnerSettledError(answered.id, ownerWordOf(getMemoryRow(this.db, answered.id)!)!);
    if (answered) this.asksAgain(answered.id, { id: row.id, content: row.content, node_id: row.evidence_node_id }, now);
  }

  /** Whether the owner has ruled out what this memory says, on a copy of it, so that it can't come back. */
  ruledOutElsewhere(row: MemoryRow): boolean {
    const about = SubjectGuard.build(this.db).linkedOf([row.id]).get(row.id) ?? [];
    return this.answeredByOwner(row.content, about, { node_id: row.evidence_node_id ?? undefined, ref: row.evidence_ref ?? undefined, at: row.created_at }, row.id)?.refusal !== undefined;
  }

  /**
   * The owner says word for word what a live memory already says: it takes their word, and what they
   * say it is about, instead of being refused as a repeat.
   */
  private confirmRepeat(
    params: CreateMemoryArgs, repeat: { id: number; content: string }, subjects: readonly ResolvedSubject[] | undefined, setBy: SubjectSetBy,
  ): ServiceResult<CreateMemoryOk> | undefined {
    if (params.owner === undefined || normalizeForDedup(params.content) !== normalizeForDedup(repeat.content)) return undefined;
    const now = new Date().toISOString();
    const word = ownerWord('stated', params.owner, now);
    this.db.transaction(() => {
      const before = getMemoryRow(this.db, repeat.id);
      if (before && params.category !== undefined && params.category !== before.category) {
        recordMemoryHistory(this.db, repeat.id, 'edited', `category given by the user (${params.owner!.via})`, { category: before.category }, now);
        this.db.prepare('UPDATE memories SET category = ? WHERE id = ?').run(params.category, repeat.id);
      }
      if (before && before.metadata_json === null && params.metadata !== undefined) {
        this.db.prepare('UPDATE memories SET metadata_json = ? WHERE id = ?').run(JSON.stringify(params.metadata), repeat.id);
      }
      if (subjects && subjects.length > 0) addSubjects(this.db, repeat.id, subjects, setBy, now);
      addSource(this.db, repeat.id, params.evidence!, now);
      restateMemory(this.db, repeat.id, word, now);
    })();
    const row = getMemoryRow(this.db, repeat.id);
    if (!row) return { ok: false, error: err('INTERNAL_ERROR', `memory ${repeat.id} vanished during create`) };
    return ok({ ...this.withSubjectsOf(toMemory(row)), dedup_checked: true, embedding: this.hasEmbedder, operation: 'noop', superseded: [], valid_at: row.valid_at ?? row.created_at });
  }

  // -------------------------------------------------------------------------
  // update-memory
  // -------------------------------------------------------------------------

  async update(params: UpdateMemoryArgs): Promise<{ result: ServiceResult<UpdateMemoryOk>; warnings: MemoryWarning[] }> {
    const warnings: MemoryWarning[] = [];
    try {
      const existing = this.stmtGetById.get(params.id);
      if (!existing) return { result: { ok: false, error: err('NOT_FOUND', `no memory ${params.id}`) }, warnings };

      if (params.evidence) {
        const evidenceError = validateEvidence(params.evidence);
        if (evidenceError) return { result: { ok: false, error: err('INVALID_PARAMS', evidenceError) }, warnings };
      }

      const contentChanging = params.content !== undefined && params.content !== existing.content;
      const setBy = params.subjects_set_by ?? 'tool';
      // The source note the memory will have: a content change's new evidence, else its own.
      const evidenceNodeId = contentChanging && params.evidence ? params.evidence.node_id : existing.evidence_node_id;
      const subjects = this.resolveSubjectInput(params.subjects, warnings, { setBy, evidenceNodeId });
      if (subjects !== undefined && !Array.isArray(subjects)) return { result: { ok: false, error: subjects }, warnings };

      if (params.evidence && params.content === undefined) {
        return {
          result: { ok: false, error: err('INVALID_PARAMS', 'evidence requires a content change — it attaches to the new version (omit evidence for category/metadata-only updates)') },
          warnings,
        };
      }

      if (contentChanging && !params.evidence) {
        return {
          result: {
            ok: false,
            error: err(
              'INVALID_PARAMS',
              'evidence is required for a content change — it attaches to the new version: kind "note" needs evidence.node_id + evidence.hash; kinds "conversation" and "curation-run" need evidence.ref (chat clients stamp this automatically)',
            ),
          },
          warnings,
        };
      }

      if (params.always_show === true && existing.always_show !== 1) {
        if (existing.expired_at !== null || existing.invalid_at !== null) return { result: { ok: false, error: err('INVALID_PARAMS', `memory ${params.id} no longer holds, so it can't always show`) }, warnings };
        const already = this.db.prepare('SELECT count(*) FROM memories WHERE always_show = 1 AND expired_at IS NULL AND invalid_at IS NULL').pluck().get() as number;
        const chars = (params.content ?? existing.content).length;
        if (chars > ALWAYS_SHOWN_CHARS) return { result: { ok: false, error: err('INVALID_PARAMS', `memory ${params.id} is ${chars} characters long, and one shown in every chat may have ${ALWAYS_SHOWN_CHARS}: shorten it first`) }, warnings };
        if (already >= MAX_ALWAYS_SHOWN) return { result: { ok: false, error: err('INVALID_PARAMS', `${already} memories always show already, the most there may be: turn one off first (list-memories always_show: true lists them)`) }, warnings };
      }

      if (contentChanging) {
        if (existing.expired_at !== null) {
          return {
            result: { ok: false, error: err('INVALID_PARAMS', `memory ${params.id} is expired — reactivate it first (expire-memory reactivate:true) or create a new memory`) },
            warnings,
          };
        }
        const word = ownerWordOf(existing);
        if (word && params.owner === undefined) return { result: { ok: false, error: settledError(existing.id, word) }, warnings };
        const answer = (): ReturnType<MemoryService['answeredByOwner']> => {
          if (params.owner !== undefined) return undefined;
          const about = subjects ? linkedSubjects(subjects) : SubjectGuard.build(this.db).linkedOf([existing.id]).get(existing.id) ?? [];
          return this.answeredByOwner(params.content as string, about, params.evidence);
        };
        let answered = answer();
        if (answered?.refusal) return { result: { ok: false, error: answered.refusal }, warnings };
        let vec: Float32Array | undefined;
        if (this.embedder) {
          vec = await this.embedder.embedQuery(params.content as string);
          // Asked again: they may have ruled the new text out while its vector was made (Codex, #920).
          answered = answer();
          if (answered?.refusal) return { result: { ok: false, error: answered.refusal }, warnings };
        }
        const now = new Date().toISOString();
        const newId = this.db.transaction(() => {
          const id = versionMemory(this.db, existing, {
            content: params.content as string,
            category: params.category !== undefined ? params.category : existing.category,
            // A new text is dated now, so the old text's stated time no longer applies (#773).
            metadataJson: params.metadata !== undefined ? JSON.stringify(params.metadata) : withUntil(withStatedTime(existing.metadata_json, null), null),
            evidence: params.evidence,
            now,
            changedBy: params.changed_by,
            ...(params.owner !== undefined ? { owner: ownerWord('corrected', params.owner, now) } : {}),
          }, vec);
          // The new version carries the old one's subjects; given ones replace them (#554).
          if (subjects) replaceSubjects(this.db, id, subjects, setBy, now);
          if (answered) this.asksAgain(answered.id, { id, content: params.content as string, node_id: params.evidence?.node_id }, now);
          if (params.always_show !== undefined) this.db.prepare('UPDATE memories SET always_show = ? WHERE id = ?').run(params.always_show ? 1 : 0, id);
          return id;
        })();
        const created = this.stmtGetById.get(newId);
        if (!created) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${newId} vanished during update`) }, warnings };
        return {
          result: ok({ ...this.withSubjectsOf(toMemory(created)), operation: 'update', superseded: [{ id: existing.id, content: existing.content, reason: 'superseded-by-update' }] }),
          warnings,
        };
      }

      const now = new Date().toISOString();
      const categoryChanging = params.category !== undefined && params.category !== existing.category;
      const word = ownerWordOf(existing);
      if (categoryChanging && word && params.owner === undefined) return { result: { ok: false, error: settledError(existing.id, word) }, warnings };
      // Tidying a retired memory (its category or subjects, in the memory note) says nothing about
      // whether it was right; only their word with no other change does. Nor does where it is shown.
      const others = params.category !== undefined || params.metadata !== undefined || subjects !== undefined;
      const onlyShown = params.always_show !== undefined && !others && params.content === undefined;
      // "Always remember I can't eat nuts" says it is so. "Stop showing that" does not.
      const tidied = (existing.expired_at !== null && others) || (onlyShown && (params.always_show === false || params.owner?.words === undefined));
      if (params.owner !== undefined && !tidied && existing.expired_at !== null && existing.superseded_by !== null) {
        return { result: { ok: false, error: err('INVALID_PARAMS', `memory ${existing.id} was replaced by memory ${existing.superseded_by}: confirm or correct that one`) }, warnings };
      }
      const txn = this.db.transaction(() => {
        // Keep the values an in-place edit replaces (#300); content changes version instead.
        const previous: Record<string, unknown> = {};
        if (params.category !== undefined && params.category !== existing.category) previous.category = existing.category;
        if (params.metadata !== undefined && JSON.stringify(params.metadata) !== existing.metadata_json) {
          previous.metadata = existing.metadata_json !== null ? parseMetadata(existing.metadata_json) : null;
        }
        // Subjects change in place too, keeping the names they replace (#554).
        const previousSubjects = subjects ? replaceSubjects(this.db, existing.id, subjects, setBy, now) : null;
        if (previousSubjects !== null) previous.subjects = previousSubjects;
        if (params.always_show !== undefined && params.always_show !== (existing.always_show === 1)) previous.always_show = existing.always_show === 1;
        const changed = Object.keys(previous).length > 0;
        if (changed) {
          recordMemoryHistory(this.db, existing.id, 'edited', params.changed_by !== undefined ? `edited by ${params.changed_by}` : null, previous, now);
        }
        // The memory itself is as it was. A moved `updated_at` would reject an edit in the memory
        // note, which does not show this, and send its settled pairs back to the nightly check.
        if (onlyShown && (params.owner === undefined || tidied)) {
          this.db.prepare('UPDATE memories SET always_show = ? WHERE id = ?').run(params.always_show ? 1 : 0, params.id);
          return;
        }
        const sets: string[] = [];
        const args: unknown[] = [];
        // Only an edit that changed something makes the client the row's last writer.
        if (changed && params.changed_by !== undefined) {
          sets.push('changed_by = ?');
          args.push(params.changed_by);
        }
        if (params.category !== undefined) {
          sets.push('category = ?');
          args.push(params.category);
        }
        if (params.metadata !== undefined) {
          sets.push('metadata_json = ?');
          args.push(JSON.stringify(params.metadata));
        }
        if (params.always_show !== undefined) {
          sets.push('always_show = ?');
          args.push(params.always_show ? 1 : 0);
        }
        sets.push('updated_at = ?');
        args.push(now);
        args.push(params.id);
        this.db.prepare(`UPDATE memories SET ${sets.join(', ')} WHERE id = ?`).run(...args);
        // Their word on the memory as it stands: its text is right, over, or out.
        if (params.owner !== undefined && !tidied) recordOwnerWord(this.db, existing.id, ownerWord(standingAct(existing), params.owner, now), now);
      });
      txn();

      const updated = this.stmtGetById.get(params.id);
      if (!updated) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${params.id} vanished during update`) }, warnings };
      return { result: ok({ ...this.withSubjectsOf(toMemory(updated)), operation: 'update', superseded: [] }), warnings };
    } catch (e) {
      return { result: { ok: false, error: writeError(e) }, warnings };
    }
  }

  // -------------------------------------------------------------------------
  // expire-memory
  // -------------------------------------------------------------------------

  async expire(params: ExpireMemoryArgs): Promise<{ result: ServiceResult<ExpireMemoryOk>; warnings: MemoryWarning[] }> {
    const warnings: MemoryWarning[] = [];
    try {
      const existing = this.stmtGetById.get(params.id);
      if (!existing) return { result: { ok: false, error: err('NOT_FOUND', `no memory ${params.id}`) }, warnings };
      const now = new Date().toISOString();

      if (params.reactivate) {
        if (params.superseded_by !== undefined || params.invalid_at !== undefined || params.keep_readable) {
          return { result: { ok: false, error: err('INVALID_PARAMS', 'reactivate cannot be combined with superseded_by, invalid_at or keep_readable') }, warnings };
        }
        const word = ownerWordOf(existing);
        if (word && params.owner === undefined && this.goneByOwner(existing)) {
          return { result: { ok: false, error: settledError(existing.id, word) }, warnings };
        }
        if (existing.expired_at === null && existing.invalid_at !== null) return this.unend(existing, params, now, warnings);
        if (existing.expired_at === null) {
          if (params.owner !== undefined) return this.agreed(existing, params, now, { already_live: true, reason: params.reason }, warnings);
          return { result: ok({ ...toMemory(existing), already_live: true, reason: params.reason } as ExpireMemoryOk & { reason: string }), warnings };
        }
        // A memory retired before it had a vector comes back live without one; embed it now so
        // vector dedup and the nightly check see it (#300). Best-effort: the startup backfill retries.
        let vec: Float32Array | undefined;
        if (this.embedder && existing.vec_id === null) {
          try {
            vec = await this.embedder.embedQuery(existing.content);
          } catch (e) {
            console.warn(`[memories] reactivated memory ${existing.id} left unembedded: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        // Re-read inside the transaction: the embed above awaited, so another call may have
        // purged, reactivated, or reactivated-and-re-expired (e.g. superseded) the row meanwhile.
        // Only the expiry this call read is reactivated.
        const outcome = this.db.transaction((): 'reactivated' | 'gone' | 'live' | 'changed' => {
          const current = getMemoryRow(this.db, existing.id);
          if (!current) return 'gone';
          if (current.expired_at === null) return 'live';
          // They may have ruled it out while the vector was made.
          if (params.owner === undefined && this.goneByOwner(current)) throw new OwnerSettledError(current.id, ownerWordOf(current)!);
          if (current.expired_at !== existing.expired_at || current.expire_reason !== existing.expire_reason
            || current.superseded_by !== existing.superseded_by) return 'changed';
          if (params.owner === undefined) this.saidAgain(current, now);
          // Keep the expiry the reactivation clears (#300).
          recordMemoryHistory(this.db, current.id, 'reactivated', params.reason, {
            expired_at: current.expired_at,
            expire_reason: current.expire_reason,
            superseded_by: current.superseded_by,
            invalid_at: current.invalid_at,
          }, now);
          this.db.prepare(
            'UPDATE memories SET expired_at = NULL, invalid_at = NULL, expire_reason = NULL, superseded_by = NULL, updated_at = ? WHERE id = ?',
          ).run(now, params.id);
          if (params.changed_by !== undefined) markChangedBy(this.db, current.id, params.changed_by);
          if (params.owner !== undefined) recordOwnerWord(this.db, current.id, ownerWord('brought_back', params.owner, now), now);
          if (vec && current.vec_id === null) insertMemoryVector(this.db, current.id, vec);
          return 'reactivated';
        })();
        if (outcome === 'gone') return { result: { ok: false, error: err('NOT_FOUND', `no memory ${params.id}`) }, warnings };
        if (outcome === 'changed') {
          return { result: { ok: false, error: err('CONFLICT', `memory ${params.id} was retired again while it was being reactivated — read it and retry`) }, warnings };
        }
        const row = this.stmtGetById.get(params.id);
        if (!row) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${params.id} vanished during reactivate`) }, warnings };
        if (outcome === 'live') return { result: ok({ ...toMemory(row), already_live: true, reason: params.reason } as ExpireMemoryOk & { reason: string }), warnings };
        return { result: ok({ ...toMemory(row), reactivated: true, reason: params.reason } as ExpireMemoryOk & { reason: string }), warnings };
      }

      if (params.superseded_by !== undefined) {
        if (params.superseded_by === params.id) {
          return { result: { ok: false, error: err('INVALID_PARAMS', 'a memory cannot supersede itself') }, warnings };
        }
        const winner = this.stmtGetById.get(params.superseded_by);
        if (!winner) return { result: { ok: false, error: err('INVALID_PARAMS', `superseded_by ${params.superseded_by} does not exist`) }, warnings };
        if (winner.expired_at !== null) {
          return { result: { ok: false, error: err('INVALID_PARAMS', `superseded_by ${params.superseded_by} is expired — the superseding memory must be live`) }, warnings };
        }
      }

      if (existing.expired_at !== null) {
        if (params.owner !== undefined) return this.agreed(existing, params, now, { already_expired: true }, warnings);
        return { result: ok({ ...toMemory(existing), already_expired: true }), warnings };
      }
      const settledWord = ownerWordOf(existing);
      if (settledWord && params.owner === undefined && !(params.keep_readable && existing.invalid_at !== null)) {
        if (params.unless_subjects_apart && this.subjectsApart(params.id, params.superseded_by)) return { result: { ok: false, error: this.apartError(params) }, warnings };
        return { result: { ok: false, error: this.settledRefusal(existing, settledWord, params, now) }, warnings };
      }
      if (params.keep_readable) return this.end(existing, params, now, warnings);
      const word = params.owner !== undefined ? ownerWord('retired', params.owner, now) : undefined;
      const apart = this.db.transaction((): boolean => {
        if (params.unless_subjects_apart && this.subjectsApart(params.id, params.superseded_by)) return true;
        const expired = expireMemoryRow(this.db, params.id, { reason: params.reason, supersededBy: params.superseded_by, invalidAt: params.invalid_at, now, owner: word });
        if (expired && params.changed_by !== undefined) markChangedBy(this.db, params.id, params.changed_by);
        if (expired && word !== undefined) recordOwnerWord(this.db, params.id, word, now);
        // The memory that replaces it is about what it was about (#554).
        if (expired && params.superseded_by !== undefined) carrySubjects(this.db, params.id, params.superseded_by, now);
        // A repeat's sources say what the kept memory says; those of one that is wrong don't.
        if (expired && params.superseded_by !== undefined && params.reason.startsWith('duplicate-of:')) carrySources(this.db, existing, params.superseded_by, now);
        return false;
      })();
      if (apart) {
        return { result: { ok: false, error: this.apartError(params) }, warnings };
      }
      const row = this.stmtGetById.get(params.id);
      if (!row) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${params.id} vanished during expire`) }, warnings };
      return { result: ok(toMemory(row)), warnings };
    } catch (e) {
      return { result: { ok: false, error: writeError(e) }, warnings };
    }
  }

  /** Whether a memory is gone, or over, by the owner's word, so that only they bring it back. */
  private goneByOwner(row: MemoryRow): boolean {
    // One that left with its note was not their doing.
    if (row.expired_at !== null) return ownerWordOf(row) !== null && (row.expire_reason !== 'source-deleted' || isRuledOut(row));
    return row.invalid_at !== null && ownerWordOf(row) !== null;
  }

  /** The subject rule (#718) on two stored memories: about different things of one kind. */
  private subjectsApart(id: number, otherId: number | undefined): boolean {
    if (otherId === undefined) return false;
    const guard = SubjectGuard.build(this.db);
    const linked = guard.linkedOf([id, otherId]);
    return guard.apart(linked.get(id) ?? [], linked.get(otherId) ?? []);
  }

  private apartError(params: ExpireMemoryArgs): ServiceError {
    return err('CONFLICT', `memories ${params.id} and ${params.superseded_by} are about different things of one type, so neither replaces the other; nothing was changed`,
      { subjects_apart: true });
  }

  /** expire-memory with the owner's word on a memory already in the state it asks for: they agree with it. */
  private agreed(
    existing: MemoryRow, params: ExpireMemoryArgs, now: string, flags: Record<string, unknown>, warnings: MemoryWarning[],
  ): { result: ServiceResult<ExpireMemoryOk>; warnings: MemoryWarning[] } {
    this.db.transaction(() => {
      recordOwnerWord(this.db, existing.id, ownerWord(standingAct(existing), params.owner!, now), now);
      if (params.changed_by !== undefined) markChangedBy(this.db, existing.id, params.changed_by);
      this.db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(now, existing.id);
    })();
    const row = this.stmtGetById.get(existing.id);
    if (!row) return { result: { ok: false, error: err('NOT_FOUND', `no memory ${existing.id}`) }, warnings };
    return { result: ok({ ...toMemory(row), ...flags } as ExpireMemoryOk), warnings };
  }

  /**
   * A retirement or an end of a memory the owner settled, by anything but their word: refused. When
   * it is a newer memory saying the fact changed, that is what the owner is to be asked about.
   */
  private settledRefusal(existing: MemoryRow, word: OwnerWord, params: ExpireMemoryArgs, now: string): ServiceError {
    const other = params.keep_readable && params.superseded_by !== undefined ? this.stmtGetById.get(params.superseded_by) : undefined;
    let open = standingQuestion(this.db, existing) !== null;
    if (other && !open && newerThanWord(this.db, word, { nodeId: other.evidence_node_id, ref: other.evidence_ref, at: other.created_at })) {
      open = askOwner(this.db, existing.id, {
        since: now, says: other.content, memory_id: other.id,
        ...(other.evidence_node_id !== null ? { node_id: other.evidence_node_id } : {}),
      });
    }
    return settledError(existing.id, word, open);
  }

  /** expire-memory `keep_readable` (#903): end the fact and keep the memory live as a past fact. */
  private end(
    existing: MemoryRow, params: ExpireMemoryArgs, now: string, warnings: MemoryWarning[],
  ): { result: ServiceResult<ExpireMemoryOk>; warnings: MemoryWarning[] } {
    if (existing.invalid_at !== null) {
      if (params.owner !== undefined) return this.agreed(existing, params, now, { already_ended: true }, warnings);
      return { result: ok({ ...toMemory(existing), already_ended: true }), warnings };
    }
    const word = params.owner !== undefined ? ownerWord('ended', params.owner, now) : undefined;
    let at: string;
    if (params.invalid_at !== undefined) {
      const given = normalizeValidAt(params.invalid_at);
      if (given === undefined) {
        return { result: { ok: false, error: err('INVALID_PARAMS', `invalid_at "${params.invalid_at}" is not an ISO date or timestamp`) }, warnings };
      }
      // Every reader shows an ended fact as past at once, so one that ends later hasn't ended yet.
      if (given > now) {
        return { result: { ok: false, error: err('INVALID_PARAMS', `invalid_at ${given} is in the future: a fact that stops being true later has not ended yet, so end it then`) }, warnings };
      }
      at = given;
    } else {
      // Read here, not when superseded_by was checked: nothing awaited in between.
      const winner = params.superseded_by !== undefined ? this.stmtGetById.get(params.superseded_by) : undefined;
      const from = winner ? (winner.valid_at ?? winner.created_at) : now;
      at = endNoEarlierThanStart(existing, from > now ? now : from);
    }
    const outcome = this.db.transaction((): 'apart' | 'ended' | 'unchanged' => {
      if (params.unless_subjects_apart && this.subjectsApart(existing.id, params.superseded_by)) return 'apart';
      if (!endMemoryRow(this.db, existing.id, { invalidAt: at, supersededBy: params.superseded_by, reason: params.reason, now, owner: word })) return 'unchanged';
      if (params.changed_by !== undefined) markChangedBy(this.db, existing.id, params.changed_by);
      if (word !== undefined) recordOwnerWord(this.db, existing.id, word, now);
      // The memory that replaces it is about what it was about (#554).
      if (params.superseded_by !== undefined) carrySubjects(this.db, existing.id, params.superseded_by, now);
      return 'ended';
    })();
    if (outcome === 'apart') {
      return { result: { ok: false, error: this.apartError(params) }, warnings };
    }
    const row = this.stmtGetById.get(existing.id);
    if (!row) return { result: { ok: false, error: err('NOT_FOUND', `no memory ${existing.id}`) }, warnings };
    if (outcome === 'ended') return { result: ok({ ...toMemory(row), ended: true }), warnings };
    return { result: ok({ ...toMemory(row), ...(row.expired_at !== null ? { already_expired: true } : { already_ended: true }) }), warnings };
  }

  /** expire-memory `reactivate` on an ended memory (#903): clear its end, so it reads as true again. */
  private unend(
    existing: MemoryRow, params: ExpireMemoryArgs, now: string, warnings: MemoryWarning[],
  ): { result: ServiceResult<ExpireMemoryOk>; warnings: MemoryWarning[] } {
    const outcome = this.db.transaction((): 'reactivated' | 'gone' | 'live' | 'changed' => {
      const current = getMemoryRow(this.db, existing.id);
      if (!current) return 'gone';
      if (current.expired_at !== null) return 'changed';
      if (current.invalid_at === null) return 'live';
      if (params.owner === undefined) this.saidAgain(current, now);
      // Keep the end the reactivation clears, as a retirement's is kept (#300).
      recordMemoryHistory(this.db, current.id, 'reactivated', params.reason, {
        invalid_at: current.invalid_at,
        superseded_by: current.superseded_by,
      }, now);
      this.db.prepare('UPDATE memories SET invalid_at = NULL, superseded_by = NULL, updated_at = ? WHERE id = ?').run(now, current.id);
      if (params.changed_by !== undefined) markChangedBy(this.db, current.id, params.changed_by);
      if (params.owner !== undefined) recordOwnerWord(this.db, current.id, ownerWord('brought_back', params.owner, now), now);
      return 'reactivated';
    })();
    if (outcome === 'gone') return { result: { ok: false, error: err('NOT_FOUND', `no memory ${params.id}`) }, warnings };
    if (outcome === 'changed') {
      return { result: { ok: false, error: err('CONFLICT', `memory ${params.id} was retired while it was being reactivated — read it and retry`) }, warnings };
    }
    const row = this.stmtGetById.get(params.id);
    if (!row) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${params.id} vanished during reactivate`) }, warnings };
    const flag = outcome === 'live' ? { already_live: true } : { reactivated: true };
    return { result: ok({ ...toMemory(row), ...flag, reason: params.reason } as ExpireMemoryOk & { reason: string }), warnings };
  }

  // -------------------------------------------------------------------------
  // delete-memory
  // -------------------------------------------------------------------------

  async delete(params: DeleteMemoryArgs): Promise<{ result: ServiceResult<DeleteMemoryOk>; warnings: MemoryWarning[] }> {
    const warnings: MemoryWarning[] = [];
    try {
      const existing = this.stmtGetById.get(params.id);
      if (!existing) return { result: { ok: false, error: err('NOT_FOUND', `no memory ${params.id}`) }, warnings };

      if (!params.purge) {
        if (existing.expired_at !== null) {
          return { result: ok({ ...toMemory(existing), already_expired: true }), warnings };
        }
        const now = new Date().toISOString();
        expireMemoryRow(this.db, params.id, { reason: 'deleted', now });
        const row = this.stmtGetById.get(params.id);
        if (!row) return { result: { ok: false, error: err('INTERNAL_ERROR', `memory ${params.id} vanished during delete`) }, warnings };
        return { result: ok({ ...toMemory(row), operation: 'expired' }), warnings };
      }

      if (!params.confirm) {
        return { result: { ok: false, error: err('CONFIRMATION_REQUIRED', 'purge permanently deletes this memory, its vector, and any lineage links pointing at it — pass confirm: true to proceed') }, warnings };
      }
      const word = ownerWordOf(existing);
      if (word && params.owner === undefined) return { result: { ok: false, error: settledError(existing.id, word) }, warnings };
      const txn = this.db.transaction(() => {
        if (existing.vec_id !== null) this.stmtDeleteVec.run(existing.vec_id);
        this.db.prepare('DELETE FROM memory_history WHERE memory_id = ?').run(params.id);
        forgetChecked(this.db, params.id, existing.content);
        deleteSubjects(this.db, params.id);
        deleteMergeScores(this.db, params.id);
        this.db.prepare('DELETE FROM memory_attention WHERE memory_id = ?').run(params.id);
        this.db.prepare('DELETE FROM memory_sources WHERE memory_id = ?').run(params.id);
        this.stmtDeleteMemory.run(params.id);
      });
      txn();
      // A purge leaves no row to carry the mark, so the log line is its only record.
      if (params.changed_by !== undefined) {
        console.warn(`[memories] memory ${existing.id} (source ${JSON.stringify(existing.source)}) purged by ${params.changed_by}`);
      }
      return { result: ok({ deleted: { id: existing.id, content: existing.content } }), warnings };
    } catch (e) {
      return { result: { ok: false, error: err('INTERNAL_ERROR', e instanceof Error ? e.message : String(e)) }, warnings };
    }
  }

  // -------------------------------------------------------------------------
  // reads
  // -------------------------------------------------------------------------

  get(params: GetMemoryArgs): ServiceResult<MemoryDetails> {
    try {
      const row = this.stmtGetById.get(params.id);
      if (!row) return { ok: false, error: err('NOT_FOUND', `no memory ${params.id}`) };
      return ok({
        ...this.withSubjectsOf(toMemory(row)),
        sources: sourcesOf(this.db, row),
        ...(params.include_lineage ? { lineage: this.withSubjects(lineageOf(this.db, params.id).map(toMemory)) } : {}),
        ...(params.include_history ? { history: memoryHistory(this.db, params.id) } : {}),
      });
    } catch (e) {
      return { ok: false, error: err('INTERNAL_ERROR', e instanceof Error ? e.message : String(e)) };
    }
  }

  /**
   * The vector a meaning-based memory search compares memories with (#560): the query embedded the
   * way memory content is, so the two sit in the same space. Null without an embedder; throws when
   * the embedder fails.
   */
  async embedSearchQuery(query: string): Promise<Float32Array | null> {
    return this.embedder ? this.embedder.embedQuery(query) : null;
  }

  /** What a question needs from the vault: memories by its names and meaning, beside the closest dated
   *  lines of the user's notes (`for-question.ts`). `warning` says why it had to go by words alone. */
  async forQuestion(args: QuestionArgs): Promise<{ data: QuestionContext; warning?: string }> {
    const found = await contextForQuestion(this.db, args, { embedder: this.embedder, lineVectors: this.lineVectors, settingsDir: this.settingsDir });
    try { markShown(this.db, found.data); } catch (error) { console.warn(`[memories] what a question was shown was not kept: ${error instanceof Error ? error.message : String(error)}`); }
    return found;
  }

  listWithProvenance(params: ListMemoriesArgs, opts: ListMemoriesOptions = {}): ServiceResult<{ memories: Array<Memory & { distance?: number; provenance_observation: SourceObservation }>; total: number; query?: string; search_mode?: 'semantic' }> {
    return this.db.transaction(() => {
      const result = this.list(params, opts);
      if (!result.ok) return result;
      const at = new Date().toISOString();
      return ok({ ...result.data, memories: result.data.memories.map(memory => ({
        ...memory, provenance_observation: observeMemory(this.db, memory.id, at),
      })) });
    }).deferred();
  }

  /**
   * List memories newest first, or rank full-text matches when `query` is set
   * (FTS5 over content and category). Every filter, offset and the total apply
   * either way. With `opts.queryVector` (from `embedSearchQuery`), memories rank by how close
   * their meaning is instead (#560): cosine distance, closest first, returned as `distance`, up to
   * `opts.maxDistance` (default `MEMORY_SEARCH_MAX_DISTANCE`). Memories without a vector are left
   * out of that ranking.
   */
  list(params: ListMemoriesArgs, opts: ListMemoriesOptions = {}): ServiceResult<{ memories: Array<Memory & { distance?: number }>; total: number; query?: string; search_mode?: 'semantic' }> {
    const vector = opts.queryVector;
    const search = params.query !== undefined && vector === undefined;
    const unread = MEMORY_DAY_FILTERS.find(name => params[name] !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(params[name]) && isRealDay(params[name])));
    if (unread !== undefined) return { ok: false, error: err('INVALID_PARAMS', `${unread} takes a day written YYYY-MM-DD; got "${params[unread]}"`) };
    try {
      const conditions: string[] = [];
      const args: unknown[] = [];
      if (search) { conditions.push('memories_fts MATCH ?'); args.push(quoteFtsPunctuatedTerms(params.query!)); }
      if (params.source !== undefined) { conditions.push('m.source = ?'); args.push(params.source); }
      if (params.scope !== undefined) { conditions.push('m.scope = ?'); args.push(params.scope); }
      if (params.node_id !== undefined) { conditions.push('m.node_id = ?'); args.push(params.node_id); }
      if (params.category !== undefined) { conditions.push('m.category = ?'); args.push(params.category); }
      if (params.evidence_kind !== undefined) { conditions.push('m.evidence_kind = ?'); args.push(params.evidence_kind); }
      if (params.evidence_node_id !== undefined) { conditions.push('m.evidence_node_id = ?'); args.push(params.evidence_node_id); }
      if (params.ids !== undefined) {
        conditions.push(`m.id IN (${params.ids.map(() => '?').join(', ') || 'NULL'})`);
        args.push(...params.ids);
      }
      if (params.evidence_node_ids !== undefined) {
        conditions.push(drawnFromSql('m', params.evidence_node_ids.map(() => '?').join(', ') || 'NULL'));
        args.push(...params.evidence_node_ids, ...params.evidence_node_ids);
      }
      if (params.evidence_ref !== undefined) { conditions.push('m.evidence_ref = ?'); args.push(params.evidence_ref); }
      // The projects `project_of` is filed under, when it is set.
      const projectIds = params.project_of !== undefined ? filedProjects(this.db, params.project_of).map(project => project.id) : [];
      const projectMarks = projectIds.map(() => '?').join(', ');
      if (params.project_of !== undefined) {
        // A project's memory set (#352): drawn from the project's own note or from a note that links,
        // from a field or its body, to one of those projects (#453, the rule `filedProjects` uses).
        // No project matches nothing.
        const linked = (note: string): string => `EXISTS (SELECT 1 FROM relationships r WHERE r.source_id = ${note} AND r.resolved_target_id IN (${projectMarks}))`;
        conditions.push(projectIds.length === 0 ? '0' : `(${drawnFromSql('m', projectMarks)} OR ${linked('m.evidence_node_id')}
          OR EXISTS (SELECT 1 FROM memory_sources ps WHERE ps.memory_id = m.id AND ${linked('ps.node_id')}))`);
        args.push(...projectIds, ...projectIds, ...projectIds, ...projectIds);
      }
      if (params.subject_of !== undefined) {
        // The memories about a note (#554): a subject linked to it, or a name that now resolves to it alone.
        const condition = subjectOfCondition(this.db, params.subject_of);
        conditions.push(condition.sql);
        args.push(...condition.args);
      }
      if (params.evidence_conversation !== undefined) {
        // Chat stamps `<id>#<message>`, the conversation sweep the bare id (#300).
        const prefix = `${params.evidence_conversation}#`;
        conditions.push("m.evidence_kind = 'conversation' AND (m.evidence_ref = ? OR substr(m.evidence_ref, 1, ?) = ?)");
        args.push(params.evidence_conversation, prefix.length, prefix);
      }
      if (params.expire_reasons !== undefined) {
        // The memories another replaced, by why (#717): expired rows only, so the live-only rule is off.
        conditions.push(`m.expired_at IS NOT NULL AND m.expire_reason IN (${params.expire_reasons.map(() => '?').join(', ') || 'NULL'})`);
        args.push(...params.expire_reasons);
      }
      if (params.always_show === true) conditions.push('m.always_show = 1 AND m.invalid_at IS NULL');
      if (params.owner_word === 'settled') conditions.push('m.owner_word_json IS NOT NULL');
      if (params.owner_word === 'open') conditions.push('m.open_question_json IS NOT NULL');
      addTemporalReadConditions(conditions, args, params.expire_reasons !== undefined ? { ...params, include_superseded: true } : params, 'm');
      addDateConditions(conditions, args, params, wikiTimeZone(this.db));
      // A meaning-based search scans every vector the filters leave, not a vec0 KNN: the KNN's
      // top k is taken before the filters, so a narrow filter could find nothing. A scan of a few
      // thousand vectors is a few milliseconds (as consolidation replay does). Memories past the
      // cut-off are left out of the rows and the total alike.
      if (vector) {
        conditions.push('vec_distance_cosine(v.vector, ?) <= ?');
        args.push(floatsToBytes(vector), opts.maxDistance ?? MEMORY_SEARCH_MAX_DISTANCE);
      }
      const from = search ? 'memories_fts f JOIN memories m ON m.id = f.rowid'
        : vector ? 'memories m JOIN memory_embedding_vec v ON v.id = m.vec_id'
        : 'memories m';
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const totalRow = this.db.prepare(`SELECT COUNT(*) as cnt FROM ${from} ${whereClause}`).get(...args) as { cnt: number };
      // A project's set lists the most specific memories first (#352): the project's own note, then
      // notes filed under the fewest projects, counted by the same rule as membership. A summary note
      // filed under a dozen projects lends its memories to every one of them, and newest-first let
      // those crowd out the project's own. Only the sources that put a memory in the set count.
      const specificFirst = params.project_of !== undefined && projectIds.length > 0 && !search && !vector;
      const order = search ? 'rank'
        : vector ? 'distance ASC, m.id DESC'
        : specificFirst ? `COALESCE(${drawnFromSql('m', projectMarks)}, 0) DESC, (SELECT min(s2.filed) FROM (
            SELECT (SELECT count(DISTINCT r2.resolved_target_id) FROM relationships r2
              JOIN node_types t2 ON t2.node_id = r2.resolved_target_id AND t2.schema_type = ?
              WHERE r2.source_id = s1.node_id AND r2.resolved_target_id != r2.source_id) AS filed
            FROM (SELECT m.evidence_node_id AS node_id UNION SELECT ms.node_id FROM memory_sources ms WHERE ms.memory_id = m.id) s1
            WHERE EXISTS (SELECT 1 FROM relationships r3 WHERE r3.source_id = s1.node_id AND r3.resolved_target_id IN (${projectMarks}))) s2) ASC, ${NEWEST_FIRST}`
        : NEWEST_FIRST;
      const orderArgs = specificFirst ? [...projectIds, ...projectIds, getWikiConfig(this.db).projectType, ...projectIds] : [];
      const select = vector ? 'm.*, vec_distance_cosine(v.vector, ?) AS distance' : 'm.*';
      const rows = this.db
        .prepare(`SELECT ${select} FROM ${from} ${whereClause} ORDER BY ${order} LIMIT ? OFFSET ?`)
        .all(...(vector ? [floatsToBytes(vector)] : []), ...args, ...orderArgs, params.limit, params.offset) as Array<MemoryRow & { distance?: number }>;
      if (vector) {
        return ok({
          memories: this.withSubjects(rows.map(row => ({ ...toMemory(row), distance: row.distance! }))),
          total: totalRow.cnt,
          ...(params.query !== undefined ? { query: params.query } : {}),
          search_mode: 'semantic' as const,
        });
      }
      return ok({ memories: this.withSubjects(rows.map(toMemory)), total: totalRow.cnt, ...(search ? { query: params.query } : {}) });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (search && FTS_QUERY_ERROR.test(message)) {
        return { ok: false, error: err('INVALID_PARAMS', `Invalid FTS5 query syntax: ${message}. Put a term with punctuation in double quotes, e.g. "vault-engine".`) };
      }
      return { ok: false, error: err('INTERNAL_ERROR', message) };
    }
  }

  // -------------------------------------------------------------------------
  // Projection snapshot (Task 2 — full consistent stock read)
  // -------------------------------------------------------------------------

  snapshotAll(): MemoryProjectionRow[] {
    // One consistent read transaction: better-sqlite3 transactions are
    // serializable snapshot isolation in WAL mode, so the rows + the reverse
    // superseded_by map see the same DB state even if a concurrent writer
    // lands between the two reads.
    const txn = this.db.transaction((): MemoryProjectionRow[] => {
      const rows = this.db.prepare(
        `SELECT * FROM memories ORDER BY id ASC`,
      ).all() as MemoryRow[];
      const subjectNamesById = allSubjectNames(this.db);
      const supersededByMap = new Map<number, number[]>();
      for (const r of rows) {
        if (r.superseded_by !== null) {
          const list = supersededByMap.get(r.superseded_by);
          if (list) list.push(r.id);
          else supersededByMap.set(r.superseded_by, [r.id]);
        }
      }
      return rows.map((r): MemoryProjectionRow => {
        let metadata: Record<string, unknown> | null = null;
        if (r.metadata_json !== null) {
          try {
            metadata = JSON.parse(r.metadata_json) as Record<string, unknown>;
          } catch {
            metadata = {};
          }
        }
        return {
          id: r.id,
          source: r.source,
          scope: r.scope === 'node' ? 'node' : 'vault',
          node_id: r.node_id,
          content: r.content,
          category: r.category,
          metadata,
          created_at: r.created_at,
          updated_at: r.updated_at,
          expired_at: r.expired_at,
          valid_at: r.valid_at,
          invalid_at: r.invalid_at,
          superseded_by: r.superseded_by,
          predecessors: (supersededByMap.get(r.id) ?? []).sort((a, b) => a - b),
          evidence_kind: r.evidence_kind,
          evidence_node_id: r.evidence_node_id,
          evidence_hash: r.evidence_hash,
          evidence_ref: r.evidence_ref,
          expire_reason: r.expire_reason,
          changed_by: r.changed_by ?? null,
          owner_word: ownerWordOf(r),
          open_question: openQuestionOf(r),
          embedded: r.vec_id !== null,
          subjects: subjectNamesById.get(r.id) ?? [],
        };
      });
    });
    return txn();
  }
}

// (decideTier is exported above; no local duplicate needed.)
