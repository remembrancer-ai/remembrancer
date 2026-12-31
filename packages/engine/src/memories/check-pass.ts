import type Database from 'better-sqlite3';
import { calendarDate, wikiTimeZone } from '../wiki/today.js';
import { carryAttention, dueOf, markChecked, markDue } from './attention.js';
import { chatStillSays, latestOf, noteStillSays, type CheckRead, type PassageRef } from './check-packets.js';
import { keepsNames, standsFor } from './for-question.js';
import { isRuledOut, openQuestionOf, ownerWord, ownerWordOf, statementOf, type OpenQuestion, type OwnerAct } from './owner-word.js';
import { askOwner } from './questions.js';
import {
  datedByNote, endMemoryRow, endNoEarlierThanStart, expireMemoryRow, floatsToBytes, getMemoryRow, insertMemoryRow, insertMemoryVector, isRealDay, MEMORY_MAY_REPEAT,
  memoryRecency, newerThanWord, recordMemoryHistory, restateMemory, sameScopeBucket, toMemory, versionMemory, withStatedTime, withUntil,
} from './service.js';
import { addSource, carrySources, drawnFromSql, evidenceOf, keepReadVersions, sourcesOf, sourcesRead } from './sources.js';
import { SubjectGuard } from './subject-guard.js';
import { carrySubjects } from './subjects.js';
import { keepTidying, sameButTidied, TIDYING } from './tidy.js';
import type { MemoryRow } from './types.js';

/**
 * What the nightly check does with a verdict (memory plan step 4). A model judged one memory from its
 * own source and the newest notes (`check-packets.ts`); the rules that must not depend on it are here:
 *
 * - The owner's word stands. A newer note that says otherwise only opens a question for them. So it is
 *   with a memory they have shown in every chat, until they say otherwise themselves.
 * - A memory is retired only as a repeat of another, when its own sources, shown whole, don't say it,
 *   or when the owner ruled that very statement out. What is over is ended: it stays, as true until
 *   that day, with what replaced it.
 * - Nothing newer changes a rule (owner, 2026-12-21). Its own source, its own date or their word may.
 * - A note without a day settles nothing, and an older one only what it dates or what was never right.
 * - A reworded memory keeps its date and its sources. One a newer note brought up to date is that
 *   note's from then on: its day, and its main source.
 * - A wording taken from another memory may leave that one, or one close to it, with nothing more to say.
 *   Those are put in line to be read beside it, never retired for it: the new wording may lack a detail.
 * - What the check could not settle stays as it is. When it matters, the owner is asked. A question
 *   the notes answer since is closed, which is a change like any other (`answered`).
 * - A change the user turned down, before it was made or after, makes the memory their word as it stands
 *   (owner, 2026-12-27): without that the next night proposed it again. Not so a whole run taken back,
 *   which says nothing about each of its memories.
 *
 * Every change is one row in `memory_history` (`checked`), which `undoChecks` reads: no table of its
 * own. A memory changed again since is left alone by both, but tidying (`tidy.ts`) is no such change to an undo.
 */

export const VERDICTS = ['stands', 'ended', 'never_right', 'part_changed', 'same_as', 'cannot_tell'] as const;

export interface CheckVerdict {
  memory_id: number;
  /** The memory as the packet read it (`CheckPacket.read`). */
  read: CheckRead;
  verdict: (typeof VERDICTS)[number];
  /** The memory that says all of it already, for `same_as`. */
  same_as?: number | undefined;
  /** The sentence as it should read now. */
  now_reads?: string | undefined;
  /** The day it stopped holding, when a passage tells. */
  day?: string | undefined;
  /** What to ask the owner when nothing settles it. */
  ask?: string | undefined;
  /** Whether its own source says it. */
  source_says: 'fully' | 'says_less' | 'no';
  /** The passage the verdict rests on. */
  rests_on?: PassageRef | undefined;
  /** What its source says, checked against the source by the caller: kept with a memory that has none. */
  details?: { quote: string; said_by?: string | undefined; standing?: 'settled' | 'planned' | 'view' | undefined; reach?: string | undefined } | undefined;
  /** The user was shown a change to this memory and wants it left as it is, whatever the verdict. */
  turned_down?: true | undefined;
}

export const CHECK_OUTCOMES = ['stands', 'answered', 'reworded', 'corrected', 'changed', 'ended', 'repeat', 'removed', 'asked', 'unclear', 'skipped'] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export interface CheckResult {
  /** The memory judged. */
  memory_id: number;
  outcome: CheckOutcome;
  category: string | null;
  before: string;
  /** How it reads now, or what replaced it. */
  after?: string;
  /** The memory that says it now: its new version, what replaced it, or the one it repeats. */
  now_id?: number;
  /** The day it ended. */
  until?: string;
  ask?: string;
  /** What the change rests on. */
  because?: { node_id?: string; title?: string; memory_id?: number; day: string | null; text: string };
  /** Why nothing was done, for `skipped` and `unclear`. */
  why?: string;
  /** The memories it was said to disagree with that this verdict was shown. */
  told?: number[];
}

interface CheckDeps {
  embed: (text: string) => Promise<Float32Array>;
  /** Whether the owner ruled this statement out. */
  ruledOut: (content: string, linked: readonly string[]) => boolean;
}

/** The longest sentence a memory is reworded to. */
const MOST_CHARS = 1000;
/** Why a memory left, as `expire_reason` keeps it. */
const NOT_IN_SOURCE = 'not-in-its-source';
const UNDONE = 'check-undone';
/** How near a memory must be to a wording taken from another to be read beside it, and how many are. */
const BESIDE = { within: 0.2, most: 5 } as const;
/** How the reason begins for which those are in line. */
const REWORDED = 'the check reworded memory ';

type Plan =
  | { do: 'nothing'; outcome: 'stands' | 'unclear' | 'skipped'; why?: string }
  | { do: 'reword'; outcome: 'reworded' | 'corrected' | 'changed'; text: string }
  | { do: 'end' }
  | { do: 'repeat'; of: MemoryRow }
  | { do: 'remove'; reason: string; by?: MemoryRow }
  | { do: 'ask'; says: string; ask?: string };

/** Where the user turned a change down, as their word on the memory keeps it. */
const TURNED_DOWN_VIA = 'memory check';
const turnedDown = (db: Database.Database, id: number, act: OwnerAct, now: string): void => restateMemory(db, id, ownerWord(act, { via: TURNED_DOWN_VIA }, now), now);

const nothing = (outcome: 'stands' | 'unclear' | 'skipped', why?: string): Plan => ({ do: 'nothing', outcome, ...(why !== undefined ? { why } : {}) });
const oneLine = (text: string | undefined): string => text?.trim().replace(/\s+/g, ' ') ?? '';
/** The new sentence, when it says something else. */
const newWording = (memory: MemoryRow, verdict: CheckVerdict): string => { const text = oneLine(verdict.now_reads); return text !== '' && statementOf(text) !== statementOf(memory.content) ? text : ''; };

