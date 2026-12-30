import type Database from 'better-sqlite3';
import { markDue } from './attention.js';
import type { MemoryRow } from './types.js';

/**
 * The owner's word on a memory. What the vault's owner states, corrects, confirms, ends, retires or
 * brings back is final: the memory carries a mark with what they did, when, and their words, and
 * nothing automatic changes what it says after that.
 *
 * Where it comes from:
 * - an edit of the memory note (`Settings/Memories.md`), which only a person makes, and
 * - a memory tool call that quotes them (`owner_words`). The suite's own chats check the quote
 *   against what the user typed (`stampMemoryEvidence` in `@vault/chat-core`); a client that signs in
 *   from outside (claude.ai) is taken at its word, since the Engine never sees that conversation, and
 * - a change of the nightly check that they turned down, in a preview or by taking it back by number
 *   (`turned_down`, `check-pass.ts`). The Curator passes that on from its `check-memories`; it is the
 *   one word that comes over a service token.
 *
 * What it does, held in the row operations of `service.ts` so that no caller can miss it: a marked
 * memory is reworded, ended, retired or brought back only by a newer word of the owner's. Every
 * other writer (the merge check on save, its replay, the Curator's nightly checks, a chat model on
 * its own account) is refused, and keeps both memories. A marked memory that is retired is one the
 * owner ruled out, and so is a text they replaced with their own: the same statement (`statementOf`)
 * is not saved again (`isRuledOut`), nor is one they said is over, from a source older than that.
 * When a source newer than their word says otherwise, the memory is marked open (`open_question`)
 * for them to be asked; their next word closes it.
 */
export const OWNER_ACTS = ['stated', 'corrected', 'confirmed', 'brought_back', 'ended', 'retired'] as const;
export type OwnerAct = (typeof OWNER_ACTS)[number];

export interface OwnerWord {
  /** When they said it. */
  at: string;
  act: OwnerAct;
  /** Their exact words, when they were quoted. An edit of the memory note has none: the memory's text is theirs. */
  words?: string | undefined;
  /** Where: `memory note`, or the chat client that quoted them. */
  via: string;
  /** The conversation, when known, as `evidence.ref` names it. */
  ref?: string | undefined;
  /** Worked out from records kept before memories carried this mark (`earlier-owner-words.ts`). */
  earlier?: true | undefined;
}

/** What a caller passes to say that a change is the owner's. */
export interface OwnerSays {
  words?: string | undefined;
  via: string;
  ref?: string | undefined;
}

/** What only the owner can settle: a newer source disagrees with their word, or a check could not tell
 *  whether the memory still holds. The memory is kept as it is until they are asked. */
export interface OpenQuestion {
  since: string;
  /** What the other source says. */
  says: string;
  /** The question to put to them, when a check worded one. */
  ask?: string | undefined;
  /** The memory that says it, when it was saved. */
  memory_id?: number | undefined;
  /** The note it comes from. */
  node_id?: string | undefined;
  /** When the Curator's journal put it to them (`questions.ts`). */
  asked_at?: string | undefined;
}

/** `via` of a word given by editing the memory note. */
export const MEMORY_NOTE_VIA = 'memory note';
/** The reason a memory retired or brought back in the memory note carries. */
export const EXPIRE_REASON_OWNER_EDIT = 'owner-edited-memory-note';

/** A write the owner's word forbids. The row operations throw it, so the transaction around them rolls back. */
export class OwnerSettledError extends Error {
  constructor(readonly memoryId: number, readonly word: OwnerWord) {
    super(ownerSettledMessage(memoryId, word));
    this.name = 'OwnerSettledError';
  }
}

const ACT_PHRASE: Record<OwnerAct, string> = {
  stated: 'stated', corrected: 'corrected', confirmed: 'confirmed', brought_back: 'brought back', ended: 'said it is over about', retired: 'ruled out',
};

export function ownerSettledMessage(memoryId: number, word: OwnerWord): string {
  const said = word.words !== undefined ? ` ("${word.words.length > 200 ? `${word.words.slice(0, 199)}…` : word.words}")` : '';
  return `the user ${ACT_PHRASE[word.act]} memory ${memoryId} on ${word.at.slice(0, 10)}${said}, and their word is final; nothing was changed. `
    + 'If they say otherwise now, pass owner_words with their exact words.';
}

function parse<T extends object>(json: string | null | undefined): T | null {
  if (json === null || json === undefined) return null;
  try {
    const value = JSON.parse(json) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as T : null;
  } catch {
    return null;
  }
}

