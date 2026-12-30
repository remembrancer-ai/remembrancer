import { localDate } from './date-line.js';
import type { Engine } from './engine.js';
import { ENDED_FACTS_NOTE, endedAt } from './ended-facts.js';
import type { Memory } from './types.js';

/**
 * Which durable memories a wiki build sees (#297). Before, every build got the same newest 50
 * vault memories, so a project's own facts rarely reached it and unrelated, private facts
 * reached every wiki. Now a build gets the owner's standing memories plus the memories about
 * its subject: scoped to its root or home, drawn from its evidence notes, naming it, or drawn
 * from the related notes it also shows.
 * A project build takes its evidence memories most specific first (#551). A summary note filed
 * under a dozen projects lends its memories to every one of them, and newest first let those fill
 * the limit ahead of memories from the project's own meetings.
 * An ended fact brings the memory that replaced it (#908), so the page can say what holds now.
 * A memory change never triggers a rebuild; the next build simply sees it.
 * Rules on what may be said (category `rule`, #626) come first among the subject's memories, and
 * the build's notes are asked for theirs on their own, so newer memories can't push a rule out
 * before the planner marks it as a page's rule (#474 idea 4).
 */

/** The category of a memory that is a rule on what may or may not be said, shared or claimed. */
export const RULE_CATEGORY = 'rule';

/** The owner's own memories are standing instructions: all of them, newest first, up to this. */
export const OWNER_MEMORY_LIMIT = 50;
/** Memories about the wiki's subject, most direct first. */
export const SUBJECT_MEMORY_LIMIT = 40;
/** A name matching more memories than this does not single out the subject (an employer, a
 *  common word), so it selects nothing. Memories drawn from the subject's notes still count. */
export const NAME_MATCH_CEILING = 25;
/** A longer memory is cut to this many characters and marked. The owner's own memories are never
 *  cut: like corrections, an oversized one fails the build's capture rather than losing text. */
export const MEMORY_CHAR_CAP = 1_000;

const NODE_MEMORY_LIMIT = 20;
/** The Engine's limit on evidence_node_ids in one list-memories call. */
const EVIDENCE_ID_LIMIT = 200;
/** At most this many notes' subject sets are read for one build: one list-memories call each. */
export const SUBJECT_NOTE_LIMIT = 12;

export interface WikiMemorySubject {
  /** The project or topic node. */
  readonly rootId: string | null;
  readonly homeId: string | null;
  /** The project node, for a project wiki. Its evidence memories are then taken from the
   *  project's memory set, most specific first, before the rest of the evidence memories. */
  readonly projectId?: string | null;
  /** What the subject is called: its title, aliases, companies. Searched for after the subject
   *  sets, as a fallback for memories that name it but have no subjects (#719, owner's choice). */
  readonly names: readonly string[];
  /** Notes whose subject sets (list-memories subject_of) are about the subject itself, read
   *  before the evidence memories: a project's own note (#719). */
  readonly subjectNoteIds?: readonly string[];
  /** Notes around the subject whose subject sets are read after the evidence memories: a
   *  project's companies and the people on its note (owner: the people field, not attendees). */
  readonly relatedSubjectIds?: readonly string[];
  /** The notes the build reads as evidence; memories drawn from them are about the subject. */
  readonly evidenceNodeIds: readonly string[];
  /** Related notes the build also shows (semantic gap-fill leads): their memories rank last. */
  readonly relatedNodeIds?: readonly string[];
}

export interface WikiMemories {
  /** The owner's memories first, then the subject's. */
  readonly memories: readonly Memory[];
  /** Matching memories the limits left out (an upper bound when the queries overlap). */
  readonly omitted: number;
  /** Names that matched too many memories to select by. */
  readonly commonNames: readonly string[];
}

/** An FTS5 phrase query for a name, or null when it has nothing to match. */
export function ftsPhrase(name: string): string | null {
  const text = name.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(text) ? `"${text}"` : null;
}

type MemoryLister = Pick<Engine, 'listMemoriesWithTotal'>;
type Listed = { memories: Memory[]; total: number | null };

const NONE: Listed = { memories: [], total: 0 };

function leftOut(listed: Listed): number {
  return listed.total === null ? 0 : Math.max(0, listed.total - listed.memories.length);
}

