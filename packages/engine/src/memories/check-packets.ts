import type Database from 'better-sqlite3';
import type { VaultSettings } from '@vault/settings-registry';
import { withoutWikiLinks } from '@vault/contract';
import { flattenTranscript } from '@vault/chat-core/transcript';
import { isUnrenderedField } from '../fields/unrendered.js';
import type { Embedder } from '../search/embedder.js';
import { linesOf, linesOfNote, notesNaming, searchNoteLines, statusLine, syncNoteLines } from '../search/note-lines.js';
import { getVaultSettings } from '../settings/vault.js';
import { dayOfTime, wikiTimeZone } from '../wiki/today.js';
import { dueOf } from './attention.js';
import { cosine, noteDays, wordsOf, type LineVectors } from './for-question.js';
import { isRuledOut, ownerWordOf, type OwnerWord } from './owner-word.js';
import { floatsToBytes, getMemoryRow, memoryRecency, statedTimeOf, toMemory } from './service.js';
import { chatUpTo, sourcesOf, sourcesRead, type MemorySource, type SourceRead } from './sources.js';
import { SubjectGuard } from './subject-guard.js';
import { EntityIndex, subjectsOf } from './subjects.js';
import type { MemoryRow } from './types.js';

/**
 * What the nightly check reads (memory plan step 4), gathered by plain code. The Curator puts these
 * texts to a model and sends the verdicts back (`check-pass.ts`).
 *
 * - `knownFor`: a new note with what is remembered about its matters, for a model to name the
 *   memories it puts in doubt.
 * - `checkPacket`: one memory with the passages that can settle it: its own source, newer notes, the
 *   latest notes about the same person or project, a few older ones, and the memories nearest to it.
 *
 * Today's checks compared memories with each other. Of 47 memories known to be wrong, 41 could be
 * settled from the notes, which none of them opened (2026-12-22). The amounts below are the ones
 * tried on those 47 and on the 41 memories the owner had ruled on.
 */

/** The most passages of each part, and the most of them from one note. */
const SHOWN = {
  own: 8, newer: { most: 8, perNote: 3 }, older: { most: 3, perNote: 2 }, undated: { most: 3, perNote: 2 }, latest: { most: 12, perNote: 2 }, near: 8, rulings: 3,
} as const;
/** A memory's own sources are shown whole up to this many characters. Only then can they be said not to say it. */
const OWN_CHARS = 8000;
/** The most passages of each part whose meaning is read. */
const CANDIDATES = { own: 200, newer: 32, older: 10, undated: 10, perLatestNote: 7 } as const;
/** Lines found by their words, among which the parts are looked for. */
const FOUND_BY_WORDS = 3000;
/** The latest notes naming someone the memory is about: by text, more by title, and in all. */
const LATEST = { byText: 3, byTitle: 2, notes: 7, names: 4 } as const;
/** What the best word match adds to a passage's closeness. */
const WORDS = 0.15;
/** The most sources of a memory that are read. */
const MOST_SOURCES = 3;
/** The longest passage, and the most of a note that is read. */
const PASSAGE_CHARS = 480;
const SOURCE_CHARS = 60_000;
/** A line shorter than this says too little without the heading over it, of which it gets this much. */
const NEEDS_HEADING = 80;
const HEADING_CHARS = 120;
/** The most of another memory, and of a note's field beside a new note. */
const OTHER_CHARS = 800;
const FIELD_CHARS = 300;
/** How close a statement the owner ruled on must be to be shown beside a memory. */
const RULING_WITHIN = 0.2;
/** Characters of what is already known, shown with a new note: past it, more memories found no more changes. */
const KNOWN_CHARS = 24_000;
/** How much closer a memory counts when a passage, or the note's header, names who it is about. */
const NAMED = { inPassage: 0.12, inHeader: 0.08 } as const;
/** A name in this share of the notes, and in at least this many, tells nothing apart. */
const COMMON = { share: 0.05, notes: 200 } as const;

export interface CheckScope { settingsDir?: string | undefined; embedder: Embedder; lineVectors: LineVectors }

/** A memory, or what took its place when it was reworded or found a repeat: earlier in this run, say. */
export function latestOf(db: Database.Database, id: number): MemoryRow | undefined {
  let row = getMemoryRow(db, id);
  for (let steps = 0; row && row.expired_at !== null; steps++) {
    if (steps === 10 || row.superseded_by === null) return undefined;
    row = getMemoryRow(db, row.superseded_by);
  }
  return row;
}

/** What a verdict can rest on, and where that stands towards the memory: a passage of its own source
 *  (or its own sentence, as `entry`), of another note by its day, a statement like it the owner ruled
 *  out, or another memory (`owner` when it is their word). */