/** What to do about one verdict, by the rules above. */
function planFor(db: Database.Database, memory: MemoryRow | undefined, verdict: CheckVerdict, deps: CheckDeps, guard: SubjectGuard, today: string): Plan {
  if (!memory || memory.expired_at !== null) return nothing('skipped', 'no longer live');
  if (memory.invalid_at !== null) return nothing('skipped', 'already over');
  if (memory.updated_at !== verdict.read.updated_at) return nothing('skipped', 'changed since it was read');

  const { rests_on: rests, verdict: says } = verdict;
  // A proposal can wait for weeks, an answer for a day.
  if (rests?.node_id !== undefined && !noteStillSays(db, rests.node_id, rests.text)) return nothing('skipped', 'the note it rests on no longer says so');
  // Of its own, what names no note is the memory's text or a passage of the chat it is from, which can be saved again with other messages (Codex, #924).
  if (rests?.from === 'own' && rests.node_id === undefined && rests.text !== oneLine(memory.content) && !chatStillSays(db, memory, rests.text)) return nothing('skipped', 'the chat it rests on no longer says so');
  const from = rests?.from;
  const reads = newWording(memory, verdict);
  const ask = oneLine(verdict.ask);
  const question = (): Plan => ({ do: 'ask', says: rests?.text ?? '', ...(ask !== '' ? { ask } : {}) });
  /** Not enough to change anything, though the model may have worded what to ask. */
  const open = (why: string): Plan => (ask !== '' ? question() : nothing('unclear', why));

  const word = ownerWordOf(memory);
  if (word) {
    const news = says !== 'stands' && says !== 'same_as' && from === 'newer' && newerThanWord(db, word, { nodeId: rests!.node_id, at: rests!.day ?? '' });
    return news ? question() : nothing('stands');
  }
  const theirs = from === 'ruled_out' || from === 'owner';
  // They chose it, sentence and all: a preview reworded five of these to the one occasion each was noted at.
  if (memory.always_show === 1 && !theirs) {
    if (says !== 'stands' && says !== 'same_as' && from === 'newer') return question();
    // A change that is only held back answers no question they were asked (Codex, #939).
    return says === 'stands' || openQuestionOf(memory) === null ? nothing('stands') : nothing('unclear', 'it is shown in every chat, so only the user changes it');
  }
  const rule = memory.category === 'rule';
  const linked = guard.linkedOf([memory.id]).get(memory.id) ?? [];
  const isApart = (other: MemoryRow): boolean => guard.apart(linked, guard.linkedOf([other.id]).get(other.id) ?? []);
  // Neither changes it nor is worth asking about, whatever the verdict.
  if (rests?.memory_id !== undefined && says !== 'same_as') {
    const other = from === 'ruled_out' ? getMemoryRow(db, rests.memory_id) : latestOf(db, rests.memory_id);
    const why = !other || (from !== 'ruled_out' && other.invalid_at !== null) || other.id === memory.id ? 'the memory it rests on no longer holds'
      : isApart(other) ? 'the memory it rests on is about someone or something else' : null;
    if (why !== null) return says === 'stands' ? nothing('stands') : nothing('unclear', why);
    // Corrected since, it may agree with this one now.
    if (from !== 'ruled_out' && !stillSays(db, rests.memory_id, other!, rests.text)) return says === 'stands' ? nothing('stands') : nothing('skipped', 'the memory it rests on has changed');
  }
  if (says === 'cannot_tell') return open('the notes do not settle it');

  if (says === 'same_as') {
    const other = verdict.same_as === undefined ? undefined : repeated(db, verdict.same_as);
    if (other === 'changed') return nothing('skipped', 'the memory it repeats has changed');
    // As something other than a rule, a rule would no longer be shown as one.
    if (!other || other.id === memory.id || other.invalid_at !== null || isApart(other) || !filedAlike(other, memory) || (rule && other.category !== 'rule')) return nothing('stands');
    return { do: 'repeat', of: other };
  }

  const undated = from === 'undated';
  const onlyOlder = `only an older ${rests?.memory_id !== undefined ? 'memory' : 'note'} says so`;
  if (says === 'stands') {
    // The wording may take in what another passage adds, but not one that may be older than the memory, and
    // it loses no name or figure: what still stands was right to have them.
    if (reads === '' || !keepsNames(reads, memory.content) || !rests || undated || from === 'older' || (rule && from !== 'own' && !theirs)) return nothing('stands');
  }
  if (says === 'never_right' && reads === '') {
    // Only the very statement they ruled out goes with their ruling: one that reads like it may be the right one.
    if (from === 'ruled_out' && deps.ruledOut(memory.content, linked)) return { do: 'remove', reason: `ruled-out:${rests!.memory_id}` };
    // They have answered it: what they said stands in its place, where it is filed alike (Codex, #931), though not as a rule for one that is none.
    if (from === 'owner') {
      const settled = rests?.memory_id === undefined ? undefined : latestOf(db, rests.memory_id);
      const theirWord = settled && ownerWordOf(settled);
      // Unless this one came after they spoke: then it is news to them.
      const news = theirWord && newerThanWord(db, theirWord, { nodeId: memory.evidence_node_id, ref: memory.evidence_ref, at: memory.created_at });
      if (settled && !news && filedAlike(settled, memory) && (!rule || settled.category === 'rule')) return { do: 'remove', reason: `settled-by:${settled.id}`, by: settled };
    }
    if (theirs || (rule && from !== 'own')) return rests ? question() : nothing('unclear', 'no passage shows it');
    if (verdict.source_says !== 'no') return open('nothing says how it should read');
    if (verdict.read.source !== 'read') return open('its source could not be read whole');
    // A repeat was merged into it, or its note was edited, while the model read: that may say it.
    return JSON.stringify(sourcesRead(db, memory)) === JSON.stringify(verdict.read.sources) ? { do: 'remove', reason: NOT_IN_SOURCE } : nothing('skipped', 'its sources have changed since they were read');
  }
  if (undated) return open('the note that says so has no day');
  if (says !== 'stands') {
    if (!rests) return nothing('unclear', says === 'ended' ? 'no passage shows that it ended' : 'no passage shows it');
    if (rule && from !== 'own' && !theirs) return question();
  }

  if (says === 'ended') {
    const given = verdict.day !== undefined && isRealDay(verdict.day) ? verdict.day : null;
    if (from === 'own' && given !== null && given > today) return nothing('unclear', 'its last day has not come yet');
    // An older note can give the day it was to end, no more.
    if (from === 'older' && (given === null || given > today || given < (memory.valid_at ?? memory.created_at).slice(0, 10))) return open(onlyOlder);
    // Nor does a note end it by saying what the owner has ruled out.
    if (reads !== '' && deps.ruledOut(reads, linked)) return nothing('unclear', 'the user has ruled the new wording out');
    return { do: 'end' };
  }
  if (reads === '') return open('nothing says how it should read');
  if (says === 'part_changed' && from === 'older') return open(onlyOlder);
  if (reads.length > MOST_CHARS) return nothing('unclear', 'the new wording is too long');
  if (deps.ruledOut(reads, linked)) return nothing('unclear', 'the user has ruled the new wording out');
  const other = sameStatement(db, reads, memory, isApart);
  return other && !(rule && other.category !== 'rule') ? { do: 'repeat', of: other }
    : { do: 'reword', outcome: says === 'stands' ? 'reworded' : says === 'part_changed' ? 'changed' : 'corrected', text: reads };
}