export async function selectWikiMemories(
  engine: MemoryLister, subject: WikiMemorySubject, opts: { includeProvenance: boolean },
): Promise<WikiMemories> {
  const list = (filters: Parameters<MemoryLister['listMemoriesWithTotal']>[0]) =>
    engine.listMemoriesWithTotal({ ...(opts.includeProvenance ? { includeProvenance: true } : {}), ...filters });
  const phrases = [...new Map(subject.names.flatMap(name => {
    const phrase = ftsPhrase(name);
    return phrase === null ? [] : [[phrase.toLowerCase(), { name: name.trim(), phrase }] as const];
  })).values()];
  const evidenceIds = [...new Set(subject.evidenceNodeIds)].slice(0, EVIDENCE_ID_LIMIT);
  const relatedIds = [...new Set(subject.relatedNodeIds ?? [])].filter(id => !evidenceIds.includes(id)).slice(0, EVIDENCE_ID_LIMIT);
  // The memories about the subject, by their subjects (#719): they find a memory that never names
  // it in full, and a common name no longer drops it. Bounded in calls, most direct first.
  const subjectIds = [...new Set(subject.subjectNoteIds ?? [])];
  const aroundIds = [...new Set(subject.relatedSubjectIds ?? [])].filter(id => !subjectIds.includes(id));
  const bySubject = [...subjectIds, ...aroundIds].slice(0, SUBJECT_NOTE_LIMIT);
  const [about, around] = [bySubject.filter(id => subjectIds.includes(id)), bySubject.filter(id => !subjectIds.includes(id))];
  // One awaited batch, so a failed read rejects it at once (Codex, #727: two batches left one
  // unhandled, which ends the process).
  const [owner, root, home, rules, specific, evidence, related, ...rest] = await Promise.all([
    list({ source: 'owner', scope: 'vault', limit: OWNER_MEMORY_LIMIT }),
    subject.rootId ? list({ scope: 'node', node_id: subject.rootId, limit: NODE_MEMORY_LIMIT }) : NONE,
    subject.homeId && subject.homeId !== subject.rootId
      ? list({ scope: 'node', node_id: subject.homeId, limit: NODE_MEMORY_LIMIT }) : NONE,
    evidenceIds.length > 0
      ? list({ scope: 'vault', evidence_node_ids: evidenceIds, category: RULE_CATEGORY, limit: SUBJECT_MEMORY_LIMIT }) : NONE,
    // The evidence memories from notes filed under the project, most specific first (#551). The
    // plain evidence query below still adds the rest (a contact's note, say) after them.
    subject.projectId && evidenceIds.length > 0
      ? list({ scope: 'vault', evidence_node_ids: evidenceIds, project_of: subject.projectId, limit: SUBJECT_MEMORY_LIMIT }) : NONE,
    evidenceIds.length > 0 ? list({ scope: 'vault', evidence_node_ids: evidenceIds, limit: SUBJECT_MEMORY_LIMIT }) : NONE,
    relatedIds.length > 0 ? list({ scope: 'vault', evidence_node_ids: relatedIds, limit: SUBJECT_MEMORY_LIMIT }) : NONE,
    ...phrases.map(({ phrase }) => list({ scope: 'vault', query: phrase, limit: SUBJECT_MEMORY_LIMIT })),
    ...bySubject.map(id => list({ subject_of: id, limit: SUBJECT_MEMORY_LIMIT })),
  ]);
  const named = rest.slice(0, phrases.length);
  const sets = rest.slice(phrases.length);
  const aboutSets = sets.slice(0, about.length);
  const aroundSets = sets.slice(about.length, about.length + around.length);
  const commonNames: string[] = [];
  const naming: Listed[] = [];
  named.forEach((listed, index) => {
    if ((listed.total ?? listed.memories.length) > NAME_MATCH_CEILING) commonNames.push(phrases[index]!.name);
    else naming.push(listed);
  });

  const seen = new Set(owner.memories.map(m => m.id));
  const subjectMemories: Memory[] = [];
  const take = (memory: Memory): void => {
    if (seen.has(memory.id)) return;
    seen.add(memory.id);
    subjectMemories.push(memory);
  };
  const listings = [root, home, specific, ...aboutSets, evidence, ...aroundSets, ...naming];
  // The rules first, from every listing but the related notes': those are leads, not the subject.
  for (const listed of [root, home, rules, specific, ...aboutSets, evidence, ...aroundSets, ...naming]) {
    for (const memory of listed.memories) if (memory.category === RULE_CATEGORY) take(memory);
  }
  for (const listed of [...listings, related]) for (const memory of listed.memories) take(memory);
  const kept = withinLimit(await withReplacements(list, subjectMemories.slice(0, SUBJECT_MEMORY_LIMIT), owner.memories));
  const shown = new Set(kept.map(memory => memory.id));
  const omitted = leftOut(owner) + subjectMemories.filter(memory => !shown.has(memory.id)).length
    + [...listings, rules, related].reduce((sum, listed) => sum + leftOut(listed), 0);
  return { memories: [...owner.memories, ...kept], omitted, commonNames };
}