export const PASSAGE_FROM = ['own', 'newer', 'older', 'undated', 'ruled_out', 'owner', 'other'] as const;
export interface PassageRef {
  from: (typeof PASSAGE_FROM)[number];
  /** The note it is from. */
  node_id?: string | undefined;
  /** The memory, when it is one. */
  memory_id?: number | undefined;
  /** The note as it read then: edited since, what rests on it is looked at again. */
  hash?: string | undefined;
  day: string | null;
  text: string;
}

/** The memory as a packet read it. A verdict brings it back as it was given, and is applied only while it holds. */
export interface CheckRead {
  updated_at: string;
  /** Whether the packet shows its sources whole: only then can they be said not to say it. */
  source: 'read' | 'in part' | 'none';
  sources: SourceRead[];
  /** How often it had been put in line (`attention.ts`). */
  marks: number;
  /** The memories it was said to disagree with that are shown: all a verdict can settle of that (Codex, #930). */
  told?: number[] | undefined;
}

export interface CheckPacket {
  memory_id: number;
  read: CheckRead;
  text: string;
  /** The passages and the other memories by the short names the text gives them. */
  refs: Record<string, PassageRef>;
  /** The other memories shown, by id: what it may be called a repeat of. */
  near: number[];
}

export interface KnownForNote {
  node_id: string;
  content_hash: string | null;
  text: string;
  /** The memories shown, by id. */
  known: number[];
}

/** The names a summary written by a model goes by. No setting says which notes are. */
const SUMMARY = /(?<![\p{L}\p{N}])(?:summary|summaries|digest|recap|roundup|updates)(?![\p{L}\p{N}])/iu;

interface NoteInfo { id: string; title: string; day: string | null; kind: 'meeting' | "owner's daily note" | 'AI-written summary' | 'note' }

/** What is read more than once while packets are made. */
export class CheckReader {
  private readonly vault: VaultSettings;
  private readonly index: EntityIndex;
  private readonly guard: SubjectGuard;
  private readonly zone: string;
  private readonly notes = new Map<string, NoteInfo | null>();
  private readonly naming = new Map<string, { inText: string[]; inTitle: string[] }>();
  private readonly noteCount: number;

  /** The notes edited since the last look are read first. */
  static async open(db: Database.Database, scope: CheckScope): Promise<CheckReader> {
    while (!syncNoteLines(db, { vault: getVaultSettings(db), settingsDir: scope.settingsDir }).done) await new Promise((resolve) => setImmediate(resolve));
    return new CheckReader(db, scope);
  }

  private constructor(private readonly db: Database.Database, private readonly scope: CheckScope) {
    this.vault = getVaultSettings(db);
    this.index = EntityIndex.build(db, this.vault);
    this.guard = SubjectGuard.build(db, this.vault);
    this.zone = wikiTimeZone(db);
    this.noteCount = db.prepare('SELECT count(DISTINCT node_id) FROM note_lines').pluck().get() as number;
  }

  private note(id: string): NoteInfo | null {
    const read = this.notes.get(id);
    if (read !== undefined) return read;
    const row = this.db.prepare('SELECT title, file_path FROM nodes WHERE id = ?').get(id) as { title: string | null; file_path: string } | undefined;
    let info: NoteInfo | null = null;
    if (row) {
      const types = new Set(this.db.prepare('SELECT schema_type FROM node_types WHERE node_id = ?').pluck().all(id) as string[]);
      const tags = (this.db.prepare("SELECT COALESCE(value_text, value_json) FROM node_fields WHERE node_id = ? AND field_name IN ('tags', 'tag')").pluck().all(id) as Array<string | null>).join(' ');
      const title = row.title ?? row.file_path;
      info = {
        id, title, day: noteDays(this.db, [id]).get(id) ?? null,
        kind: this.vault.meetingType !== null && types.has(this.vault.meetingType) ? 'meeting'
          : this.vault.dailyNoteType !== null && types.has(this.vault.dailyNoteType) ? "owner's daily note"
          : SUMMARY.test(`${title} ${tags}`) ? 'AI-written summary' : 'note',
      };
    }
    this.notes.set(id, info);
    return info;
  }

  private namingNotes(name: string): { inText: string[]; inTitle: string[] } {
    let found = this.naming.get(name);
    if (!found) this.naming.set(name, found = notesNaming(this.db, name));
    return found;
  }

  /** Whether a name tells one matter from another: not the owner's, nor their company's, nor one that is in every other note. */
  private telling(name: string, nodeId: string | null): boolean {
    if (nodeId !== null && (this.index.isOwner(nodeId) || this.guard.ownCompanies.has(nodeId))) return false;
    const notes = this.namingNotes(name).inText.length;
    return notes < COMMON.notes || notes < this.noteCount * COMMON.share;
  }

