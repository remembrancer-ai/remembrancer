import type Database from 'better-sqlite3';
import { getMeta, setMeta } from '../db/meta.js';
import { EXPIRE_REASON_OWNER_EDIT, MEMORY_NOTE_VIA, writeOwnerWord, type OwnerAct } from './owner-word.js';

/**
 * The owner's word on what they had already ruled on before memories carried it (`owner-word.ts`),
 * so an upgrade keeps that work. It reads what the database kept, on any install:
 *
 * - **the memory note's receipts:** what they added, corrected, retired or brought back there;
 * - **their own memories:** `source` `owner` (typed in the memory note) or `web-app` (typed in the
 *   web app);
 * - **memories brought back** (`memory_history`), except by the undo of an extraction run;
 * - **texts corrected in a chat:** a new version of a memory of the suite's own (`curator`, `owner`)
 *   that rests on a chat. Only a chat's update makes one: a chat's own new memory keeps the chat's
 *   source, and the conversation sweep names a conversation by its bare id, where a chat gives the
 *   message too (`<conversation>#<n>`) or words of its own;
 * - **memories a chat retired as wrong** or at the owner's ask, by the reason it gave.
 *
 * `changed_by` alone proves nothing: starting a subject or date backfill from a chat sets it on
 * every memory it reaches.
 *
 * Where the record is unclear nothing is marked: a missed mark leaves a memory as it was, open to
 * the checks, while a wrong one would keep the checks from fixing it. Marks made here carry
 * `earlier: true` and no quoted words, and `clearEarlierOwnerWords` takes them back out. They leave
 * `updated_at` alone, since the memories did not change.
 */
export interface EarlierOwnerWords {
  marked: number;
  by: Record<OwnerAct, number>;
}

const EXTRACTION_UNDO = 'extraction-run-undone';
/** How the conversation sweep names a conversation. */
const SWEEP_REF = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
/** A chat's reason that says the memory was wrong, or that the owner asked. One that says it repeats
 *  another ("duplicate of 812") says it is true. */
const SAID_WRONG = /\b(incorrect|inaccurate|wrong|false|untrue|mistaken|never (true|right|correct|happened|said)|not (true|right|correct|accurate)|owner|user)\b/i;
const SAID_AGAIN = /\b(duplicat\w*|merged?|consolidat\w*|supersed\w*|redundan\w*|repeats?|same as)\b/i;

interface Row {
  id: number;
  source: string;
  created_at: string;
  expired_at: string | null;
  invalid_at: string | null;
  expire_reason: string | null;
  superseded_by: number | null;
  evidence_kind: string;
  evidence_ref: string | null;
  changed_by: string | null;
  owner_word_json: string | null;
}

interface Found { act: OwnerAct; at: string; via: string }