/** At most `SUBJECT_MEMORY_LIMIT` of them, in their order. What replaced an ended fact never takes the
 *  place of a rule that holds: facts go first, the last ones first, then rules that ended. */
function withinLimit(memories: readonly Memory[]): Memory[] {
  const worth = (memory: Memory): number => (memory.category !== RULE_CATEGORY ? 0 : endedAt(memory) !== null ? 1 : 2);
  const out = new Set(memories.map((memory, at) => ({ memory, at }))
    .sort((a, b) => worth(a.memory) - worth(b.memory) || b.at - a.at)
    .slice(0, Math.max(0, memories.length - SUBJECT_MEMORY_LIMIT)).map(({ memory }) => memory));
  return memories.filter(memory => !out.has(memory));
}

/** A memory that was itself replaced this many times is followed no further. */
const CHAIN_LIMIT = 10;

/**
 * The memories with what replaced each ended one (#908) right after it, where the build has that not yet;
 * the ended one's `superseded_by` names it. The replacement may have been reworded, merged or ended
 * since, so its chain is followed to the memory that holds now. Where none does, or it can't be read,
 * the ended fact stands alone, as before.
 */
async function withReplacements(list: (filters: Parameters<MemoryLister['listMemoriesWithTotal']>[0]) => Promise<Listed>,
  memories: readonly Memory[], owners: readonly Memory[]): Promise<Memory[]> {
  const ended = memories.filter(memory => endedAt(memory) !== null && memory.superseded_by);
  const known = new Map([...owners, ...memories].map(memory => [memory.id, memory]));
  /** The memory that holds now, or the id of the next one to read. */
  const follow = (from: Memory): Memory | number | null => {
    let id = from.superseded_by;
    for (let step = 0; id && step < CHAIN_LIMIT; step++) {
      const next = known.get(id);
      if (!next) return id;
      if (!next.expired_at && endedAt(next) === null) return next;
      id = next.superseded_by;
    }
    return null;
  };
  const asked = new Set<number>();
  try {
    for (;;) {
      const ids = [...new Set(ended.map(follow).filter(next => typeof next === 'number'))].filter(id => !asked.has(id));
      if (ids.length === 0) break;
      for (const id of ids) asked.add(id);
      for (const memory of (await list({ ids, include_superseded: true, limit: ids.length })).memories) known.set(memory.id, memory);
    }
  } catch (error) {
    console.warn(`[curator] what replaced ended memories is unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const has = new Set([...owners, ...memories].map(memory => memory.id));
  return memories.flatMap(memory => {
    const now = ended.includes(memory) ? follow(memory) : null;
    if (now === null || typeof now === 'number') return [memory];
    const isNew = !has.has(now.id);
    has.add(now.id);
    return [{ ...memory, superseded_by: now.id }, ...(isNew ? [now] : [])];
  });
}

export interface RenderedMemoryLine {
  /** Index into the rendered lines. */
  readonly lineIndex: number;
  readonly memory: Memory;
  readonly truncated: boolean;
  /** Bytes of the line before truncation. */
  readonly originalBytes: number;
}

function memoryLine(memory: Memory, content: string): string {
  return `- ${memory.category ? `[${memory.category}] ` : ''}${memory.source_label ? `${memory.source_label}: ` : ''}${content}`;
}

/** How much of the memory that holds now an ended one's line repeats: that memory has its own line too. */
const NOW_CHARS = 200;

/**
 * Where each of a wiki build's memories came from and when (#474 idea 4): "noted 2026-11-03, from
 * "Kickoff call"", "from a chat", "from a wiki build". A memory dated by a time its source states
 * (#773) shows that time as written and the day it was noted: "early 2018 (as the source gives it),
 * noted 2026-08-18, from …". A note's title is known when the build's evidence names it; otherwise
 * it is "from a note". An ended fact says until when it was true and, where the build has the memory
 * that holds now (`withReplacements`), what that says: "true until 2026-06-08 (now: "…")".
 */
export function withSourceLabels(memories: readonly Memory[], titles: ReadonlyMap<string, string>, day: (iso: string) => string,
  options: { readonly showEnd?: boolean } = {}): Memory[] {
  const byId = new Map(memories.map(memory => [memory.id, memory]));
  return memories.map(memory => {
    // An ended fact (#903) says so on every memory, the owner's included: "true until <day>". A
    // dossier's past facts say when they ended in their own words (`showEnd: false`).
    const end = options.showEnd === false ? null : endedAt(memory);
    const next = end && memory.superseded_by ? byId.get(memory.superseded_by) : undefined;
    const now = next && !next.expired_at && endedAt(next) === null ? ` (now: "${cutShort(next.content, NOW_CHARS).replace(/"/g, "'")}")` : '';
    const until = end ? `true until ${day(end)}${now}` : null;
    if (memory.source === 'owner') return until ? { ...memory, source_label: until } : memory;
    const stated = statedTime(memory);
    const when = stated?.notedOn ?? memory.valid_at ?? memory.created_at;
    const title = memory.evidence_node_id ? titles.get(memory.evidence_node_id) : undefined;
    const from = memory.evidence_kind === 'conversation' ? 'from a chat'
      : memory.evidence_kind === 'curation-run' ? 'from a wiki build'
        : title ? `from "${title.replace(/"/g, "'")}"` : memory.evidence_kind === 'note' ? 'from a note' : null;
    const label = [stated ? `${stated.wording} (as the source gives it)` : null, when ? `noted ${day(when)}` : null, until, from].filter(Boolean).join(', ');
    return label ? { ...memory, source_label: label } : memory;
  });
}

