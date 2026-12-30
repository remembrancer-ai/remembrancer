import { normalizePath, Notice, parseYaml, stringifyYaml, TFile, type App } from 'obsidian';
import { completedDayChange, type TaskCompletionNames } from '@vault/contract';
import { sameFieldValue } from '@vault/client-core/fields';
import type { VaultSettings } from '@vault/settings-registry';
import { fieldText } from '@vault/viz-ui';
import { editableFields, type DefinedType, type EditableField, type FieldRule } from '../engine/note-types.js';
import type { TaskSchema } from '../engine/task-schema.js';
import { noteTypes } from '../engine/type-key.js';
import {
  availableName, creationFields, dayOf, fitsFileName, isEmptyValue, MAX_NAME_NUMBER, newTaskFileName, partsIn, taskFileName, taskNoteText,
  type DayTimeParts,
} from '@vault/client-core/form';

/**
 * The one module of the plugin that writes to the vault (#564, #814): every change it makes to a
 * note is made here. It writes inside Obsidian, with Obsidian's own file API, so a task can be
 * ticked, made and edited when Engine can't be reached, and Engine indexes each write like any edit
 * made in the editor. Nothing here calls Engine; what it needs to know (the vault map, the type
 * key, the schemas) is the last the plugin read.
 *
 * `test/writes.test.ts` fails when another module of the plugin calls a vault write.
 *
 * An edit never overwrites what it did not see: before writing a field it compares what the note
 * holds now with what its caller read, and writes nothing when they differ (StaleEdit).
 *
 * What it may write is the owner's rule (root AGENTS.md). A task note it makes, edits and renames.
 * A note of any other type the vault defines it makes too, from a line the user gave that type, and
 * a note that is there already it can give one more type (#1030). On such a note it sets fields, and
 * only the ones the note's types define (#869): never its text or its name, it takes no type away,
 * and it leaves a page Engine writes alone. All of it is checked here, on the note as it is at the
 * moment of the write, not where the caller decided what the note was: one that stopped being a
 * task, or of that type, while a chip was on screen or a dialog was open is left alone (NotATask,
 * NotEditable).
 */

/**
 * What the writer knows of tasks, by Engine's names: the type key, the vault map's task kind
 * (null: none), and how a task's status and completed day are named. `today` is the day a task
 * done now is completed on, in the vault's zone.
 *
 * The writer completes what it writes (#841): a status that becomes done brings the completed
 * day, one that becomes anything else takes it away. The rule is `completedDayChange` in
 * `@vault/contract`, the function Engine applies on a tool write; the plugin applies it here
 * because Engine's watcher reads files and never writes them, so it could not add the day to a
 * note the plugin wrote. Nothing else in the plugin works the day out.
 */
export interface TaskKind extends TaskCompletionNames {
  typeKey: string;
  today: string;
}

/** The writer's names for a vault map, as of `now` in the vault's zone. */
export function taskKind(typeKey: string, vault: TaskCompletionNames, timeZone: string | null, now: Date = new Date()): TaskKind {
  return {
    typeKey,
    taskType: vault.taskType,
    taskStatusField: vault.taskStatusField,
    taskDoneStatuses: vault.taskDoneStatuses,
    taskCompletedField: vault.taskCompletedField,
    today: dayOf(partsIn(now, timeZone)),
  };
}

/**
 * The fields a write sets, with the completed day a change of status brings. `before` is the
 * note's frontmatter as it is at the moment of the write (nothing, for a new note); `types` its
 * kinds. A write that sets the completed-day field itself is left as it is.
 */
function withCompletedDay(
  kind: TaskKind, types: readonly string[], before: Readonly<Record<string, unknown>>, fields: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const { taskStatusField: status, taskCompletedField: completed } = kind;
  if (status === null || completed === null || !Object.hasOwn(fields, status) || Object.hasOwn(fields, completed)) return fields;
  const change = completedDayChange(kind, {
    types, statusBefore: before[status], statusAfter: fields[status], completedBefore: before[completed], today: kind.today,
  });
  return change === null ? fields : { ...fields, [change.field]: change.value };
}

/** The note is not a task (any more). Nothing was written. */
export class NotATask extends Error {
  constructor() { super('it is not a task'); }
}

