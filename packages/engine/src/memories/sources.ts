import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getConversation, type ConversationWithMessages } from '../conversations/store.js';
import type { MemoryEvidence, SourceStanding } from '../mcp/tools/memory-evidence.js';
import type { MemoryRow } from './types.js';

/**
 * Where a memory comes from (memory plan step 3). The memory's own `evidence_*` columns name its
 * main source, as before. `memory_sources` adds what they can't hold: what a source says in its own
 * words, and every further source that says it. They are for whoever weighs the memory: it still goes
 * when its main source drops it or is deleted, whatever other sources it has.
 */

export interface MemorySource {
  kind: string;
  node_id: string | null;
  /** The source note's title now; null for a chat or a run. */
  title: string | null;
  ref: string | null;
  hash: string | null;
  /** The source's exact words for it. */
  quote: string | null;
  /** Whose statement it is: a full name, "the owner" or "the note". */
  said_by: string | null;
  standing: SourceStanding | null;
  /** What it covers, as the source words it. */
  reach: string | null;
  added_at: string;
}

export type SourceRow = Omit<MemorySource, 'title'>;
export const SOURCE_DETAILS = ['quote', 'said_by', 'standing', 'reach'] as const;

export function createMemorySources(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_sources (
      memory_id INTEGER NOT NULL,
      source_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      node_id TEXT,
      ref TEXT,
      hash TEXT,
      quote TEXT,
      said_by TEXT,
      standing TEXT,
      reach TEXT,
      added_at TEXT NOT NULL,
      PRIMARY KEY (memory_id, source_key)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_memory_sources_node ON memory_sources(node_id) WHERE node_id IS NOT NULL;
  `);
}

/** One source: a note, a whole chat (a live chat adds `#<message>` to its ref, the sweep does not), a run. */
const keyOf = (source: { kind: string; node_id?: string | null | undefined; ref?: string | null | undefined }): string =>
  source.kind === 'note' ? `note:${source.node_id ?? ''}` : `${source.kind}:${(source.ref ?? '').split('#')[0]}`;

const mainOf = (memory: MemoryRow): SourceRow => ({
  kind: memory.evidence_kind, node_id: memory.evidence_node_id, ref: memory.evidence_ref, hash: memory.evidence_hash,
  quote: null, said_by: null, standing: null, reach: null, added_at: memory.created_at,
});

const getMemory = (db: Database.Database, id: number) => db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as MemoryRow | undefined;

const rowsOf = (db: Database.Database, memoryId: number): Array<SourceRow & { source_key: string }> => db.prepare(
  'SELECT source_key, kind, node_id, ref, hash, quote, said_by, standing, reach, added_at FROM memory_sources WHERE memory_id = ? ORDER BY added_at, source_key',
).all(memoryId) as Array<SourceRow & { source_key: string }>;

/** A memory's sources, its main one first, then the others as they were added. */
export function sourcesOf(db: Database.Database, memory: MemoryRow): MemorySource[] {
  const rows = rowsOf(db, memory.id);
  const main = keyOf(mainOf(memory));
  const title = db.prepare('SELECT title FROM nodes WHERE id = ?').pluck();
  const ordered = [rows.find((row) => row.source_key === main) ?? mainOf(memory), ...rows.filter((row) => row.source_key !== main)];
  return ordered.map(({ kind, node_id, ref, hash, quote, said_by, standing, reach, added_at }) => ({
    kind, node_id, title: node_id === null ? null : (title.get(node_id) as string | undefined) ?? null, ref, hash, quote, said_by, standing, reach, added_at,
  }));
}

/** A kept source as the evidence of a memory. */
export function evidenceOf({ kind, node_id, ref, hash, quote, said_by, standing, reach }: MemorySource): MemoryEvidence {
  const given = { node_id, ref, hash, quote, said_by, standing, reach };
  return { kind: kind as MemoryEvidence['kind'], ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null)) };
}

/**
 * Keep a source of a memory: one more that says the same, or its main one's own words. A source
 * read again replaces what was kept of it. The memory itself is as it was, so `updated_at` stays.
 */
export function addSource(db: Database.Database, memoryId: number, evidence: MemoryEvidence | SourceRow, now: string): void {
  const memory = getMemory(db, memoryId);
  if (!memory) return;
  const key = keyOf(evidence);
  const details = SOURCE_DETAILS.map((detail) => evidence[detail]?.trim() || null);
  // The main source with nothing to add: the memory's own columns say it all.
  if (key === keyOf(mainOf(memory)) && details.every((detail) => detail === null)) return;
  db.prepare(
    `INSERT INTO memory_sources (memory_id, source_key, kind, node_id, ref, hash, quote, said_by, standing, reach, added_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (memory_id, source_key) DO UPDATE SET hash = excluded.hash,
       quote = COALESCE(excluded.quote, quote), said_by = COALESCE(excluded.said_by, said_by),
       standing = COALESCE(excluded.standing, standing), reach = COALESCE(excluded.reach, reach)`,
  ).run(memoryId, key, evidence.kind, evidence.node_id ?? null, evidence.ref ?? null, evidence.hash ?? null,
    ...details, 'added_at' in evidence ? evidence.added_at : now);
}