/** The time a memory's source states (#773): the Engine keeps it in `metadata.true_since`, with the
 *  day the memory was noted in `noted_on`, and dates the memory by the time's first day. */
export function statedTime(memory: Pick<Memory, 'metadata'>): { wording: string; notedOn: string | null } | null {
  const wording = memory.metadata?.true_since;
  if (typeof wording !== 'string' || wording.trim() === '') return null;
  const notedOn = memory.metadata?.noted_on;
  return { wording: wording.trim(), notedOn: typeof notedOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(notedOn) ? `${notedOn}T00:00:00.000Z` : null };
}

/** The day an ISO time falls on in the Curator's zone, for a memory line's label. Midnight UTC is
 *  a day with no time (the Engine's date-only convention: a note memory's note day, #706, or a
 *  verdict's "as of November"), so it is that day in any zone, not the evening before in one west
 *  of UTC. */
export function memoryDay(timeZone: string | undefined): (iso: string) => string {
  return iso => {
    if (/^\d{4}-\d{2}-\d{2}T00:00:00(?:\.000)?Z$/.test(iso)) return iso.slice(0, 10);
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? localDate(ms, timeZone) : iso.slice(0, 10);
  };
}

/** One of a build's memories that another source disagrees with, with nothing yet to settle it (#474 idea 4). */
export interface MemoryConflict { readonly memory: Memory; readonly says: string; /** The memory that says so, where the older comparison found the two to disagree. */ readonly other?: Memory }

/** Conflicts shown in one wiki prompt. */
export const CONFLICT_LIMIT = 10;

const cutShort = (value: string, most = MEMORY_CHAR_CAP): string => {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > most ? `${text.slice(0, most).trimEnd()}… (cut)` : text;
};

const side = (text: string, memory?: Memory): string => `"${cutShort(text)}"${memory?.source_label ? ` (${memory.source_label})` : ''}`;