export function findEarlierOwnerWords(db: Database.Database): Map<number, Found> {
  const rows = new Map((db.prepare(
    `SELECT id, source, created_at, expired_at, invalid_at, expire_reason, superseded_by, evidence_kind, evidence_ref, changed_by, owner_word_json
     FROM memories`,
  ).all() as Row[]).map((row) => [row.id, row]));
  const found = new Map<number, Found>();
  // The latest ruling on a memory is the one that stands.
  const add = (id: number, word: Found): void => {
    const before = found.get(id);
    if (!before || before.at <= word.at) found.set(id, word);
  };
  const current = (row: Row | undefined): row is Row => row !== undefined && row.expired_at === null && row.invalid_at === null;

  /** A text that took another's place, by an update or a merge. */
  const versions = new Set([...rows.values()].flatMap((row) => (row.expire_reason === 'superseded-by-update' && row.superseded_by !== null ? [row.superseded_by] : [])));
  for (const row of rows.values()) {
    // A later version may be a chat's wording: the receipts and the chats, below, say whose it is.
    if ((row.source === 'owner' || row.source === 'web-app') && current(row) && !versions.has(row.id)) {
      add(row.id, { act: 'stated', at: row.created_at, via: row.source === 'owner' ? MEMORY_NOTE_VIA : 'web app' });
    }
    if (row.expired_at === null || row.superseded_by !== null || row.changed_by === null || row.expire_reason === null) continue;
    if (row.expire_reason === EXPIRE_REASON_OWNER_EDIT || !SAID_WRONG.test(row.expire_reason) || SAID_AGAIN.test(row.expire_reason)) continue;
    add(row.id, { act: 'retired', at: row.expired_at, via: row.changed_by });
  }

  // A text corrected in a chat: the new version, and the text it ruled out, whatever became of the new one.
  for (const old of rows.values()) {
    if (old.expire_reason !== 'superseded-by-update' || old.superseded_by === null) continue;
    const next = rows.get(old.superseded_by);
    if (!next || (next.source !== 'curator' && next.source !== 'owner') || next.evidence_kind !== 'conversation') continue;
    if (next.evidence_ref === null || SWEEP_REF.test(next.evidence_ref)) continue;
    const word: Found = { act: 'corrected', at: next.created_at, via: 'a chat' };
    if (current(next)) add(next.id, word);
    add(old.id, word);
  }

  const history = db.prepare(
    `SELECT memory_id, changed_at, reason FROM memory_history WHERE change = 'reactivated' ORDER BY id`,
  ).all() as Array<{ memory_id: number; changed_at: string; reason: string | null }>;
  for (const entry of history) {
    const row = rows.get(entry.memory_id);
    if (entry.reason === EXTRACTION_UNDO || !current(row)) continue;
    add(row.id, { act: 'brought_back', at: entry.changed_at, via: entry.reason === EXPIRE_REASON_OWNER_EDIT ? MEMORY_NOTE_VIA : row.changed_by ?? 'a chat' });
  }

  const receipts = db.prepare(
    `SELECT source_memory_id AS source, result_memory_id AS result, outcome, applied_at FROM memory_note_receipts
     WHERE outcome IN ('created', 'updated', 'expired', 'reactivated') ORDER BY applied_at`,
  ).all() as Array<{ source: number | null; result: number | null; outcome: string; applied_at: string }>;
  for (const receipt of receipts) {
    const word = (act: OwnerAct): Found => ({ act, at: receipt.applied_at, via: MEMORY_NOTE_VIA });
    const source = receipt.source !== null ? rows.get(receipt.source) : undefined;
    const result = receipt.result !== null ? rows.get(receipt.result) : undefined;
    if (receipt.outcome === 'created' && current(result)) add(result.id, word('stated'));
    if (receipt.outcome === 'reactivated' && current(source)) add(source.id, word('brought_back'));
    if (receipt.outcome === 'expired' && source?.expire_reason === EXPIRE_REASON_OWNER_EDIT) add(source.id, word('retired'));
    if (receipt.outcome !== 'updated') continue;
    // A new text made a new version and ruled the old one out, even if they corrected that again
    // since; anything else changed in place.
    const versioned = source !== undefined && receipt.result !== null && source.id !== receipt.result;
    if (current(result)) add(result.id, word(versioned ? 'corrected' : 'confirmed'));
    if (versioned && source.expired_at !== null) add(source.id, word('corrected'));
  }
  for (const id of [...found.keys()]) if (rows.get(id)?.owner_word_json != null) found.delete(id);
  return found;
}

/** Mark what the owner had ruled on; the counts say what was found. Safe to run again. */
export function markEarlierOwnerWords(db: Database.Database): EarlierOwnerWords {
  const by: Record<OwnerAct, number> = { stated: 0, corrected: 0, confirmed: 0, brought_back: 0, ended: 0, retired: 0 };
  const marked = db.transaction(() => {
    const found = findEarlierOwnerWords(db);
    for (const [id, word] of found) {
      writeOwnerWord(db, id, { at: word.at, act: word.act, via: word.via, earlier: true });
      by[word.act] += 1;
    }
    return found.size;
  })();
  return { marked, by };
}

/** Take the marks of `markEarlierOwnerWords` back out; a word given since stays. */
export function clearEarlierOwnerWords(db: Database.Database): number {
  return db.prepare("UPDATE memories SET owner_word_json = NULL WHERE json_extract(owner_word_json, '$.earlier') = 1").run().changes;
}

const DONE_KEY = 'memories.earlier_owner_words';

/** Once for each database, at the first start with the marks. */
export function markEarlierOwnerWordsOnce(db: Database.Database): EarlierOwnerWords | null {
  if (getMeta(db, DONE_KEY) !== null) return null;
  return db.transaction(() => {
    const result = markEarlierOwnerWords(db);
    setMeta(db, DONE_KEY, new Date().toISOString());
    return result;
  })();
}
