import type { App } from 'obsidian';
import { fieldLinks, isTask, type NoteType, type NoteTypes, type TaskFacts, type ViewVocabulary } from '@vault/viz-ui';
import { groupByType } from '@vault/client-core/related';
import type { ObsidianTaskChips } from '../chips/task-chips.js';
import type { DefinedTypes } from '../engine/note-types.js';

/**
 * How notes relate to each other, for the related-notes panel (#814, #870): which notes link to
 * which, in their text or in a field; which tasks are filed under a note (the vault map's project
 * field); and which tasks wait on which (its blocked-by field). Worked out from what Obsidian has
 * read, so the panel works offline and follows an edit at once. Nothing is stored: a relationship
 * is the link written in a note.
 */

export interface TaskNote {
  path: string;
  facts: TaskFacts;
}

export interface Relations {
  /** Every task, by path. */
  tasks: ReadonlyMap<string, TaskNote>;
  /** The tasks whose project field links to a note, by that note's path. For a task, its subtasks. */
  tasksOf: ReadonlyMap<string, readonly string[]>;
  /** The notes a task's blocked-by field links to, by the task's path. */
  blockersOf: ReadonlyMap<string, readonly string[]>;
  /** The tasks whose blocked-by field links to a note, by that note's path. */
  blocking: ReadonlyMap<string, readonly string[]>;
  /** The notes related through a link field that holds a note's bare name, by the path of each of
   *  the two. Engine reads such a name as a link; Obsidian's own index of links doesn't. */
  named: ReadonlyMap<string, ReadonlySet<string>>;
}

const NONE: readonly string[] = [];
export const EMPTY_RELATIONS: Relations = { tasks: new Map(), tasksOf: new Map(), blockersOf: new Map(), blocking: new Map(), named: new Map() };

function add(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else if (!list.includes(value)) list.push(value);
}

/** The names in a link field that are not written as links. */
function bareNames(raw: unknown): string[] {
  const items: unknown[] = Array.isArray(raw) ? raw : [raw];
  return items.filter((item): item is string => typeof item === 'string' && !item.trimStart().startsWith('[[')).flatMap(fieldLinks);
}

/** The link fields of each type, by its name: what `buildRelations` reads bare names in. */
export function linkFieldsOf(types: DefinedTypes): ReadonlyMap<string, readonly string[]> {
  return new Map([...types.values()].map(type => [type.name,
    type.fields.filter(field => field.type === 'reference' || field.listItemType === 'reference').map(field => field.name)]));
}

/**
 * The relationships among `notes` (every note). `resolve` turns a link written in the note at `from`
 * into the path of the note it opens, or null. A link that opens nothing, and a note's link to
 * itself, relate nothing. With a field unnamed in the vault map, its relationships are empty.
 * `linkFields` are the link fields of each type (linkFieldsOf).
 */
export function buildRelations(
  notes: Iterable<TaskNote>, resolve: (link: string, from: string) => string | null, v: ViewVocabulary,
  linkFields: ReadonlyMap<string, readonly string[]> = new Map(),
): Relations {
  const tasks = new Map<string, TaskNote>();
  const tasksOf = new Map<string, string[]>();
  const blockersOf = new Map<string, string[]>();
  const blocking = new Map<string, string[]>();
  const named = new Map<string, Set<string>>();
  // Sets, not lists: thousands of notes can name the same one (a day, say).
  const name = (a: string, b: string) => { const of = named.get(a); if (of === undefined) named.set(a, new Set([b])); else of.add(b); };
  for (const note of notes) {
    for (const field of note.facts.types.flatMap(type => linkFields.get(type) ?? [])) {
      for (const written of bareNames(note.facts.fields[field])) {
        const path = resolve(written, note.path);
        if (path !== null && path !== note.path) { name(note.path, path); name(path, note.path); }
      }
    }
    if (!isTask(note.facts, v)) continue;
    tasks.set(note.path, note);
    const linked = (field: string | null): string[] => field === null ? [] : fieldLinks(note.facts.fields[field])
      .map(link => resolve(link, note.path)).filter((path): path is string => path !== null && path !== note.path);
    for (const parent of linked(v.taskProjectField)) add(tasksOf, parent, note.path);
    for (const blocker of linked(v.taskBlockedByField)) { add(blockersOf, note.path, blocker); add(blocking, blocker, note.path); }
  }
  return { tasks, tasksOf, blockersOf, blocking, named };
}

export const related = (map: ReadonlyMap<string, readonly string[]>, path: string): readonly string[] => map.get(path) ?? NONE;

/** Obsidian's index of links (`metadataCache.resolvedLinks`): for each file, the files it links to, in
 *  its text or its frontmatter, with how often. */
export type LinkIndex = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** Every note linked to or from the note at `path`, each once: by Obsidian's index, and by the fields
 *  that hold a bare name. Links of links are not followed, and a file that is no note is left out. */
export function linkedNotes(path: string, index: LinkIndex, relations: Relations): string[] {
  const linked = new Set<string>(Object.keys(index[path] ?? {}));
  for (const from in index) if (index[from]?.[path] !== undefined) linked.add(from);
  for (const other of relations.named.get(path) ?? []) linked.add(other);
  for (const map of [relations.tasksOf, relations.blockersOf, relations.blocking]) for (const other of related(map, path)) linked.add(other);
  linked.delete(path);
  return [...linked].filter(other => /\.md$/i.test(other));
}

export interface RelatedGroup {
  /** The type the notes are of; null for the notes with none the vault defines. */
  type: NoteType | null;
  paths: string[];
}

/** A note's name, from its path. */
export const titleOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** Notes as the panel lists them (groupByType), by path. */
export function groupNotes(
  paths: readonly string[], factsOf: (path: string) => TaskFacts | null, types: NoteTypes, v: ViewVocabulary, timeZone: string | null,
): RelatedGroup[] {
  return groupByType(paths, factsOf, titleOf, types, v, timeZone).map(({ type, keys }) => ({ type, paths: keys }));
}

// The order of notes and of tasks is shared with the web app's lists of links.
export { compareCompleted, compareTasks, taskGroup, type SortableTask, type TaskGroup } from '@vault/client-core/related';

/**
 * The relationships as of the chips' current version: read from Obsidian's cache when a panel
 * asks, and again only after something a chip shows has changed. A pass reads every note's cached
 * frontmatter once, and finding what links to a note goes once through Obsidian's index; nothing
 * runs while no panel is open.
 */
export class NoteRelations {
  private at = -1;
  private relations: Relations = EMPTY_RELATIONS;
  private linked: { path: string; notes: readonly string[] } | null = null;

  constructor(private readonly app: App, private readonly chips: ObsidianTaskChips, private readonly types: () => DefinedTypes) {}

  current(): Relations {
    const version = this.chips.version();
    if (version === this.at) return this.relations;
    const notes = this.app.vault.getMarkdownFiles().map(file => ({ path: file.path, facts: this.chips.factsOf(file) }));
    this.relations = buildRelations(
      notes, (link, from) => this.chips.resolve(link, from)?.path ?? null, this.chips.vocabulary(), linkFieldsOf(this.types()));
    this.linked = null;
    this.at = version;
    return this.relations;
  }

  /** Every note linked to or from a note (linkedNotes). */
  linkedTo(path: string): readonly string[] {
    const relations = this.current();
    if (this.linked?.path !== path) this.linked = { path, notes: linkedNotes(path, this.app.metadataCache.resolvedLinks, relations) };
    return this.linked.notes;
  }
}