/** The memory another is said to repeat, or the one that was itself a repeat of. A new version may say something else. */
function repeated(db: Database.Database, id: number): MemoryRow | 'changed' | undefined {
  let row = getMemoryRow(db, id);
  for (let steps = 0; row && row.expired_at !== null; steps++) {
    if (steps === 10 || row.superseded_by === null || !row.expire_reason?.startsWith('duplicate-of:')) return 'changed';
    row = getMemoryRow(db, row.superseded_by);
  }
  return row;
}

/** Whether what became of a memory (`latestOf`) says what was read of it: the same words, or it was found a repeat. */
function stillSays(db: Database.Database, id: number, now: MemoryRow, read: string): boolean {
  const same = read.endsWith('…') ? oneLine(now.content).startsWith(read.slice(0, -1)) : statementOf(now.content) === statementOf(read);
  return same || (now.id !== id && repeated(db, id) !== 'changed');
}

/** Filed in one place, on the same note or on none: a memory filed on a note is not shown in every chat,
 *  so it can't stand in for one that is. */
const filedAlike = (one: MemoryRow, other: MemoryRow): boolean => sameScopeBucket(one, other.scope, other.node_id ?? undefined);

/** The live memory that makes this very statement, about the same people and companies as far as is known. */
function sameStatement(db: Database.Database, text: string, memory: MemoryRow, isApart: (other: MemoryRow) => boolean): MemoryRow | undefined {
  const statement = statementOf(text);
  const rows = db.prepare('SELECT id, content FROM memories WHERE expired_at IS NULL AND invalid_at IS NULL AND id <> ?').all(memory.id) as Array<{ id: number; content: string }>;
  return rows.filter((row) => statementOf(row.content) === statement).map((row) => getMemoryRow(db, row.id)!).find((row) => filedAlike(row, memory) && !isApart(row));
}

const cut = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

/** What one change does in the database, taken back at once: what it would come to. */
const REHEARSED = Symbol('rehearsed');
function rehearse<T>(db: Database.Database, act: () => T): T {
  let result: { is: T } | undefined;
  try {
    db.transaction(() => { result = { is: act() }; throw REHEARSED; })();
  } catch (e) {
    if (e !== REHEARSED) throw e;
  }
  return result!.is;
}

/**
 * Carry out the verdicts of one run, one transaction a memory. `dryRun` does the same and takes each
 * back at once, so it tells what each verdict would come to by itself. A verdict that fails is told
 * as `skipped` and the others go on: what was done is always reported.
 */