/** The note has no type (any more) whose schema has this field. Nothing was written. */
export class NotEditable extends Error {
  constructor(readonly field: string) { super(`its type has no field “${field}”`); }
}

/** Engine writes this note, or all notes of this type. Nothing was written. */
export class EngineWrites extends Error {
  constructor() { super('Remembrancer writes it itself'); }
}

/** Whether frontmatter is a task's: its types, under the type key, hold the task kind. */
function isTaskFrontmatter(frontmatter: Readonly<Record<string, unknown>>, kind: TaskKind): boolean {
  return kind.taskType !== null && noteTypes(frontmatter[kind.typeKey]).includes(kind.taskType);
}

/** Whether a note's text is a task's, by its frontmatter. Text with none, or none that can be
 *  read, is no task's. */
function isTaskText(text: string, kind: TaskKind): boolean {
  const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  if (block === undefined) return false;
  try {
    const parsed: unknown = parseYaml(block);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && isTaskFrontmatter(parsed as Record<string, unknown>, kind);
  } catch { return false; }
}

/** A field of the note changed elsewhere since the caller read it. Nothing was written. */
export class StaleEdit extends Error {
  constructor(readonly field: string, readonly now: string) { super(`${field} is now “${now}”`); }
}

export { sameFieldValue };

/**
 * Set frontmatter fields of a note; a null removes the field. `check` throws when the note, as it is
 * now, is not one to write. The note as it is now decides the rest too, not as the caller last saw
 * it: when a field holds a value that is neither what the caller saw (`seen`) nor what it wants to
 * write, nothing is written and StaleEdit is thrown. Values are compared by structure
 * (sameFieldValue). A change of a task's status brings or removes the completed day, judged by the
 * note as it is when it is written (withCompletedDay). Throws whatever Obsidian's write throws.
 */
async function setFields(
  app: App, file: TFile, fields: Readonly<Record<string, unknown>>, seen: Readonly<Record<string, unknown>>, kind: TaskKind,
  check: (frontmatter: Readonly<Record<string, unknown>>) => void,
): Promise<void> {
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    check(frontmatter);
    checkSeen(frontmatter, fields, seen);
    const written = withCompletedDay(kind, noteTypes(frontmatter[kind.typeKey]), frontmatter, fields);
    for (const [field, value] of Object.entries(written)) {
      if (value === null || value === undefined) delete frontmatter[field];
      else frontmatter[field] = value;
    }
  });
}

/** Throws StaleEdit when a field to be set holds something the caller neither saw nor wants. */
export function checkSeen(
  now: Readonly<Record<string, unknown>>, fields: Readonly<Record<string, unknown>>, seen: Readonly<Record<string, unknown>>,
): void {
  for (const [field, value] of Object.entries(fields)) {
    if (!sameFieldValue(now[field], seen[field]) && !sameFieldValue(now[field], value)) throw new StaleEdit(field, fieldText(now[field]));
  }
}

/** Throws NotEditable unless every one of `fields` is a field the schemas of `types` define, on a
 *  note that is the user's to edit (editableFields). */
export function checkEditable(types: readonly string[], fields: Readonly<Record<string, unknown>>, rule: FieldRule): void {
  const defined = new Set(editableFields(types, rule)?.map(field => field.name));
  for (const field of Object.keys(fields)) if (!defined.has(field)) throw new NotEditable(field);
}

/** Set fields of a task note (setFields). A note that is not a task, by `kind`, is not written
 *  (NotATask). */
export async function writeTaskFields(
  app: App, file: TFile, fields: Readonly<Record<string, unknown>>, seen: Readonly<Record<string, unknown>>, kind: TaskKind,
): Promise<void> {
  await setFields(app, file, fields, seen, kind, (frontmatter) => { if (!isTaskFrontmatter(frontmatter, kind)) throw new NotATask(); });
}

/**
 * Set fields of a note of any type the vault defines (#869; setFields). Only the fields the schemas
 * of the note's types define, and nothing on a note that has no such type or that Engine writes
 * (NotEditable).
 */