  /** Who and what a memory is about, by name. */
  private namesOf(memory: MemoryRow): string[] {
    const subjects = (subjectsOf(this.db, [memory.id]).get(memory.id) ?? []).map((subject) => ({ name: subject.title ?? subject.name, node_id: subject.node_id }));
    const named = subjects.length > 0 ? subjects
      // Without subjects, what is written with a capital inside a sentence.
      : [...memory.content.matchAll(/(?<=[\p{L}\p{N},;)]\s)\p{Lu}[\p{L}\p{N}'&-]+(?: \p{Lu}[\p{L}\p{N}'&-]+)*/gu)].map(([name]) => ({ name, node_id: null }));
    return [...new Set(named.filter(({ name, node_id }) => this.telling(name, node_id)).map(({ name }) => name))].slice(0, LATEST.names);
  }

  /** The day a memory was noted, as the owner's calendar has it. */
  private notedOn(memory: MemoryRow): string {
    return dayOfTime(memoryRecency(toMemory(memory)), this.zone);
  }

  /** A note's fields as one line each: what its header says of it. A longer field than `most` is left out. */
  private headerOf(nodeId: string, most = Number.POSITIVE_INFINITY): string[] {
    return fieldsOf(this.db, nodeId).flatMap(({ name, shown }) => (shown.length > most ? [] : [`${name}: ${shown}`]));
  }

  private piecesOfNote(nodeId: string): string[] {
    return piecesOfNote(this.db, nodeId);
  }

  private bodyOf(nodeId: string): string {
    return bodyOf(this.db, nodeId);
  }

  /** Everything a source says, as passages. Null for one that can't be read here: a chat that is gone,
   *  or a wiki build, whose evidence is not kept (the note it names is the wiki's home, not its source). */
  private passagesOf(memory: MemoryRow, source: MemorySource): { label: string; day: string | null; passages: string[]; whole: boolean } | null {
    if (source.kind === 'conversation' && source.ref !== null) {
      const chat = chatUpTo(this.db, source.ref);
      if (!chat) return null;
      const { turns, toolParts } = flattenTranscript(chat.messages);
      return {
        // A chat that went on after the memory was written had said it by then.
        label: `chat "${chat.conversation.title}"`, day: dayOfTime([chat.conversation.updated_at, source.added_at, memory.created_at].sort()[0]!, this.zone),
        passages: piecesOfChat(turns),
        // What a tool answered in it is not kept here, nor the rest of a very long message.
        whole: toolParts === 0 && turns.every(({ text }) => text.length <= SOURCE_CHARS),
      };
    }
    const note = source.kind !== 'note' || source.node_id === null ? null : this.note(source.node_id);
    return note && { label: `${note.kind} "${note.title}"`, day: note.day, passages: this.piecesOfNote(note.id), whole: Math.max(this.bodyOf(note.id).length, headerText(this.db, note.id).length) <= SOURCE_CHARS };
  }

  /** One memory with everything needed to check it. Null when it is no longer live. */
  async packet(memoryId: number): Promise<CheckPacket | null> {
    const { db } = this;
    const memory = getMemoryRow(db, memoryId);
    if (!memory || memory.expired_at !== null) return null;
    const { reasons, marks } = dueOf(db, memoryId);
    const allSources = sourcesOf(db, memory);
    // The main one first, then those edited since they were last read. Of the rest no version is told as read (Codex, #924).
    const versions = sourcesRead(db, memory).map((version, i) => ({ version, i, edited: version.note_hash !== null && version.hash !== null && version.hash !== version.note_hash }));
    const chosen = new Set([...versions].sort((a, b) => Number(b.i === 0) - Number(a.i === 0) || Number(b.edited) - Number(a.edited)).slice(0, MOST_SOURCES).map(({ i }) => i));
    const read = allSources.filter((_, i) => chosen.has(i)).map((source) => ({ source, says: this.passagesOf(memory, source) }));
    const seen: CheckRead = { updated_at: memory.updated_at, source: 'none', sources: versions.filter(({ i }) => chosen.has(i)).map(({ version }) => version), marks };
    const about = await this.vectorOf(memory);
    const names = this.namesOf(memory);
    const words = [...new Set([...wordsOf(memory.content), ...names.flatMap(wordsOf)])].slice(0, 60);

    // What was written after the source that gave its present wording is news to it, whenever the
    // memory itself is from. A later source that only repeats it doesn't make it younger.
    const day = read.find(({ says }) => says?.day)?.says?.day ?? this.notedOn(memory);
    interface Passage { text: string; day: string | null; label: string; node_id: string; share: number }
    const partOf = (note: { day: string | null }): 'newer' | 'older' | 'undated' => (note.day === null ? 'undated' : note.day >= day ? 'newer' : 'older');
    const labelOf = (note: NoteInfo): string => `${note.kind} "${note.title}"`;

    const ownNotes = new Set(allSources.flatMap((source) => (source.kind === 'note' ? source.node_id ?? [] : [])));
    const own = read.flatMap(({ source, says }) => (says?.passages ?? []).map((text) => ({
      text, day: says!.day, label: says!.label, node_id: source.kind === 'note' ? source.node_id : null, share: overlap(words, text), quoted: source.quote !== null && holds(text, source.quote),
    })));
    const allOwn = own.reduce((sum, { text }) => sum + text.length, 0) <= OWN_CHARS;
    const ownCandidates = allOwn ? [] : [...own].sort((a, b) => b.share - a.share).slice(0, CANDIDATES.own);

    // Other notes' passages by their words, best first, sorted into the parts by their day. A line
    // that stands in several notes counts where it was written last.
    const found = searchNoteLines(db, { words, limit: FOUND_BY_WORDS });
    const best = found[0]?.rank ?? -1;
    const share = new Map(found.map((line) => [line.id, line.rank / best]));
    const passage = (line: { id: number; node_id: string; line: string }): Passage | null => {
      const note = this.note(line.node_id);
      return note ? { text: oneLine(line.line), day: note.day, label: labelOf(note), node_id: note.id, share: share.get(line.id) ?? 0 } : null;
    };
    const parts = { newer: new Map<string, Passage>(), older: new Map<string, Passage>(), undated: new Map<string, Passage>() };
    for (const line of found) {
      if (parts.newer.size >= CANDIDATES.newer && parts.older.size >= CANDIDATES.older) break;
      if (ownNotes.has(line.node_id)) continue;
      const one = passage(line);
      if (!one) continue;
      const name = partOf(one);
      const part = parts[name];
      const met = part.get(one.text);
      if (met ? (met.day ?? '') < (one.day ?? '') : part.size < CANDIDATES[name]) part.set(one.text, met ? { ...one, share: met.share } : one);
    }

    // The latest notes about the same person or project, whatever words they use.
    const latestNotes = new Set<string>();
    for (const name of names) {
      const { inText, inTitle } = this.namingNotes(name);
      const latest = (ids: readonly string[], most: number): void => {
        ids.flatMap((id) => this.note(id) ?? []).filter((note) => !ownNotes.has(note.id) && partOf(note) === 'newer')
          .sort((a, b) => (a.day! < b.day! ? 1 : -1)).slice(0, most).forEach((note) => latestNotes.add(note.id));
      };
      latest([...new Set([...inText, ...inTitle])], LATEST.byText);
      latest(inTitle, LATEST.byTitle);
    }
    const latest = [...latestNotes].slice(0, LATEST.notes).map((id) => linesOfNote(db, id).flatMap((line) => passage(line) ?? [])
      .sort((a, b) => b.share - a.share).slice(0, CANDIDATES.perLatestNote));

    // What put the memory in doubt is always shown, from the note itself: it may be a short line or a field.
    const raised = reasons.flatMap(({ why, note_id }) => {
      const note = note_id === undefined ? null : this.note(note_id);
      if (!note) return [];
      const said = wordsOf(why);
      const pieces = this.piecesOfNote(note.id).map((text) => ({ text, day: note.day, label: labelOf(note), node_id: note.id, share: overlap(said, text) })).sort((a, b) => b.share - a.share);
      return [pieces[0] !== undefined && pieces[0].share > 0 ? pieces.slice(0, 1) : pieces.slice(0, CANDIDATES.newer)];
    });

    const candidates = [...parts.newer.values(), ...parts.older.values(), ...parts.undated.values(), ...latest.flat(), ...raised.flat()];
    const vectors = await this.scope.lineVectors.of([...ownCandidates, ...candidates].map(({ text }) => text));
    const score = (one: { text: string; share: number }): number => cosine(about, vectors.get(one.text)!) + WORDS * one.share;
    const closest = <T extends { text: string; share: number }>(list: readonly T[]): T[] => list.map((one) => ({ one, at: score(one) })).sort((a, b) => b.at - a.at).map(({ one }) => one);
    const byDay = <T extends { day: string | null }>(list: readonly T[]): T[] => [...list].sort((a, b) => ((a.day ?? '') < (b.day ?? '') ? -1 : (a.day ?? '') > (b.day ?? '') ? 1 : 0));
    const raising = raised.flatMap((pieces) => closest(pieces).slice(0, 1));
    const take = (name: keyof typeof parts, { most, perNote }: { most: number; perNote: number }): Passage[] => {
      const first = raising.filter((one) => !ownNotes.has(one.node_id) && partOf(one) === name);
      const taken = new Map<string, number>();
      const rest = closest([...parts[name].values()].filter((one) => name === 'newer' || !parts.newer.has(one.text)))
        .filter((one) => { const n = (taken.get(one.node_id) ?? 0) + 1; taken.set(one.node_id, n); return n <= perNote && !first.some(({ text }) => text === one.text); });
      return byDay([...first, ...rest].slice(0, Math.max(most, first.length)));
    };
    const shownOwn = allOwn ? own : [...new Map([
      ...own.filter((one) => one.quoted), ...raising.filter((one) => ownNotes.has(one.node_id)), ...closest(ownCandidates),
    ].map((one) => [one.text, one])).values()].slice(0, SHOWN.own);
    const shown = { newer: take('newer', SHOWN.newer), older: take('older', SHOWN.older), undated: take('undated', SHOWN.undated) };
    const inNewer = new Set(shown.newer.map(({ text }) => text));
    const shownLatest = byDay(latest.flatMap((lines) => closest(lines).slice(0, SHOWN.latest.perNote)).slice(0, SHOWN.latest.most).filter(({ text }) => !inNewer.has(text)));

    const refs: Record<string, PassageRef> = { entry: { from: 'own', day, text: oneLine(memory.content) } };
    let n = 0;
    const show = (from: PassageRef['from']) => (one: { text: string; day: string | null; label: string; node_id: string | null }): string => {
      const ref = `p${++n}`;
      refs[ref] = { from, day: one.day, text: one.text, ...(one.node_id !== null ? { node_id: one.node_id, hash: this.db.prepare('SELECT content_hash FROM nodes WHERE id = ?').pluck().get(one.node_id) as string } : {}) };
      return `   - ${ref} [${one.day ?? 'undated'}, ${short(one.label)}] ${one.text}`;
    };
    const { near: nearest, rulings } = this.nearest(memory, about);
    // One it was said to disagree with is shown however far off it is: it may rest on a chat, which no note shows (Codex, #930).
    const told = reasons.flatMap(({ other_id }) => { const other = other_id === undefined ? undefined : latestOf(db, other_id); return other ? [{ id: other_id!, other }] : []; });
    if (told.length > 0) seen.told = told.map(({ id }) => id);
    const named = new Map(told.map(({ other }) => [other.id, other]));
    for (const { id } of [memory, ...nearest]) named.delete(id);
    const near = [...named.values(), ...nearest];
    const word = ownerWordOf(memory);
    const stated = statedTimeOf(memory.metadata_json);
    const text = [
      `### ENTRY ${memory.id}`,
      `${day} | ${memory.category ?? 'fact'} | ${oneLine(memory.content)}${stated !== null ? ` (its source dates it: ${oneLine(stated)})` : ''}`,
      ...(word ? [`the owner's own word on it: ${wordShown(word)}`] : []),
      `taken from: ${read.map(({ says }) => oneLine(says?.label ?? 'unknown')).join('; ')}`,
      `its own source, ${allOwn && own.length > 0 ? 'whole' : 'nearest passages'}:`, ...(shownOwn.length > 0 ? shownOwn.map(show('own')) : ['   (not found)']),
      'newer notes, nearest passages:', ...(shown.newer.length > 0 ? shown.newer.map(show('newer')) : ['   (none found)']),
      ...(shownLatest.length > 0 ? ['the latest notes about the same person, customer or project:', ...shownLatest.map(show('newer'))] : []),
      ...(shown.older.length > 0 ? ['older notes, nearest passages:', ...shown.older.map(show('older'))] : []),
      ...(shown.undated.length > 0 ? ['notes without a day, which may be older or newer, nearest passages:', ...shown.undated.map(show('undated'))] : []),
      ...(rulings.length > 0 ? ['what the owner has said about statements like it:', ...rulings.map((row) => {
        const ref = `p${++n}`;
        const said = ownerWordOf(row)!;
        const content = short(oneLine(row.content), OTHER_CHARS);
        refs[ref] = { from: 'ruled_out', day: dayOfTime(said.at, this.zone), text: content, memory_id: row.id };
        return `   - ${ref} not so: "${content}" (${wordShown(said)})`;
      })] : []),
      'other entries nearest to it:', ...near.map((row) => {
        const theirs = ownerWordOf(row);
        const since = this.notedOn(row);
        const content = short(oneLine(row.content), OTHER_CHARS);
        // One from before this memory's source is no news to it, and the owner's own only counts from when they said it.
        const past = [since, ...(theirs ? [dayOfTime(theirs.at, this.zone)] : [])].every((one) => one < day);
        refs[`#${row.id}`] = { from: past ? 'older' : theirs ? 'owner' : 'other', day: since, text: content, memory_id: row.id };
        return `   #${row.id} ${since}${row.invalid_at !== null ? ` (ended ${row.invalid_at.slice(0, 10)})` : ''}${theirs ? " (the owner's own word)" : ''}: ${content}`;
      }),
    ].join('\n');
    const readable = read.filter(({ says }) => says !== null && says.passages.length > 0);
    seen.source = readable.length === 0 ? 'none' : allOwn && readable.length === allSources.length && read.every(({ says }) => says!.whole) ? 'read' : 'in part';
    return { memory_id: memory.id, read: seen, text, refs, near: near.map((row) => row.id) };
  }

  private async vectorOf(memory: MemoryRow): Promise<Float32Array> {
    const stored = memory.vec_id === null ? undefined : this.db.prepare('SELECT vector FROM memory_embedding_vec WHERE id = ?').pluck().get(memory.vec_id) as Buffer | undefined;
    return stored ? floatsOf(stored) : this.scope.embedder.embedQuery(memory.content);
  }

  /** The live memories nearest to it, and what the owner ruled out that reads like it: not about
   *  another person or company, whom that ruling says nothing of. */
  private nearest(memory: MemoryRow, about: Float32Array): { near: MemoryRow[]; rulings: MemoryRow[] } {
    const rows = this.db.prepare(
      `SELECT m.id, vec_distance_cosine(v.vector, ?) AS far FROM memories m JOIN memory_embedding_vec v ON v.id = m.vec_id
        WHERE m.id <> ? AND (m.expired_at IS NULL OR m.owner_word_json IS NOT NULL) ORDER BY far`,
    ).all(floatsToBytes(about), memory.id) as Array<{ id: number; far: number }>;
    const near: MemoryRow[] = []; const rulings: MemoryRow[] = [];
    for (const { id, far } of rows) {
      if (near.length >= SHOWN.near && (far > RULING_WITHIN || rulings.length >= SHOWN.rulings)) break;
      const row = getMemoryRow(this.db, id)!;
      if (row.expired_at === null) { if (near.length < SHOWN.near) near.push(row); }
      else if (far <= RULING_WITHIN && rulings.length < SHOWN.rulings && isRuledOut(row)) {
        const linked = this.guard.linkedOf([memory.id, id]);
        if (!this.guard.apart(linked.get(memory.id) ?? [], linked.get(id) ?? [])) rulings.push(row);
      }
    }
    return { near, rulings };
  }

  /**
   * A new note and what is remembered about its matters, closest first. Memories taken from the note
   * itself are left out, and so are those of a later day: an older note is no news to them.
   */
  async knownFor(nodeId: string): Promise<KnownForNote | null> {
    const { db } = this;
    const note = this.note(nodeId);
    if (!note) return null;
    const hash = db.prepare('SELECT content_hash FROM nodes WHERE id = ?').pluck().get(nodeId) as string | null;
    const body = this.bodyOf(nodeId).slice(0, SOURCE_CHARS);
    const header = this.headerOf(nodeId, FIELD_CHARS);
    // A note of fields alone is known by its title and fields.
    const told = linesOf(body);
    const passages = told.length > 0 ? told : [note.title, ...header].map(oneLine).filter((line) => line !== '');
    const live = this.liveVectors().filter((memory) => !memory.sources.has(nodeId) && (note.day === null || memory.day <= note.day));
    const vectors = await this.scope.lineVectors.of(passages).then((of) => passages.map((text) => unit(of.get(text)!)));
    const inHeader = header.join('\n');
    const named = new Map<string, boolean[]>();
    const passagesWith = (name: { name: string; node_id: string | null }): boolean[] => {
      let found = named.get(name.name);
      if (!found) {
        const whole = wholeWord(name.name);
        found = [...passages.map((text) => whole.test(text)), whole.test(inHeader)];
        // Asked only of the names the note holds: it reads the index once each.
        if (found.includes(true) && !this.telling(name.name, name.node_id)) found = found.map(() => false);
        named.set(name.name, found);
      }
      return found;
    };
    const scored: Array<{ memory: (typeof live)[number]; score: number }> = [];
    for (const [i, memory] of live.entries()) {
      // Thousands of memories against every line of the note: others get their turn meanwhile.
      if (i % 200 === 199) await new Promise((resolve) => setImmediate(resolve));
      const bonus = passages.map(() => 0);
      let least = 0;
      for (const name of memory.names) {
        const found = passagesWith(name);
        passages.forEach((_text, line) => { if (found[line]) bonus[line] = NAMED.inPassage; });
        if (found[passages.length]) least = NAMED.inHeader;
      }
      let score = -1;
      vectors.forEach((vector, line) => { score = Math.max(score, dot(memory.vector, vector) + Math.max(bonus[line]!, least)); });
      scored.push({ memory, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const lines: string[] = []; const known: number[] = [];
    let left = KNOWN_CHARS;
    for (const { memory } of scored) {
      const line = `#${memory.id} | ${memory.day} | ${memory.category ?? 'fact'} | ${oneLine(memory.content)}`;
      if ((left -= line.length + 1) < 0) break;
      lines.push(line); known.push(memory.id);
    }
    return {
      node_id: nodeId, content_hash: hash, known,
      text: [
        `NOTE: ${oneLine(note.title)}`, `NOTE DATE: ${note.day ?? 'unknown'}`,
        `WRITTEN BY: ${note.kind === 'AI-written summary' ? 'an AI summary of other sources' : 'the owner, or a meeting recording and its summary'}`,
        'HEADER:', ...header, '', body, '', '',
        `=== WHAT IS ALREADY KNOWN (${known.length} entries; id | day noted | kind | sentence) ===`, ...lines,
      ].join('\n'),
    };
  }

  private live: Array<{ id: number; content: string; category: string | null; day: string; vector: Float32Array; names: Array<{ name: string; node_id: string | null }>; sources: Set<string> }> | undefined;

  private liveVectors(): NonNullable<CheckReader['live']> {
    if (this.live) return this.live;
    const rows = this.db.prepare(
      `SELECT m.*, v.vector FROM memories m JOIN memory_embedding_vec v ON v.id = m.vec_id WHERE m.expired_at IS NULL AND m.invalid_at IS NULL`,
    ).all() as Array<MemoryRow & { vector: Buffer }>;
    const subjects = subjectsOf(this.db, rows.map((row) => row.id));
    const added = new Map<number, string[]>();
    for (const { memory_id, node_id } of this.db.prepare('SELECT memory_id, node_id FROM memory_sources WHERE node_id IS NOT NULL').all() as Array<{ memory_id: number; node_id: string }>) {
      added.set(memory_id, [...(added.get(memory_id) ?? []), node_id]);
    }
    return this.live = rows.map((row) => ({
      id: row.id, content: row.content, category: row.category, day: this.notedOn(row), vector: unit(floatsOf(row.vector)),
      names: (subjects.get(row.id) ?? []).map((subject) => ({ name: subject.title ?? subject.name, node_id: subject.node_id })),
      sources: new Set([...(row.evidence_node_id !== null ? [row.evidence_node_id] : []), ...(added.get(row.id) ?? [])]),
    }));
  }
}

const floatsOf = (bytes: Buffer): Float32Array => new Float32Array(new Uint8Array(bytes).buffer);
const dot = (a: Float32Array, b: Float32Array): number => { let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!; return sum; };
const unit = (v: Float32Array): Float32Array => { const length = Math.sqrt(dot(v, v)); return length === 0 ? v : v.map((x) => x / length); };
/** Every value that stands on a line of its own is one: a line break in a memory would read as another entry. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const short = (text: string, most = 100): string => (oneLine(text).length > most ? `${oneLine(text).slice(0, most - 1)}…` : oneLine(text));
const wordShown = (word: OwnerWord): string => `${word.act.replace('_', ' ')} on ${word.at.slice(0, 10)}${word.words !== undefined ? `, in their words: "${short(word.words, 300)}"` : ''}`;

/** What a note's header holds, links as the words they show. */
function fieldsOf(db: Database.Database, nodeId: string): Array<{ name: string; shown: string }> {
  const rows = db.prepare(
    'SELECT field_name AS name, value_text, value_number, value_date, value_json FROM node_fields WHERE node_id = ? ORDER BY field_name',
  ).all(nodeId) as Array<{ name: string; value_text: string | null; value_number: number | null; value_date: string | null; value_json: string | null }>;
  return rows.flatMap((row) => {
    if (isUnrenderedField(row.name)) return [];
    let value: unknown = row.value_text ?? row.value_date ?? row.value_number;
    if (value === null && row.value_json !== null) { try { value = JSON.parse(row.value_json) as unknown; } catch { value = null; } }
    const shown = oneLine(withoutWikiLinks(spoken(value)));
    return shown === '' ? [] : [{ name: row.name, shown }];
  });
}

const bodyOf = (db: Database.Database, nodeId: string): string => db.prepare('SELECT body FROM nodes WHERE id = ?').pluck().get(nodeId) as string | null ?? '';

const headerText = (db: Database.Database, nodeId: string): string => fieldsOf(db, nodeId).map(({ name, shown }) => `${name}: ${shown}`).join('; ');

/** All a note says, header first. */
function piecesOfNote(db: Database.Database, nodeId: string): string[] {
  const header = headerText(db, nodeId);
  return [...(header !== '' ? piecesOf(`Its header: ${header}`) : []), ...piecesOf(bodyOf(db, nodeId))];
}

const piecesOfChat = (turns: ReturnType<typeof flattenTranscript>['turns']): string[] =>
  turns.flatMap(({ role, text }) => piecesOf(text).map((piece) => `${role === 'user' ? 'The owner' : 'The assistant'}: ${piece}`));

/** Whether a chat a memory is from still has a passage a packet took from it, up to the message it had reached. */
export function chatStillSays(db: Database.Database, memory: MemoryRow, passage: string): boolean {
  return sourcesOf(db, memory).some(({ kind, ref }) => {
    const chat = kind === 'conversation' && ref !== null ? chatUpTo(db, ref) : null;
    return chat !== null && piecesOfChat(flattenTranscript(chat.messages).turns).some((said) => oneLine(said) === oneLine(passage));
  });
}

/** Whether a note still has a passage a packet took from it: it may have been edited, or deleted, since. */
export function noteStillSays(db: Database.Database, nodeId: string, passage: string): boolean {
  const title = db.prepare("SELECT COALESCE(title, '') FROM nodes WHERE id = ?").pluck().get(nodeId) as string | undefined;
  if (title === undefined) return false;
  // As the lines are stored (`syncNoteLines`), links and lists included.
  const rawFields = db.prepare('SELECT COALESCE(value_text, value_json) FROM node_fields WHERE node_id = ? AND COALESCE(value_text, value_json) IS NOT NULL').pluck().all(nodeId) as string[];
  const says = oneLine(passage);
  // A question keeps the first of a long one (a long status, say).
  const first = says.length > 400 && says.endsWith('…') ? says.slice(0, -1).trimEnd() : null;
  return [...piecesOfNote(db, nodeId), ...linesOf(bodyOf(db, nodeId)), ...rawFields.map((value) => statusLine(title, value))]
    .some((said) => oneLine(said) === says || (first !== null && oneLine(said).startsWith(first)));
}

/** A field's value as text. */
function spoken(value: unknown): string {
  if (Array.isArray(value)) return value.map(spoken).filter((text) => text !== '').join(', ');
  if (value !== null && typeof value === 'object') return Object.entries(value).map(([name, item]) => `${name}: ${spoken(item)}`).join(', ');
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}
const wholeWord = (name: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');

/** The share of `words` a text holds. */
function overlap(words: readonly string[], text: string): number {
  const own = new Set(wordsOf(text));
  return words.length === 0 ? 0 : words.filter((word) => own.has(word)).length / words.length;
}

/** Whether a passage holds the start of a quote, letter case and punctuation aside: a long quote may span two. */
function holds(text: string, quote: string): boolean {
  const plain = (value: string): string => ` ${(withoutWikiLinks(value).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `;
  const start = plain(quote.split(/…|\.\.\./)[0]!).trim().split(' ').slice(0, 8).join(' ');
  return start !== '' && plain(text).includes(` ${start} `);
}

/** A text as passages, every line of it. A short one gets the heading over it; a heading no line carries is one itself. */
function piecesOf(text: string): string[] {
  const out: string[] = [];
  const add = (whole: string): void => { for (let at = 0; at < whole.length; at += PASSAGE_CHARS) out.push(whole.slice(at, at + PASSAGE_CHARS)); };
  let heading = '';
  let carried = true;
  const close = (): void => { if (!carried && /[\p{L}\p{N}]/u.test(heading)) add(heading); carried = true; };
  for (const raw of text.slice(0, SOURCE_CHARS).split(/\r?\n/)) {
    const line = oneLine(withoutWikiLinks(raw).replace(/data:[\w.+/-]+;base64,[\w+/=]+/g, '').replace(/<!--.*?-->/g, ''));
    const title = /^#{1,6}\s+(.+)$/.exec(line);
    if (title) { close(); heading = title[1]!; carried = false; continue; }
    const said = line.replace(/^(?:[\s>]|[*+-]\s)*(?:\[.\]\s+)?/, '').trim();
    if (!/[\p{L}\p{N}]/u.test(said)) continue;
    if (said.length < NEEDS_HEADING && heading !== '') {
      if (heading.length > HEADING_CHARS) close();
      carried = true;
      add(`${heading.slice(0, HEADING_CHARS)}: ${said}`);
    } else { close(); add(said); }
  }
  close();
  return out;
}