/** The owner's word on a stored row. A mark that can't be read still counts as one: it only protects. */
export function ownerWordOf(row: Pick<MemoryRow, 'owner_word_json' | 'updated_at'>): OwnerWord | null {
  if (row.owner_word_json === null || row.owner_word_json === undefined) return null;
  const word = parse<OwnerWord>(row.owner_word_json);
  return word !== null && typeof word.at === 'string' && (OWNER_ACTS as readonly string[]).includes(word.act)
    ? word
    : { at: row.updated_at, act: 'confirmed', via: 'unreadable mark' };
}

export function openQuestionOf(row: Pick<MemoryRow, 'open_question_json'>): OpenQuestion | null {
  return parse<OpenQuestion>(row.open_question_json);
}

/** The most of the owner's words a memory keeps. */
export const MAX_OWNER_WORDS = 1000;

/** What the owner's agreement with a memory as it stands says: it is true, it is over, or it is out. */
export function standingAct(row: Pick<MemoryRow, 'expired_at' | 'invalid_at'>): OwnerAct {
  if (row.expired_at !== null) return 'retired';
  return row.invalid_at !== null ? 'ended' : 'confirmed';
}

/**
 * A statement the owner ruled out: one they retired (unless as a repeat of one they kept), or one
 * they replaced with a text of their own.
 * Their own text also carries `corrected`, and leaves with its note without being ruled out.
 */
export function isRuledOut(row: Pick<MemoryRow, 'owner_word_json' | 'updated_at' | 'expired_at' | 'expire_reason'>): boolean {
  if (row.expired_at === null) return false;
  const act = ownerWordOf(row)?.act;
  return (act === 'retired' && !row.expire_reason?.startsWith('duplicate-of:')) || (act === 'corrected' && row.expire_reason !== 'source-deleted');
}

export function ownerWord(act: OwnerAct, says: OwnerSays, at: string): OwnerWord {
  const words = says.words?.trim();
  return {
    at, act,
    ...(words ? { words: words.slice(0, MAX_OWNER_WORDS) } : {}),
    via: says.via,
    ...(says.ref !== undefined ? { ref: says.ref } : {}),
  };
}

/** How near a memory must be for the owner's word on another to bear on it, and how many of them are checked. */
const BEARS_ON = { within: 0.2, most: 5 } as const;

/**
 * Put the owner's word on a row, closing any open question. Call inside the change's transaction. The
 * closest memories nobody has settled go in line for the check, which sees that word beside them: one
 * answer then settles what says the same, or the opposite, elsewhere.
 */
export function writeOwnerWord(db: Database.Database, memoryId: number, word: OwnerWord): void {
  db.prepare('UPDATE memories SET owner_word_json = ?, open_question_json = NULL WHERE id = ?').run(JSON.stringify(word), memoryId);
  if (word.earlier) return;
  const near = db.prepare(
    `SELECT m.id, vec_distance_cosine(v.vector, own.vector) AS far
       FROM memories o JOIN memory_embedding_vec own ON own.id = o.vec_id
       JOIN memories m ON m.id <> o.id AND m.expired_at IS NULL AND m.invalid_at IS NULL AND m.owner_word_json IS NULL
       JOIN memory_embedding_vec v ON v.id = m.vec_id
      WHERE o.id = ? AND far <= ? ORDER BY far LIMIT ?`,
  ).all(memoryId, BEARS_ON.within, BEARS_ON.most) as Array<{ id: number }>;
  markDue(db, near.map(({ id }) => ({ memory_id: id, why: `the user has ruled on memory ${memoryId}, which is close to it`, other_id: memoryId })), word.at);
}

/**
 * Mark a memory the owner settled as open: a source newer than their word says otherwise. The first
 * disagreement stands until they answer, so a run of notes does not keep moving the question. Its
 * `updated_at` stays, since the memory itself did not change: the memory note leaves this mark out of
 * what it compares, as it does `predecessors`. Returns whether it was marked now.
 */
export function markOpen(db: Database.Database, memoryId: number, question: OpenQuestion): boolean {
  return db.prepare('UPDATE memories SET open_question_json = ? WHERE id = ? AND open_question_json IS NULL')
    .run(JSON.stringify(question), memoryId).changes === 1;
}

/**
 * A text as one statement is told from another: the same words in the same order, letter case,
 * punctuation and articles aside. Nothing looser will do for what the owner ruled out. Vectors put
 * "is the CFO" and "is not the CFO" 0.02 apart, and Tuesday and Thursday 0.05 (nomic, 2026-12-23), so
 * a near match would refuse the correction along with the mistake, and no memory would say so.
 */
export function statementOf(text: string): string {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+(?:['’.:,/-][\p{L}\p{N}\p{M}]+)*|[\p{S}%#]|(?<![\p{L}\p{N}])-(?=\p{N})/gu) ?? [])
    .filter((word) => word !== 'a' && word !== 'an' && word !== 'the').join(' ');
}