export async function writeNoteFields(
  app: App, file: TFile, fields: Readonly<Record<string, unknown>>, seen: Readonly<Record<string, unknown>>, kind: TaskKind, rule: FieldRule,
): Promise<void> {
  await setFields(app, file, fields, seen, kind, frontmatter => checkEditable(noteTypes(frontmatter[rule.typeKey]), fields, rule));
}

/**
 * Give a note one more type, with the fields that come with it (#1030). It keeps the types it has.
 * The fields are checked as `writeNoteFields` checks them, by the types the note has afterwards. A
 * field the new type requires and the form didn't show (a time stamp) gets its default, as Engine
 * gives it when it adds a type.
 */
async function addNoteType(
  app: App, file: TFile, type: string, fields: Readonly<Record<string, unknown>>, seen: Readonly<Record<string, unknown>>,
  kind: TaskKind, rule: FieldRule, parts: DayTimeParts,
): Promise<void> {
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    const had = noteTypes(frontmatter[rule.typeKey]).filter(name => name !== '');
    const types = had.includes(type) ? had : [...had, type];
    const defined = editableFields(types, rule);
    if (defined === null) throw new EngineWrites();
    checkEditable(types, fields, rule);
    checkSeen(frontmatter, fields, seen);
    const missing = defined.filter(field => field.required && !Object.hasOwn(fields, field.name) && isEmptyValue(frontmatter[field.name]));
    const all: Record<string, unknown> = { ...fields, ...Object.fromEntries(creationFields({ fields: missing }, {}, parts)) };
    // Engine takes no note without what its type requires. What the note lacked before is not this change's doing.
    const own = new Set((rule.types.get(type)?.fields ?? []).map(field => field.name));
    const empty = defined.filter(field => field.required && own.has(field.name) && isEmptyValue(field.name in all ? all[field.name] : frontmatter[field.name]));
    if (empty.length > 0) throw new Error(`the type needs ${empty.map(field => field.label ?? field.name).join(', ')}`);
    frontmatter[rule.typeKey] = types;
    for (const [field, value] of Object.entries(withCompletedDay(kind, types, frontmatter, all))) {
      if (value === null || value === undefined) delete frontmatter[field];
      else frontmatter[field] = value;
    }
  });
}

/** A note's text as its frontmatter block (with the closing line) and the body after it. */
export function splitNote(text: string): { head: string; body: string } {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const head = match?.[0] ?? '';
  return { head, body: text.slice(head.length) };
}

/** A body as it is compared and written: without the blank lines around it. */
const trimmedBody = (body: string): string => body.replace(/^\s*\n/, '').trimEnd();

export interface NewTask {
  title: string;
  /** Field values that replace the schema's defaults; an empty one leaves the field out. */
  fields: Readonly<Record<string, unknown>>;
  /** The note's text, or how to write it once the note's path is known (links moved from another
   *  note are written for where the task is). */
  body?: string | ((path: string) => string);
}

export interface TaskWriterDeps {
  /**
   * Whether the vault map and the type key are this Engine's: read from it, or the copy kept from
   * an earlier read. False while they are still the defaults the plugin starts with, which would
   * write a note under the wrong type key or with another vault's status names.
   */
  ready(): boolean;
  /** The vault map's names and the configured zone, as last known. */
  vault(): { vault: VaultSettings; timeZone: string | null };
  /** The frontmatter key Engine keeps a note's types in. */
  typeKey(): string;
  /** The task kind's schema, as last known; null when unknown or the kind has none. */
  schema(): TaskSchema | null;
  /** The types the vault defines, for a note of any other type (#1030); null while they are not
   *  this Engine's. */
  rule?(): FieldRule | null;
  now?(): Date;
  /** Tell the user something. Default: an Obsidian notice. */
  notify?(message: string): void;
}

/** A change to an existing task note, from the task dialog. */
export interface TaskEdit {
  /** The fields that changed, as they are to be written; a null removes one. */
  fields?: Readonly<Record<string, unknown>>;
  /** The body as the caller read it, and as it is to be. */
  body?: { was: string; now: string };
  /** The title as the caller read it, and as it is to be: the note is renamed, and Obsidian
   *  updates the links to it. */
  title?: { was: string; now: string };
}

/** How an edit ended. When it failed, `applied` says what it had written before it did: those
 *  parts of the note are now as the edit wanted them, and a caller that tries again starts from that. */