/** Give `toId` the sources of `from`: it now says what that memory said. Not for a contradiction. A
 *  source it has already stays as it is: what it gives there is about its own text. */
export function carrySources(db: Database.Database, from: MemoryRow, toId: number, now: string): void {
  if (from.id === toId) return;
  const to = getMemory(db, toId);
  if (!to) return;
  const has = new Set([keyOf(mainOf(to)), ...rowsOf(db, toId).map((row) => row.source_key)]);
  const main = mainOf(from);
  for (const row of [...rowsOf(db, from.id), ...(from.evidence_kind === 'unknown' ? [] : [main])]) {
    if (has.has(keyOf(row))) continue;
    addSource(db, toId, row, now);
    has.add(keyOf(row));
  }
}

/** A chat a memory's source names, up to the message it had reached: what came after is no source of it. Null when it is gone. */
export function chatUpTo(db: Database.Database, ref: string): Pick<ConversationWithMessages, 'conversation' | 'messages'> | null {
  const [id, at] = ref.split('#');
  const chat = getConversation(db, id!);
  return chat && { conversation: chat.conversation, messages: at !== undefined && /^\d+$/.test(at) ? chat.messages.slice(0, Number(at) + 1) : chat.messages };
}

/** A source as a check read it: the version it was kept with, and the note's own at the time, or that of the chat so far. */
export interface SourceRead { key: string; hash: string | null; note_hash: string | null }

export function sourcesRead(db: Database.Database, memory: MemoryRow): SourceRead[] {
  const note = db.prepare('SELECT content_hash FROM nodes WHERE id = ?').pluck();
  const versionOf = ({ kind, node_id: id, ref }: MemorySource): string | null => {
    if (kind === 'note' && id !== null) return (note.get(id) as string | null | undefined) ?? null;
    // A saved chat can be saved again with other messages (Codex, #924).
    const chat = kind === 'conversation' && ref !== null ? chatUpTo(db, ref) : null;
    return chat && createHash('sha256').update(JSON.stringify(chat.messages)).digest('hex');
  };
  return sourcesOf(db, memory).map((source) => ({ key: keyOf(source), hash: source.hash, note_hash: versionOf(source) }));
}

/** The note versions a check read are those the memory was last held against: only a later edit puts it in line again. */
export function keepReadVersions(db: Database.Database, memory: MemoryRow, read: readonly SourceRead[]): void {
  const sources = new Map(sourcesOf(db, memory).map((source) => [keyOf(source), source]));
  const write = db.prepare(
    `INSERT INTO memory_sources (memory_id, source_key, kind, node_id, ref, hash, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (memory_id, source_key) DO UPDATE SET hash = excluded.hash`,
  );
  for (const { key, note_hash: hash } of read) {
    const source = sources.get(key);
    if (source?.kind === 'note' && hash !== null && source.hash !== hash) write.run(memory.id, key, source.kind, source.node_id, source.ref, hash, source.added_at);
  }
}

/** Point the sources drawn from a merged note at the note it became. Where a memory has both, the
 *  kept note's own words stay, and the merged one's fill in what it lacks. */
export function moveSources(db: Database.Database, keptId: string, mergedId: string): void {
  const notes = { kept: keptId, merged: mergedId };
  const from = (detail: string): string => `${detail} = COALESCE(${detail}, (SELECT m.${detail} FROM memory_sources m WHERE m.memory_id = memory_sources.memory_id AND m.source_key = 'note:' || @merged))`;
  db.prepare(`UPDATE memory_sources SET ${SOURCE_DETAILS.map(from).join(', ')} WHERE source_key = 'note:' || @kept`).run(notes);
  db.prepare(`DELETE FROM memory_sources WHERE source_key = 'note:' || @merged
    AND EXISTS (SELECT 1 FROM memory_sources k WHERE k.memory_id = memory_sources.memory_id AND k.source_key = 'note:' || @kept)`).run(notes);
  db.prepare(`UPDATE memory_sources SET node_id = @kept, source_key = CASE kind WHEN 'note' THEN 'note:' || @kept ELSE source_key END WHERE node_id = @merged`).run(notes);
}

/** SQL for "one of the memory's sources is one of these notes"; `marks` is given twice. */
export const drawnFromSql = (alias: string, marks: string): string =>
  `(${alias}.evidence_node_id IN (${marks}) OR EXISTS (SELECT 1 FROM memory_sources ms WHERE ms.memory_id = ${alias}.id AND ms.node_id IN (${marks})))`;