export async function applyChecks(
  db: Database.Database, run: string, verdicts: readonly CheckVerdict[], deps: CheckDeps, opts: { dryRun?: boolean | undefined; now?: string } = {},
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const guard = SubjectGuard.build(db);
  const today = calendarDate(Date.parse(opts.now ?? new Date().toISOString()), wikiTimeZone(db));
  for (const verdict of verdicts) {
    const seen = getMemoryRow(db, verdict.memory_id);
    const base = {
      memory_id: verdict.memory_id, category: seen?.category ?? null, before: seen?.content ?? '',
      ...(verdict.read.told ? { told: verdict.read.told } : {}),
    };
    const made = opts.dryRun ? undefined : madeBefore(db, run, verdict);
    if (made) { results.push({ ...base, ...made }); continue; }
    try {
      if (verdict.turned_down) {
        const leave = (): Omit<CheckResult, keyof typeof base> => leaveAsItIs(db, verdict, opts.now ?? new Date().toISOString());
        results.push({ ...base, ...(opts.dryRun ? rehearse(db, leave) : db.transaction(leave)()) });
        continue;
      }
      const plan = planFor(db, seen, verdict, deps, guard, today);
      // What the sentence says now, for a new version or for what replaced it.
      const text = plan.do === 'reword' ? plan.text : plan.do === 'end' && verdict.rests_on?.from === 'newer' && newWording(seen!, verdict).length <= MOST_CHARS ? newWording(seen!, verdict) : '';
      const vector = text === '' ? undefined : await deps.embed(text);
      const now = opts.now ?? new Date().toISOString();
      const act = (): Omit<CheckResult, keyof typeof base> => {
        // The vector took a moment: the memory is read again before anything is written.
        const memory = getMemoryRow(db, verdict.memory_id);
        // Sent twice, the other call may have made the change meanwhile.
        const already = vector && !opts.dryRun ? madeBefore(db, run, verdict) : undefined;
        if (already) return already;
        return carryOut(db, memory, vector ? planFor(db, memory, verdict, deps, guard, today) : plan, verdict, { run, now, today, text, vector, guard });
      };
      const result = opts.dryRun ? rehearse(db, act) : db.transaction(act)();
      // A memory the rehearsal wrote is gone again.
      if (opts.dryRun && result.now_id !== undefined && !getMemoryRow(db, result.now_id)) delete result.now_id;
      results.push({ ...base, ...result });
    } catch (e) {
      results.push({ ...base, outcome: 'skipped', why: `could not be applied: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  return results;
}

/** The changes of the check. */
const CHANGED = "FROM memory_history WHERE change = 'checked' AND json_extract(previous_json, '$.run') IS NOT NULL";
/** Those that were not undone. */
const CHECKED = `${CHANGED}
      AND id NOT IN (SELECT json_extract(previous_json, '$.undid') FROM memory_history WHERE json_extract(previous_json, '$.undid') IS NOT NULL)`;

/** What this run did to a memory already. The Curator sends a verdict again when the answer to it was lost,
 *  and then hears what it did the first time, so that no change goes unlisted. */
function madeBefore(db: Database.Database, run: string, { memory_id: id, read }: CheckVerdict): Omit<CheckResult, 'memory_id' | 'category' | 'before'> | undefined {
  const row = db.prepare(`SELECT memory_id, previous_json ${CHECKED} AND json_extract(previous_json, '$.run') = @run
      AND (memory_id = @id OR json_extract(previous_json, '$.replaces') = @id) ORDER BY id DESC LIMIT 1`).get({ run, id }) as { memory_id: number; previous_json: string } | undefined;
  if (!row) return undefined;
  const { outcome, because, replaces, open_question: closed, was } = JSON.parse(row.previous_json) as Kept;
  const memory = getMemoryRow(db, row.memory_id);
  if (!memory || (was !== undefined && was !== read.updated_at)) return undefined;
  const now = replaces !== undefined ? memory : memory.superseded_by === null ? undefined : getMemoryRow(db, memory.superseded_by);
  const ask = outcome === 'answered' ? closed?.ask ?? closed?.says : outcome === 'asked' ? openQuestionOf(memory)?.ask : undefined;
  return {
    outcome, ...(because ? { because } : {}), ...(ask !== undefined ? { ask } : {}), ...(now ? { after: now.content, now_id: now.id } : {}),
    ...(outcome === 'ended' && memory.invalid_at !== null ? { until: memory.invalid_at.slice(0, 10) } : {}),
  };
}

/** What a change keeps in the history of the memory it is about, for whoever reads it and for the undo. */
interface Kept {
  run?: string;
  outcome: CheckOutcome;
  because?: CheckResult['because'];
  /** The memory's `updated_at` before. */
  was?: string;
  /** How often it had been put in line when it was read. */
  marks?: number;
  /** The version it replaces. */
  replaces?: number;
  /** The memory written as its replacement. */
  wrote?: number;
  /** What another memory was given. */
  gave?: Gift;
  /** Its own open question, which this closed. */
  open_question?: OpenQuestion;
  /** The questions about other memories that it raised, as they were. */
  asked?: Array<{ memory_id: number; open_question: OpenQuestion }>;
  superseded_by?: number | null;
}

interface CarryContext { run: string; now: string; today: string; text: string; vector: Float32Array | undefined; guard: SubjectGuard }

/** Do what was planned for one memory. Inside its transaction. */
function carryOut(db: Database.Database, memory: MemoryRow | undefined, plan: Plan, verdict: CheckVerdict, { run, now, today, text, vector, guard }: CarryContext): Omit<CheckResult, 'memory_id' | 'category' | 'before'> {
  if (plan.do === 'nothing' || !memory) {
    const { outcome, why } = plan.do === 'nothing' ? plan : { outcome: 'skipped' as const, why: undefined };
    if (outcome !== 'skipped') {
      keepWords(db, memory!, verdict, now);
      const closed = settle(db, memory!, outcome, run, verdict, now);
      if (closed) return { outcome: 'answered', ask: closed.ask ?? closed.says };
    }
    return { outcome, ...(why !== undefined ? { why } : {}) };
  }
  const { rests_on: rests, read } = verdict;
  const title = rests?.node_id === undefined ? undefined : (db.prepare('SELECT title FROM nodes WHERE id = ?').pluck().get(rests.node_id) as string | undefined) ?? '';
  const because = rests && {
    day: rests.day, text: cut(rests.text, 500), ...(rests.memory_id !== undefined ? { memory_id: rests.memory_id } : {}), ...(rests.node_id !== undefined ? { node_id: rests.node_id, title: title! } : {}),
  };
  const reason = rests ? `${cut(rests.text, 200)}${title ? ` (${title}${rests.day !== null ? `, ${rests.day}` : ''})` : ''}` : null;
  const own = openQuestionOf(memory);
  const kept = (outcome: CheckOutcome): Kept => ({ run, outcome, was: memory.updated_at, marks: read.marks, ...(because ? { because } : {}) });
  const told = because ? { because } : {};
  // Another note's own words, which the new wording rests on.
  const source = rests?.node_id !== undefined && rests.from !== 'own' ? {
    kind: 'note' as const, node_id: rests.node_id, quote: rests.text,
    hash: rests.hash ?? (db.prepare('SELECT content_hash FROM nodes WHERE id = ?').pluck().get(rests.node_id) as string | null | undefined) ?? undefined,
  } : undefined;
  const byNewer = rests?.from === 'newer';
  switch (plan.do) {
    case 'ask': {
      const question = { ...(plan.ask !== undefined ? { ask: plan.ask } : {}) };
      const marked = askOwner(db, memory.id, {
        since: now, says: cut(plan.says, 500), ...question,
        // A memory merged into another earlier in this run says it no more: that other one does. What
        // the owner corrected is named itself, not the correction.
        ...(rests?.node_id !== undefined ? { node_id: rests.node_id } : {}), ...(rests?.memory_id !== undefined ? { memory_id: (rests.from === 'ruled_out' ? undefined : latestOf(db, rests.memory_id)?.id) ?? rests.memory_id } : {}),
      });
      if (marked) recordMemoryHistory(db, memory.id, 'checked', reason, { ...kept('asked') }, now);
      keepReadVersions(db, memory, read.sources);
      markChecked(db, memory.id, 'asked', now, read.marks);
      return marked ? { outcome: 'asked', ...told, ...question } : { outcome: 'unclear', why: 'the user has been asked about it already' };
    }
    case 'reword': {
      // The present wording is the newer note's, or the other memory's: so are its day and its source.
      const changed = plan.outcome === 'changed' && (byNewer || rests?.from === 'other' || rests?.from === 'owner');
      const noted = memoryRecency(toMemory(memory));
      const said = changed && rests!.day !== null ? datedByNote(rests!.day, undefined, now) : noted;
      const other = rests?.memory_id !== undefined && rests.from !== 'ruled_out' ? latestOf(db, rests.memory_id) : undefined;
      // The next check calls newer what was written after the main source, so that is the one the present wording is from.
      const theirs = changed && !byNewer && other && other.evidence_kind !== 'unknown' ? sourcesOf(db, other)[0] : undefined;
      const evidence = source && byNewer && plan.outcome !== 'reworded' ? source : theirs && evidenceOf(theirs);
      const asked = questionsRaisedBy(db, memory.id);
      const id = versionMemory(db, memory, {
        sameFact: plan.outcome === 'reworded',
        content: plan.text, category: memory.category, now,
        // Other words for the same fact leave its times alone, its last day too.
        metadataJson: plan.outcome === 'reworded' ? memory.metadata_json : withUntil(withStatedTime(memory.metadata_json, null), null),
        validAt: plan.outcome === 'reworded' ? memory.valid_at ?? memory.created_at : said > noted ? said : noted,
        ...(evidence ? { evidence, keepSources: true } : {}),
      }, vector);
      const now_ = getMemoryRow(db, id)!;
      const [main] = sourcesOf(db, memory);
      if (main && main.quote !== null) addSource(db, id, main, now);
      keepWords(db, now_, verdict, now);
      if (source) addSource(db, id, source, now);
      if (other) carrySources(db, other, id, now);
      keepReadVersions(db, now_, read.sources);
      recordMemoryHistory(db, id, 'checked', reason, { ...kept(plan.outcome), replaces: memory.id, ...asked }, now);
      if (other) markBeside(db, memory, now_, other, vector!, guard, now);
      markChecked(db, id, plan.outcome, now, read.marks);
      return { outcome: plan.outcome, ...told, after: plan.text, now_id: id };
    }
    case 'repeat': {
      const asked = questionsRaisedBy(db, memory.id);
      const gave = giving(db, plan.of.id, () => { carrySubjects(db, memory.id, plan.of.id, now); carrySources(db, memory, plan.of.id, now); });
      expireMemoryRow(db, memory.id, { reason: `duplicate-of:${plan.of.id}`, supersededBy: plan.of.id, now });
      recordMemoryHistory(db, memory.id, 'checked', `says no more than memory ${plan.of.id}`, { ...kept('repeat'), gave, ...asked }, now);
      // What put it in line since it was read is a doubt about the one that stays (Codex, #924).
      const { reasons, marks } = dueOf(db, memory.id);
      markDue(db, reasons.slice(0, Math.max(0, marks - read.marks)).map((reason) => ({ ...reason, memory_id: plan.of.id })), now);
      markChecked(db, memory.id, 'repeat', now, read.marks);
      return { outcome: 'repeat', ...told, after: plan.of.content, now_id: plan.of.id };
    }
    case 'remove': {
      const { reason: why, by } = plan;
      const asked = questionsRaisedBy(db, memory.id);
      // What the user said stands in its place, for what this one was about. Its sources say otherwise, so they are none of that one's.
      const gave = by && giving(db, by.id, () => carrySubjects(db, memory.id, by.id, now));
      expireMemoryRow(db, memory.id, { reason: why, supersededBy: by?.id, now });
      recordMemoryHistory(db, memory.id, 'checked', by ? `the user has said otherwise in memory ${by.id}` : why === NOT_IN_SOURCE ? 'its own source does not say it' : 'the user has ruled this out',
        { ...kept('removed'), ...(gave ? { gave } : {}), ...asked }, now);
      markChecked(db, memory.id, 'removed', now, read.marks);
      return { outcome: 'removed', ...told, ...(by ? { after: by.content, now_id: by.id } : {}) };
    }
    case 'end': {
      // The day a passage gives, else that of what says so when it came later, else now.
      const given = [verdict.day, rests!.from === 'own' || rests!.from === 'older' ? null : rests!.day].find((day) => day != null && isRealDay(day) && day <= today);
      const invalidAt = endNoEarlierThanStart(memory, given == null ? now : `${given}T00:00:00.000Z`);
      const next = rests!.memory_id !== undefined ? rests!.from === 'ruled_out' || rests!.from === 'older' ? undefined : latestOf(db, rests!.memory_id) : vector ? replacedBy(db, memory, text, vector, rests!, guard) : undefined;
      let nowId = next?.id;
      if (nowId === undefined && vector && source) {
        nowId = insertMemoryRow(db, {
          source: memory.source, scope: memory.scope, node_id: memory.node_id, content: text, category: memory.category, metadata_json: null,
          created_at: now, updated_at: now, valid_at: rests!.day !== null ? datedByNote(rests!.day, undefined, now) : now,
          evidence_kind: 'note', evidence_node_id: source.node_id, evidence_hash: source.hash ?? null, evidence_ref: null,
        });
        insertMemoryVector(db, nowId, vector);
        addSource(db, nowId, source, now);
        markChecked(db, nowId, 'replacement', now);
      }
      keepWords(db, memory, verdict, now);
      const gave = nowId === undefined ? undefined : giving(db, nowId, () => carrySubjects(db, memory.id, nowId!, now));
      const asked = questionsRaisedBy(db, memory.id);
      endMemoryRow(db, memory.id, {
        invalidAt, supersededBy: nowId, reason, now,
        check: { ...kept('ended'), ...(next === undefined && nowId !== undefined ? { wrote: nowId } : {}), ...(gave ? { gave } : {}), ...asked, ...(own ? { open_question: own } : {}) },
      });
      // Any question about it is over with it.
      db.prepare('UPDATE memories SET open_question_json = NULL WHERE id = ?').run(memory.id);
      markChecked(db, memory.id, 'ended', now, read.marks);
      const after = next?.content ?? text;
      return { outcome: 'ended', ...told, until: invalidAt.slice(0, 10), ...(after !== '' ? { after } : {}), ...(nowId !== undefined ? { now_id: nowId } : {}) };
    }
  }
}

/**
 * A memory was given what another says: that one and the closest to the new wording go in line, where
 * they could be a repeat of it. One that was in line only for this itself puts no others there, or two
 * that take from each other would never leave it.
 */
function markBeside(db: Database.Database, before: MemoryRow, reworded: MemoryRow, from: MemoryRow, vector: Float32Array, guard: SubjectGuard, now: string): void {
  const { reasons } = dueOf(db, before.id);
  if (reasons.length > 0 && reasons.every(({ why }) => why.startsWith(REWORDED))) return;
  const near = db.prepare(
    `SELECT m.id, vec_distance_cosine(v.vector, @vector) AS far FROM memories m JOIN memory_embedding_vec v ON v.id = m.vec_id
      WHERE m.expired_at IS NULL AND m.invalid_at IS NULL AND m.id NOT IN (@reworded, @from) AND far <= @within ORDER BY far`,
  ).all({ vector: floatsToBytes(vector), reworded: reworded.id, from: from.id, within: BESIDE.within }) as Array<{ id: number }>;
  const linked = guard.linkedOf([before.id]).get(before.id) ?? [];
  const mayRepeat = (row: MemoryRow): boolean => ownerWordOf(row) === null && filedAlike(row, reworded) && !guard.apart(linked, guard.linkedOf([row.id]).get(row.id) ?? []);
  const close = near.map(({ id }) => getMemoryRow(db, id)!).filter(mayRepeat).slice(0, BESIDE.most);
  const why = `${REWORDED}${before.id} as ${reworded.id}, which may say all of this one`;
  markDue(db, [...(mayRepeat(from) ? [from] : []), ...close].map(({ id }) => ({ memory_id: id, why, other_id: reworded.id })), now);
}

/** The user turned the change down. Sent again, or settled by them since, there is nothing more to do. */
function leaveAsItIs(db: Database.Database, { memory_id: id, read }: CheckVerdict, now: string): { outcome: 'stands' | 'skipped'; why?: string } {
  const memory = getMemoryRow(db, id);
  if (!memory || memory.expired_at !== null) return { outcome: 'skipped', why: 'no longer live' };
  if (memory.invalid_at !== null) return { outcome: 'skipped', why: 'already over' };
  if (!ownerWordOf(memory)) {
    if (memory.updated_at !== read.updated_at) return { outcome: 'skipped', why: 'changed since it was read' };
    turnedDown(db, id, 'confirmed', now);
  }
  markChecked(db, id, 'stands', now, read.marks);
  return { outcome: 'stands' };
}

/** Keep what the source says in its own words, for a memory from before notes were read with quotes. */
function keepWords(db: Database.Database, memory: MemoryRow, { details }: CheckVerdict, now: string): void {
  const [source, more] = details ? sourcesOf(db, memory) : [];
  if (!details || !source || more || source.quote !== null) return;
  addSource(db, memory.id, { ...source, quote: details.quote, said_by: details.said_by ?? null, standing: details.standing ?? null, reach: details.reach ?? null, added_at: now }, now);
}

/** Nothing about the memory changes: it leaves the line, and a question about it that the check now
 *  answers is closed: that question is returned. */
function settle(db: Database.Database, memory: MemoryRow, outcome: 'stands' | 'unclear', run: string, { read }: CheckVerdict, now: string): OpenQuestion | null {
  const open = outcome === 'stands' && ownerWordOf(memory) === null ? openQuestionOf(memory) : null;
  if (open) {
    const kept: Kept = { run, outcome: 'answered', open_question: open };
    recordMemoryHistory(db, memory.id, 'checked', 'the notes answer the question about it', { ...kept }, now);
    db.prepare('UPDATE memories SET open_question_json = NULL WHERE id = ?').run(memory.id);
  }
  keepReadVersions(db, memory, read.sources);
  markChecked(db, memory.id, open ? 'answered' : outcome, now, read.marks);
  return open;
}

/** The memory that already says what followed: this very statement, or a close one from the same note. */
function replacedBy(db: Database.Database, memory: MemoryRow, text: string, vector: Float32Array, rests: PassageRef, guard: SubjectGuard): MemoryRow | undefined {
  const linked = guard.linkedOf([memory.id]).get(memory.id) ?? [];
  const isApart = (other: MemoryRow): boolean => guard.apart(linked, guard.linkedOf([other.id]).get(other.id) ?? []);
  const same = sameStatement(db, text, memory, isApart);
  if (same) return same;
  const near = db.prepare(
    `SELECT m.id, vec_distance_cosine(v.vector, @vector) AS far FROM memories m JOIN memory_embedding_vec v ON v.id = m.vec_id
      WHERE m.expired_at IS NULL AND m.invalid_at IS NULL AND m.id <> @memory AND ${drawnFromSql('m', '@note')} ORDER BY far LIMIT 5`,
  ).all({ vector: floatsToBytes(vector), memory: memory.id, note: rests.node_id }) as Array<{ id: number; far: number }>;
  return near.filter(({ far }) => far <= MEMORY_MAY_REPEAT).map(({ id }) => getMemoryRow(db, id)!).find((row) => standsFor(row.content, text) && filedAlike(row, memory) && !isApart(row));
}

/** What a memory was given when another was merged into it or ended by it, so that the undo takes exactly that back. */
interface Gift {
  to: number;
  /** Its `updated_at` before and after. */
  was: string;
  left: string;
  sources: Array<{ source_key: string; quote: string | null }>;
  /** Subjects it got, or that were linked to a note (`before`: what they were linked to). */
  subjects: Array<{ name_key: string; node_id: string | null; before?: { node_id: string | null } }>;
  always_show: boolean;
}

const sourceRowsOf = (db: Database.Database, id: number) => db.prepare('SELECT source_key, quote FROM memory_sources WHERE memory_id = ?').all(id) as Gift['sources'];
const subjectRowsOf = (db: Database.Database, id: number) => db.prepare('SELECT name_key, node_id FROM memory_subjects WHERE memory_id = ?').all(id) as Array<{ name_key: string; node_id: string | null }>;

function giving(db: Database.Database, to: number, act: () => void): Gift {
  const before = { row: getMemoryRow(db, to)!, sources: new Set(sourceRowsOf(db, to).map((row) => row.source_key)), subjects: new Map(subjectRowsOf(db, to).map((row) => [row.name_key, row.node_id])) };
  act();
  const row = getMemoryRow(db, to)!;
  return {
    to, was: before.row.updated_at, left: row.updated_at, always_show: row.always_show === 1 && before.row.always_show !== 1,
    sources: sourceRowsOf(db, to).filter((one) => !before.sources.has(one.source_key)),
    subjects: subjectRowsOf(db, to).filter((one) => !before.subjects.has(one.name_key) || before.subjects.get(one.name_key) !== one.node_id)
      .map((one) => ({ ...one, ...(before.subjects.has(one.name_key) ? { before: { node_id: before.subjects.get(one.name_key)! } } : {}) })),
  };
}

/**
 * Take a gift back. When a later check merged one more into the memory, that may have brought the same,
 * so the gift passes to it whole and goes with that one's undo. A memory changed in any other way since
 * keeps what it was given: a further source or subject does little harm, and one too few would.
 */
function takeBack(db: Database.Database, gift: Gift, change: CheckedRow, giver: number, now: string): void {
  const memory = getMemoryRow(db, gift.to);
  if (!memory) return;
  const ids = { to: gift.to, giver, change: change.id };
  const next = db.prepare(
    `SELECT h.id, h.previous_json FROM memory_history h JOIN memories m ON m.id = h.memory_id
      WHERE h.id > @change AND json_extract(h.previous_json, '$.gave.to') = @to AND json_extract(h.previous_json, '$.gave.was') = @left
        AND m.id <> @giver AND m.superseded_by = @to ORDER BY h.id LIMIT 1`,
  ).get({ ...ids, left: gift.left }) as { id: number; previous_json: string } | undefined;
  if (next) {
    const kept = JSON.parse(next.previous_json) as Kept & { gave: Gift };
    kept.gave = {
      ...kept.gave, was: gift.was, always_show: kept.gave.always_show || gift.always_show,
      sources: [...kept.gave.sources, ...gift.sources], subjects: [...kept.gave.subjects, ...gift.subjects],
    };
    db.prepare('UPDATE memory_history SET previous_json = ? WHERE id = ?').run(JSON.stringify(kept), next.id);
    return;
  }
  const merged = db.prepare('SELECT 1 FROM memories WHERE superseded_by = @to AND id <> @giver AND expired_at > @at AND expire_reason <> @undone')
    .get({ to: gift.to, giver, at: change.changed_at, undone: UNDONE });
  if (!sameButTidied(db, memory, gift.left)) {
    // A later check changed it. Undone too, that one puts the memory back as it was before the gift, not
    // as the gift left it, or the change that made the memory could never be told unchanged again (#938).
    // So does tidying between the two.
    db.prepare(`UPDATE memory_history SET previous_json = json_set(previous_json, '$.was', @was)
      WHERE id > @change AND (change = 'checked' OR reason IN (${TIDYING})) AND json_extract(previous_json, '$.was') = @left
        AND COALESCE(json_extract(previous_json, '$.replaces'), memory_id) = @to`).run({ was: gift.was, left: gift.left, change: change.id, to: gift.to });
    return;
  }
  if (merged) return;
  // A check of it since moves the version of a source, a new reading its words.
  for (const { source_key, quote } of gift.sources) db.prepare('DELETE FROM memory_sources WHERE memory_id = ? AND source_key = ? AND quote IS ?').run(gift.to, source_key, quote);
  for (const { name_key, node_id, before } of gift.subjects) {
    if (before) db.prepare('UPDATE memory_subjects SET node_id = ? WHERE memory_id = ? AND name_key = ? AND node_id IS ?').run(before.node_id, gift.to, name_key, node_id);
    else db.prepare('DELETE FROM memory_subjects WHERE memory_id = ? AND name_key = ? AND node_id IS ?').run(gift.to, name_key, node_id);
  }
  // Turned off and on again since, it is the user's own choice, which leaves the memory's time alone.
  if (gift.always_show) {
    db.prepare(`UPDATE memories SET always_show = 0 WHERE id = @to AND NOT EXISTS (
      SELECT 1 FROM memory_history h WHERE h.memory_id = @to AND h.id > @change AND json_type(h.previous_json, '$.always_show') IS NOT NULL)`).run({ to: gift.to, change: change.id });
  }
  // As it was before, it can be told unchanged by an earlier change's undo.
  db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(gift.was, gift.to);
  keepTidying(db, gift.to, { from: gift.to, since: change.id, now });
}

/** The open questions about other memories that name this one: when it goes, they close or follow it. */
function questionsRaisedBy(db: Database.Database, id: number): Pick<Kept, 'asked'> {
  const rows = db.prepare("SELECT id, open_question_json FROM memories WHERE json_valid(open_question_json) AND json_extract(open_question_json, '$.memory_id') = ?").all(id) as Array<{ id: number; open_question_json: string }>;
  return rows.length === 0 ? {} : { asked: rows.map((row) => ({ memory_id: row.id, open_question: openQuestionOf(row)! })) };
}

/** End the memories whose own source gave a last day that has passed. No model is asked. One brought
 *  back since that day holds after all, and one the owner has shown in every chat is theirs to end. */
export function endPast(db: Database.Database, run: string, opts: { dryRun?: boolean | undefined; now?: string } = {}): CheckResult[] {
  const now = opts.now ?? new Date().toISOString();
  const today = calendarDate(Date.parse(now), wikiTimeZone(db));
  const rows = db.prepare(
    `SELECT * FROM memories WHERE expired_at IS NULL AND invalid_at IS NULL AND owner_word_json IS NULL AND always_show = 0
        AND json_valid(metadata_json) AND json_type(metadata_json, '$.until') = 'text' AND json_extract(metadata_json, '$.until') < ?
        AND NOT EXISTS (SELECT 1 FROM memory_history h WHERE h.memory_id = memories.id AND h.change = 'reactivated' AND substr(h.changed_at, 1, 10) > json_extract(metadata_json, '$.until')) ORDER BY id`,
  ).all(today) as MemoryRow[];
  const act = (): CheckResult[] => rows.flatMap((memory): CheckResult[] => {
    const until = (JSON.parse(memory.metadata_json!) as { until: string }).until;
    if (!isRealDay(until)) return [];
    const invalidAt = endNoEarlierThanStart(memory, `${until}T00:00:00.000Z`);
    const open = openQuestionOf(memory);
    const kept: Kept = { run, outcome: 'ended', was: memory.updated_at, ...questionsRaisedBy(db, memory.id), ...(open ? { open_question: open } : {}) };
    endMemoryRow(db, memory.id, { invalidAt, reason: `its source says it held until ${until}`, now, check: { ...kept } });
    db.prepare('UPDATE memories SET open_question_json = NULL WHERE id = ?').run(memory.id);
    markChecked(db, memory.id, 'ended', now);
    return [{ memory_id: memory.id, outcome: 'ended', category: memory.category, before: memory.content, until: invalidAt.slice(0, 10) }];
  });
  return opts.dryRun ? rehearse(db, act) : db.transaction(act)();
}

/** `run`: the one that had made the change. */
export interface UndoneCheck {
  memory_id: number;
  run: string | null;
  undone: boolean;
  content: string;
  why?: string;
  /** What the check had written in this one's place when it ended it, where that still stands: something else changed or uses it since, so both read as true now. */
  replacement_stays?: { memory_id: number; content: string };
}

interface CheckedRow { id: number; memory_id: number; changed_at: string; previous_json: string }

/**
 * Take back what the check did: a whole run, or the last change of single memories by the id they had
 * or have. The memory returns as it was, and so does what others were given or asked because of it.
 * One that was changed again since, by anything but tidying, is left, and says so. It is not checked again
 * for a while, unless something newer raises it. Sent again it tells what it undid the first time, since the answer may have
 * been lost, and undoes nothing more: a change before a memory's last one goes back with its run.
 *
 * `turnedDown`: the user named these because the change was wrong, so each memory that is back is their
 * word from then on. A question taken back is not: that they don't want it asked settles nothing.
 */
export function undoChecks(
  db: Database.Database, { run, memoryIds }: { run?: string | undefined; memoryIds?: readonly number[] | undefined },
  opts: { dryRun?: boolean | undefined; now?: string; turnedDown?: boolean | undefined; ruledOut?: (memory: MemoryRow) => boolean } = {},
): UndoneCheck[] {
  const now = opts.now ?? new Date().toISOString();
  const named = "SELECT value FROM json_each(@ids)";
  const found = db.prepare(`SELECT id, memory_id, changed_at, previous_json, json_extract(previous_json, '$.replaces') AS replaces, json_extract(previous_json, '$.wrote') AS wrote ${CHANGED}
      AND (@run IS NULL OR json_extract(previous_json, '$.run') = @run) AND (@ids IS NULL OR memory_id IN (${named}) OR replaces IN (${named}) OR wrote IN (${named})) ORDER BY id DESC`)
    .all({ run: run ?? null, ids: memoryIds ? JSON.stringify(memoryIds) : null }) as Array<CheckedRow & { replaces: number | null; wrote: number | null }>;
  const last = new Set((memoryIds ?? []).map((id) => found.find((row) => [row.memory_id, row.replaces, row.wrote].includes(id))));
  const rows = run !== undefined ? found : found.filter((row) => last.has(row));
  const undo = db.prepare(`SELECT u.memory_id, COALESCE(m.content, '') AS content FROM memory_history u LEFT JOIN memories m ON m.id = u.memory_id WHERE json_extract(u.previous_json, '$.undid') = ?`);
  const act = (row: CheckedRow): UndoneCheck => {
    const before = undo.get(row.id) as { memory_id: number; content: string } | undefined;
    if (!before) return undoOne(db, row, now, opts.ruledOut);
    return { ...before, run: (JSON.parse(row.previous_json) as Kept).run ?? null, undone: !opts.dryRun, ...(opts.dryRun ? { why: 'taken back already: what the check did before that goes back with its run' } : {}) };
  };
  // Told once all are back: the undo of a later row may be what lets a replacement go.
  const told = (all: UndoneCheck[]): UndoneCheck[] => all.map((one, i) => ({ ...one, ...(one.undone ? replacementStays(db, rows[i]!, one.memory_id) : {}) }));
  if (opts.dryRun) return rehearse(db, () => told(rows.map(act)));
  if (!opts.turnedDown) return told(rows.map((row) => db.transaction(() => act(row))()));
  return db.transaction(() => {
    const all = told(rows.map(act));
    // Once all are back: of two changes to one memory, the word on the first would hold up the second.
    const wordings = all.filter(({ undone }, i) => undone && !['asked', 'answered'].includes((JSON.parse(rows[i]!.previous_json) as Kept).outcome));
    for (const id of new Set(wordings.map(({ memory_id }) => memory_id))) {
      const memory = getMemoryRow(db, id);
      if (memory && memory.expired_at === null && memory.invalid_at === null && !ownerWordOf(memory)) turnedDown(db, id, 'brought_back', now);
    }
    return all;
  })();
}

function undoOne(db: Database.Database, row: CheckedRow, now: string, ruledOut?: (memory: MemoryRow) => boolean): UndoneCheck {
  // Read again: the undo of a later change may have passed a gift on to it.
  const kept = JSON.parse(db.prepare('SELECT previous_json FROM memory_history WHERE id = ?').pluck().get(row.id) as string) as Kept;
  const memory = getMemoryRow(db, row.memory_id);
  const restored = kept.replaces === undefined ? memory : getMemoryRow(db, kept.replaces);
  const id = restored?.id ?? row.memory_id;
  const run = kept.run ?? null;
  const left = (why: string): UndoneCheck => ({ memory_id: id, run, undone: false, content: restored?.content ?? '', why });
  const changed = 'changed again since';
  if (!memory || !restored) return left('no longer kept');
  const undid = { outcome: kept.outcome, undid: row.id };
  const setQuestion = (memoryId: number, question: OpenQuestion | null): void => {
    db.prepare('UPDATE memories SET open_question_json = ? WHERE id = ?').run(question && JSON.stringify(question), memoryId);
  };

  // Only a question about it was opened or closed: the memory itself is as it was.
  if (kept.outcome === 'asked' || kept.outcome === 'answered') {
    if (kept.outcome === 'asked' && openQuestionOf(memory)?.since !== row.changed_at) return left('the question is no longer open');
    if (kept.outcome === 'answered' && (memory.expired_at !== null || memory.invalid_at !== null || ownerWordOf(memory) || openQuestionOf(memory))) return left(changed);
    setQuestion(memory.id, kept.outcome === 'asked' ? null : kept.open_question ?? null);
    recordMemoryHistory(db, memory.id, 'checked', 'the check was undone', { ...undid, outcome: 'undone' }, now);
    markChecked(db, memory.id, 'undone', now, kept.marks ?? 0);
    return { memory_id: memory.id, run, undone: true, content: memory.content };
  }

  if (!sameButTidied(db, memory, row.changed_at)) return left(changed);
  // The version it replaced is as the check left it: the owner may have ruled on that one since.
  if (kept.replaces !== undefined && (restored.updated_at !== row.changed_at || restored.expired_at === null || restored.superseded_by !== memory.id || isRuledOut(restored))) return left(changed);
  if (noteGone(db, restored)) return left('its note was deleted since');
  if (ruledOut?.(restored)) return left("the user has ruled out what it says: only their word brings it back (expire-memory reactivate, with owner_words)");

  if (kept.gave) takeBack(db, kept.gave, row, restored.id, now);
  if (kept.replaces !== undefined) {
    expireMemoryRow(db, memory.id, { reason: UNDONE, supersededBy: restored.id, now, sameFact: kept.outcome === 'reworded' });
    carryAttention(db, memory.id, restored.id);
  }
  db.prepare('UPDATE memories SET expired_at = NULL, expire_reason = NULL, invalid_at = NULL, superseded_by = ?, updated_at = ?, always_show = ? WHERE id = ?')
    .run(kept.superseded_by ?? null, kept.was ?? now, memory.always_show ?? 0, restored.id);
  if (kept.open_question && !openQuestionOf(restored)) setQuestion(restored.id, kept.open_question);
  for (const { memory_id, open_question } of kept.asked ?? []) {
    const other = getMemoryRow(db, memory_id);
    const asks = other && openQuestionOf(other);
    if (other && other.expired_at === null && (asks ? asks.since === open_question.since : ownerAnswered(other, open_question) === false)) {
      // Put to them since, it is not put to them twice.
      setQuestion(memory_id, asks?.asked_at === undefined ? open_question : { ...open_question, asked_at: asks.asked_at });
    }
  }
  if (kept.outcome === 'ended') retireReplacement(db, memory.superseded_by, restored.id, now);
  recordMemoryHistory(db, restored.id, 'reactivated', 'the check was undone', { ...undid, ...(kept.run !== undefined ? { run: kept.run } : {}) }, now);
  keepTidying(db, restored.id, { from: memory.id, since: row.id, now });
  markChecked(db, restored.id, 'undone', now, kept.marks ?? 0);
  return { memory_id: restored.id, run, undone: true, content: restored.content };
}

/** Whether the owner spoke on a memory after the question about it was asked. */
const ownerAnswered = (memory: MemoryRow, question: OpenQuestion): boolean => (ownerWordOf(memory)?.at ?? '') > question.since;

/** A note a memory was filed on or drawn from takes it along when it is deleted: neither comes back alone. */
function noteGone(db: Database.Database, memory: MemoryRow): boolean {
  const gone = (id: string | null): boolean => id === null || db.prepare('SELECT 1 FROM nodes WHERE id = ?').get(id) === undefined;
  return (memory.scope === 'node' && gone(memory.node_id)) || (memory.evidence_kind === 'note' && ownerWordOf(memory) === null && gone(memory.evidence_node_id));
}

/** What the check wrote as the replacement goes when nothing it replaced is over any more, unless someone has touched it since. */
function retireReplacement(db: Database.Database, id: number | null, by: number, now: string): void {
  const wrote = id === null ? undefined : getMemoryRow(db, id);
  if (!wrote || wrote.expired_at !== null || wrote.invalid_at !== null || !sameButTidied(db, wrote, wrote.created_at) || ownerWordOf(wrote)) return;
  // What the check passed on is taken back by now: that it still always shows was someone's choice since (Codex, #924).
  if (wrote.always_show) return;
  if (!db.prepare("SELECT 1 FROM memory_history WHERE change = 'checked' AND json_extract(previous_json, '$.wrote') = ?").get(wrote.id)) return;
  if (db.prepare('SELECT 1 FROM memories WHERE superseded_by = ? AND expired_at IS NULL').get(wrote.id)) return;
  expireMemoryRow(db, wrote.id, { reason: UNDONE, supersededBy: by, now });
}

/** The replacement an ended memory got from the check, or what became of it, when it still holds beside the one that is back. */
function replacementStays(db: Database.Database, row: CheckedRow, back: number): Pick<UndoneCheck, 'replacement_stays'> {
  const { outcome, wrote } = JSON.parse(row.previous_json) as Kept;
  const now = outcome === 'ended' && wrote !== undefined ? latestOf(db, wrote) : undefined;
  return now && now.invalid_at === null && now.id !== back ? { replacement_stays: { memory_id: now.id, content: now.content } } : {};
}

/** A memory is erased for good: what the checks and questions of others hold of its text goes too. */
export function forgetChecked(db: Database.Database, id: number, content: string): void {
  const says = new Set([content, cut(content, 500), cut(oneLine(content), 500)]);
  const names = (value: { memory_id?: number | undefined; says?: string; text?: string } | undefined): boolean => value !== undefined && (value.memory_id === id || says.has(value.says ?? value.text ?? ''));
  const open = db.prepare('SELECT id, open_question_json FROM memories WHERE open_question_json IS NOT NULL').all() as Array<{ id: number; open_question_json: string }>;
  for (const row of open) if (names(openQuestionOf(row) ?? undefined)) db.prepare('UPDATE memories SET open_question_json = NULL WHERE id = ?').run(row.id);
  const rows = db.prepare("SELECT id, reason, previous_json FROM memory_history WHERE change = 'checked'").all() as Array<{ id: number; reason: string | null; previous_json: string }>;
  for (const row of rows) {
    const kept = JSON.parse(row.previous_json) as Kept;
    const rested = names(kept.because);
    const asked = kept.asked?.filter(({ open_question }) => !names(open_question));
    if (!rested && !names(kept.open_question) && asked?.length === kept.asked?.length) continue;
    if (rested) kept.because!.text = '';
    if (names(kept.open_question)) delete kept.open_question;
    if (asked) kept.asked = asked;
    db.prepare('UPDATE memory_history SET reason = ?, previous_json = ? WHERE id = ?').run(rested ? null : row.reason, JSON.stringify(kept), row.id);
  }
}