export type UpdateResult = { ok: true; file: TFile } | { ok: false; applied: { fields: boolean; body: boolean } };

export interface CreatedTask {
  file: TFile;
  /** The note took a numbered name, because its title was taken. */
  renamed: boolean;
}

/** Said when a type's schema isn't known here yet. */
export const NEEDS_TYPES = 'This needs one connection to Engine first, to learn your types.';

export class TaskWriter {
  constructor(private readonly app: App, private readonly deps: TaskWriterDeps) {}

  /** Why a task can't be made now, in words for the user; null when it can. */
  unavailable(): string | null {
    // The schema is asked for either way, so a first connection reads everything at once.
    const schema = this.deps.schema();
    if (!this.deps.ready()) return 'Task tools need one connection to Engine first, to learn your task fields.';
    if (this.deps.vault().vault.taskType === null) return 'Your vault map names no task type.';
    if (schema === null) return 'Task tools need one connection to Engine first, to learn your task fields.';
    return null;
  }

  /** Make a task note. Returns it, or null after telling the user why not. */
  async create(task: NewTask): Promise<CreatedTask | null> {
    const unavailable = this.unavailable();
    const schema = this.deps.schema();
    const { taskType } = this.deps.vault().vault;
    if (unavailable !== null || schema === null || taskType === null) { this.notify(unavailable ?? 'Task tools are not ready.'); return null; }
    return this.make({ ...schema, type: taskType }, 'task', task);
  }

  /** The type and its fields as a node of it can be made or given it; null after telling the user
   *  why not: not known here, or Engine's to write. */
  private typeOf(name: string): { rule: FieldRule; label: string; fields: EditableField[]; newNotes: DefinedType['newNotes'] } | null {
    const rule = this.deps.ready() ? this.deps.rule?.() ?? null : null;
    if (rule === null) { this.notify(NEEDS_TYPES); return null; }
    const type = rule.types.get(name);
    if (type === undefined) { this.notify(`There is no type “${name}” in your vault any more.`); return null; }
    const fields = editableFields([name], rule);
    if (fields === null) { this.notify(`Remembrancer writes the nodes of the type “${type.label}” itself, so you can't make one here.`); return null; }
    return { rule, label: type.label, fields, newNotes: type.newNotes };
  }