/** The block of memories in doubt: without it a wiki would state each as a plain fact. */
export function renderConflicts(conflicts: readonly MemoryConflict[]): string[] {
  if (conflicts.length === 0) return [];
  return ['## UNSETTLED CONFLICTS (a memory, and what another source says against it; treat each as an open question, and state neither side as settled)',
    ...conflicts.map(({ memory, says, other }) => `- ${side(memory.content, memory)} vs ${side(says, other)}`)];
}

/** The build's memories that carry an open question, then the pairs the older comparison left unsettled (`unsettledPairs`).
 *  What the owner settled stands until they say otherwise, and a fact that has ended (#903) is settled: the vault says
 *  what holds now. */
export function memoryConflicts(memories: readonly Memory[], pairs?: (memoryIds: readonly number[]) => ReadonlyArray<readonly [number, number]>): MemoryConflict[] {
  const byId = new Map(memories.filter(memory => memory.source !== 'owner' && !memory.owner_word && endedAt(memory) === null).map(memory => [memory.id, memory]));
  const open = [...byId.values()].flatMap((memory): MemoryConflict[] => (memory.open_question ? [{ memory, says: memory.open_question.says }] : []));
  const left = (pairs?.([...byId.keys()]) ?? []).flatMap(([a, b]): MemoryConflict[] => {
    const [memory, other] = [byId.get(a), byId.get(b)];
    return memory && other && !memory.open_question && !other.open_question ? [{ memory, says: other.content, other }] : [];
  });
  return [...open, ...left].slice(0, CONFLICT_LIMIT);
}

function newestFirst(memories: readonly Memory[]): Memory[] {
  const time = (memory: Memory): number => {
    // When the vault last heard it (#773): a stated time's noted day, as the Engine orders them.
    const ms = Date.parse(statedTime(memory)?.notedOn ?? memory.valid_at ?? memory.created_at);
    return Number.isFinite(ms) ? ms : 0;
  };
  return [...memories].sort((a, b) => time(b) - time(a));
}

/**
 * The memory blocks of a wiki prompt (#299): the owner's memories under their own heading, the
 * rest as facts about the subject. Ids are not shown; no output field acts on them. A project
 * build's memories carry their day and source and come newest first (#474 idea 4).
 */
export function renderWikiMemories(memories: readonly Memory[], subject: 'project' | 'topic'): {
  lines: string[]; entries: RenderedMemoryLine[];
} {
  const lines: string[] = [];
  const entries: RenderedMemoryLine[] = [];
  const block = (heading: string, group: readonly Memory[]): void => {
    if (group.length === 0) return;
    lines.push(heading);
    for (const memory of group) {
      const truncated = memory.source !== 'owner' && memory.content.length > MEMORY_CHAR_CAP;
      const content = truncated ? `${memory.content.slice(0, MEMORY_CHAR_CAP).trimEnd()}… (cut)` : memory.content;
      entries.push({ lineIndex: lines.length, memory, truncated,
        originalBytes: Buffer.byteLength(memoryLine(memory, memory.content)) });
      lines.push(memoryLine(memory, content));
    }
    lines.push('');
  };
  // The note on ended facts goes only on a block that holds one, so other prompts stay as they were.
  const ended = (group: readonly Memory[]): string => group.some(m => endedAt(m) !== null) ? `; ${ENDED_FACTS_NOTE}` : '';
  // An ended standing note no longer stands (#903): it is left out, as dossiers leave it out.
  const owners = memories.filter(m => m.source === 'owner' && endedAt(m) === null);
  block('## OWNER MEMORIES (the owner\'s own standing notes: follow them)', owners);
  const others = memories.filter(m => m.source !== 'owner');
  const labelled = others.some(m => m.source_label !== undefined);
  block(labelled
    ? `## MEMORIES (durable facts about this ${subject} from earlier notes, conversations and wiki builds; newest first, each with the day it was noted, the time it states when its source gives one, and where it came from${ended(others)})`
    : `## MEMORIES (durable facts about this ${subject} from earlier notes, conversations and wiki builds${ended(others)})`,
  labelled ? newestFirst(others) : others);
  return { lines, entries };
}

/** Provenance role of a memory: the owner's are corrections; the rest is generated context. */
export function memoryRole(memory: Memory): 'human_correction' | 'generated_context' {
  return memory.source === 'owner' ? 'human_correction' : 'generated_context';
}