  /**
   * Make a note of any type the vault defines (#1030), a task among them, as `create` makes a task's:
   * in the type's folder, named by its rule, with its defaults. Only the fields the type defines.
   */
  async createNode(type: string, node: NewTask): Promise<CreatedTask | null> {
    const known = this.typeOf(type);
    if (known === null) return null;
    // A copy kept from before the plugin read where a type's notes go: guessing would file it wrong.
    if (known.newNotes === undefined) { this.notify(NEEDS_TYPES); return null; }
    try { checkEditable([type], node.fields, known.rule); } catch (err) {
      this.notify(`Couldn't make “${node.title}”: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
    return this.make({ type, ...known.newNotes, fields: known.fields }, type === this.deps.vault().vault.taskType ? 'task' : known.label, node);
  }

  /** Give a note one more type with the fields that come with it (#1030). False after telling the
   *  user why nothing was written. `seen` is the frontmatter the caller read. */
  async giveType(file: TFile, type: string, fields: Readonly<Record<string, unknown>>, seen: Readonly<Record<string, unknown>>): Promise<boolean> {
    const known = this.typeOf(type);
    if (known === null) return false;
    const { vault, timeZone } = this.deps.vault();
    const now = this.deps.now?.() ?? new Date();
    try {
      await addNoteType(this.app, file, type, fields, seen, taskKind(this.deps.typeKey(), vault, timeZone, now), known.rule, partsIn(now, timeZone));
      return true;
    } catch (err) {
      this.notify(err instanceof StaleEdit ? `“${file.basename}” changed elsewhere: ${err.message}. Nothing was saved.`
        : err instanceof EngineWrites ? `Remembrancer writes the page “${file.basename}” itself, so its type can't be changed.`
          : `Couldn't save “${file.basename}”: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** Make a note by its type's schema. `what` is the type in a message: "task", or its name. */
  private async make(schema: TaskSchema, what: string, task: NewTask): Promise<CreatedTask | null> {
    const { vault, timeZone } = this.deps.vault();
    const isTask = what === 'task';
    if (taskFileName(task.title) === '') { this.notify(isTask ? 'A task needs a title.' : 'It needs a title.'); return null; }

    const now = this.deps.now?.() ?? new Date();
    const typeKey = this.deps.typeKey();
    // A task made done gets its completed day, as a status change would give it. Judged on what
    // the caller gave, before the kind's defaults are filled in, as Engine judges a create-node:
    // a default the kind has for the completed day is no day the caller chose.
    const given = withCompletedDay(taskKind(typeKey, vault, timeZone, now), [schema.type], {}, task.fields);
    const parts = partsIn(now, timeZone);
    // Named by the kind's template when it has one, from the fields create-node would read (#845).
    const named = newTaskFileName(schema.filenameTemplate, task.title, given, dayOf(parts));
    if ('missing' in named) {
      const them = named.missing.length === 1 ? 'it' : 'them';
      const needs = named.missing.length === 0 ? 'a value it has no field for' : named.missing.join(', ');
      this.notify(`${isTask ? 'Task notes here' : `Nodes of the type “${what}”`} are named by “${schema.filenameTemplate}”, which needs ${needs}. ${isTask ? `Give the task ${them}` : `Fill ${them} in`} first.`);
      return null;
    }
    const name = named.name;
    if (name === '') { this.notify(isTask ? 'A task needs a title.' : 'It needs a title.'); return null; }
    if (!fitsFileName(name)) { this.notify('That title is too long to name a note by. Shorten it.'); return null; }

    const folder = schema.directory === null ? '' : normalizePath(schema.directory);
    const pathOf = (candidate: string) => normalizePath(folder === '' || folder === '/' ? `${candidate}.md` : `${folder}/${candidate}.md`);
    const fields = creationFields(schema, given, parts);
    const textAt = (path: string) =>
      taskNoteText(typeKey, [schema.type], fields, typeof task.body === 'function' ? task.body(path) : task.body ?? '', stringifyYaml);
    try {
      await this.ensureFolder(folder);
      // A name Obsidian doesn't list can still be on disk (another case, a file it hasn't read):
      // such a create fails, and the next name is tried.
      const refused = new Set<string>();
      for (let attempt = 0; attempt < MAX_NAME_NUMBER; attempt++) {
        const free = availableName(name, candidate => refused.has(candidate) || this.app.vault.getAbstractFileByPath(pathOf(candidate)) !== null);
        if (free === null) break;
        try {
          const file = await this.app.vault.create(pathOf(free), textAt(pathOf(free)));
          if (free !== name) this.notify(`Made “${free}”: “${name}” already exists.`);
          return { file, renamed: free !== name };
        } catch (err) {
          if (!/already exists/i.test(err instanceof Error ? err.message : String(err))) throw err;
          refused.add(free);
        }
      }
      this.notify(`Couldn't make “${name}”: too many notes already have that name.`);
      return null;
    } catch (err) {
      this.notify(`Couldn't make “${name}”: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /**
   * Apply an edit to a task note: its changed fields, its body, its title. Returns the note, or
   * null after telling the user why nothing, or not everything, was saved. Whatever it can check
   * first, it checks before writing anything: a title that is taken, a body that changed
   * elsewhere, a field that changed elsewhere. `seen` is the frontmatter the caller read.
   */
  async update(file: TFile, edit: TaskEdit, seen: Readonly<Record<string, unknown>>): Promise<TFile | null> {
    const result = await this.apply(file, edit, seen);
    return result.ok ? result.file : null;
  }

  /** `update`, saying also whether a failed edit had written anything. */
  async apply(file: TFile, edit: TaskEdit, seen: Readonly<Record<string, unknown>>): Promise<UpdateResult> {
    const was = file.basename;
    const applied = { fields: false, body: false };
    const refused = (): UpdateResult => ({ ok: false, applied: { ...applied } });
    const { vault, timeZone } = this.deps.vault();
    const kind = taskKind(this.deps.typeKey(), vault, timeZone, this.deps.now?.() ?? new Date());
    try {
      // Task notes only, as the note is now: it may have stopped being one since the dialog opened.
      // Checked here before anything, and again at each write below, as close to it as Obsidian
      // lets a check be: inside the field write, inside the text write, and just before a rename.
      const text = await this.app.vault.read(file);
      if (!isTaskText(text, kind)) throw new NotATask();
      // The new name, checked before anything is written.
      let renameTo: string | null = null;
      if (edit.title !== undefined && edit.title.now !== edit.title.was) {
        const name = taskFileName(edit.title.now);
        if (name === '') { this.notify('A task needs a title.'); return refused(); }
        // Renamed elsewhere since the caller read it: its new name is someone's choice too.
        if (was !== edit.title.was) {
          this.notify(`“${edit.title.was}” was renamed elsewhere to “${was}”. Nothing was saved.`);
          return refused();
        }
        if (name !== was) {
          const folder = file.parent?.path ?? '';
          renameTo = normalizePath(folder === '' || folder === '/' ? `${name}.md` : `${folder}/${name}.md`);
          if (this.app.vault.getAbstractFileByPath(renameTo) !== null) {
            this.notify(`A note named “${name}” already exists. Nothing was saved.`);
            return refused();
          }
        }
      }
      // The text is written when it changed and the note does not hold the new text already. It can:
      // a save that wrote the text and then failed at the rename is tried again as it is.
      let body = edit.body !== undefined && trimmedBody(edit.body.was) !== trimmedBody(edit.body.now) ? edit.body : null;
      if (body !== null) {
        const current = trimmedBody(splitNote(text).body);
        if (current === trimmedBody(body.now)) body = null;
        else if (current !== trimmedBody(body.was)) {
          this.notify(`“${was}” changed elsewhere: its text is not what this dialog read. Nothing was saved.`);
          return refused();
        }
      }
      if (edit.fields !== undefined && Object.keys(edit.fields).length > 0) {
        await writeTaskFields(this.app, file, edit.fields, seen, kind);
        applied.fields = true;
      }
      if (body !== null) {
        const wanted = body;
        let replaced = false;
        let task = true;
        await this.app.vault.process(file, (text) => {
          if (!isTaskText(text, kind)) { task = false; return text; }
          const { head, body: current } = splitNote(text);
          const next = trimmedBody(wanted.now);
          // Checked again as it is written: an edit between the check above and here stays.
          if (trimmedBody(current) === next) { replaced = true; return text; }
          if (trimmedBody(current) !== trimmedBody(wanted.was)) return text;
          replaced = true;
          return `${head}${next === '' ? '' : `${head === '' ? '' : '\n'}${next}\n`}`;
        });
        if (!task) throw new NotATask();
        if (!replaced) { this.notify(`“${was}” changed elsewhere while it was being saved: its text was left as it is.`); return refused(); }
        applied.body = true;
      }
      if (renameTo !== null) {
        // A rename has no moment of its own to check in. After a write above, time has passed
        // since the note was read: read it once more.
        if ((applied.fields || applied.body) && !isTaskText(await this.app.vault.read(file), kind)) throw new NotATask();
        await this.app.fileManager.renameFile(file, renameTo);
      }
      return { ok: true, file };
    } catch (err) {
      this.notify(err instanceof StaleEdit
        ? `“${was}” changed elsewhere: ${err.message}. Nothing was saved.`
        : err instanceof NotATask
          ? `“${was}” is not a task any more. ${applied.fields || applied.body ? 'Not everything was saved.' : 'Nothing was saved.'}`
          : `Couldn't save “${was}”: ${err instanceof Error ? err.message : String(err)}`);
      return refused();
    }
  }

  /** Make the task folder, and any folder above it, when missing. */
  private async ensureFolder(folder: string): Promise<void> {
    if (folder === '' || folder === '/') return;
    let path = '';
    for (const part of folder.split('/')) {
      path = path === '' ? part : `${path}/${part}`;
      if (this.app.vault.getAbstractFileByPath(path) !== null) continue;
      try { await this.app.vault.createFolder(path); } catch (err) {
        // Made meanwhile, or on disk without Obsidian having read it: fine either way.
        if (!/already exists/i.test(err instanceof Error ? err.message : String(err))) throw err;
      }
    }
  }

  private notify(message: string): void {
    if (this.deps.notify) this.deps.notify(message);
    else new Notice(message);
  }
}
