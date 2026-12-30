import type { VaultSettings } from '@vault/settings-registry';
import {
  controlFor, formControls, formValue, type FormControl, type TaskField, type TaskFormModel,
} from '../fields/index.js';
import { resolveDefault, type DayTimeParts } from './day-time.js';
import { isEmptyValue, taskFileName, writtenValue } from './new-task.js';

/**
 * The task dialog's form (#814), worked out from the task kind's schema so it fits any vault's
 * task fields: which control each field gets, what a new task starts with, what stops a save, and
 * which fields an edit changed. Pure; TaskForm.tsx draws it and task-modal.ts saves it.
 *
 * A note of any other type has the same form of its own type's fields (#869, noteFormModel), which
 * the "Edit fields" dialog draws and a chip's menu takes its quick choices from.
 */

// The controls themselves are shared with the web app's chip menu.
export {
  canAdd, dayLink, fieldLabel, formControls, formValue, linkedDay, noteFormModel, type FormControl, type TaskFormModel,
} from '../fields/index.js';

/** A form's values by field: text for one value ('' for none), a list for several. A link is held
 *  as it is written (`[[Note]]`), a yes/no as 'yes', 'no' or ''. */
export type FormValues = Record<string, unknown>;

/** A default Engine fills in by itself at the moment a note is made (`$now`, `$ctime`, `$mtime`). */
const isStamp = (value: unknown): boolean => typeof value === 'string' && /^\$(?:now|ctime|mtime)(?::|$)/.test(value);

/**
 * The form for a task kind. On top, each when the schema has it: the status, priority, scheduled
 * and due fields the vault map names. Then every other field in the schema's order, except the
 * ones nobody fills in by hand: a field whose default is a time stamp, and the completed-day
 * field, which a status change sets.
 */
export function taskFormModel(schema: { readonly fields: readonly TaskField[] }, v: VaultSettings): TaskFormModel {
  const byName = new Map(schema.fields.map(field => [field.name, field]));
  const topNames = [...new Set([v.taskStatusField, v.priorityField, v.scheduledField, v.dueField]
    .filter((name): name is string => name !== null && byName.has(name)))];
  const top = topNames.map(name => controlFor(byName.get(name)!));
  const rest = schema.fields
    .filter(field => !topNames.includes(field.name) && field.name !== v.taskCompletedField && !isStamp(field.defaultValue))
    .map(controlFor);
  return { top, rest };
}

/** The form's values for an existing note, from its frontmatter. */
export function formValuesFrom(model: TaskFormModel, frontmatter: Readonly<Record<string, unknown>>): FormValues {
  return Object.fromEntries(formControls(model).map(control => [control.field, formValue(control, frontmatter[control.field])]));
}

/** The form's values for a new node: each shown field's default, then what the caller presets. */
export function newTaskValues(schema: { readonly fields: readonly TaskField[] }, model: TaskFormModel, parts: DayTimeParts, preset: FormValues = {}): FormValues {
  const byName = new Map(schema.fields.map(field => [field.name, field]));
  return Object.fromEntries(formControls(model).map((control) => {
    const raw = Object.hasOwn(preset, control.field) ? preset[control.field] : resolveDefault(byName.get(control.field)?.defaultValue ?? null, parts);
    return [control.field, formValue(control, raw)];
  }));
}

/** A form value as its field holds it: a number as a number, a yes/no as true or false. */
function fieldValue(control: FormControl, value: unknown): unknown {
  if (control.kind === 'number') return isEmptyValue(value) ? null : Number(value);
  if (control.kind === 'yesno') return value === 'yes' ? true : value === 'no' ? false : null;
  return value;
}

/**
 * The form as the fields a new task is given: every shown field, an emptied one as empty, so that
 * what the form holds is what is written (a cleared scheduled day writes none, whatever the
 * schema's default).
 */
export function givenFields(model: TaskFormModel, values: FormValues): Record<string, unknown> {
  return Object.fromEntries(formControls(model).map((control) => {
    const value = fieldValue(control, values[control.field]);
    return [control.field, isEmptyValue(value) ? '' : value];
  }));
}

/**
 * The same for the Engine, which makes the node itself (`create-node`): each field as it is to be
 * written, and null for one left empty that the Engine would fill with its default.
 */
export function fieldsToCreate(schema: { readonly fields: readonly TaskField[] }, model: TaskFormModel, values: FormValues): Record<string, unknown> {
  const byName = new Map(schema.fields.map(field => [field.name, field]));
  return Object.fromEntries(formControls(model).flatMap((control): Array<[string, unknown]> => {
    const field = byName.get(control.field)!;
    const value = fieldValue(control, values[control.field]);
    const written = isEmptyValue(value) ? null : writtenValue(field, value);
    if (!isEmptyValue(written)) return [[control.field, written]];
    return isEmptyValue(field.defaultValue) ? [] : [[control.field, null]];
  }));
}

/** What stops a save, in words; empty when nothing does. */
export function formProblems(title: string, values: FormValues, model: TaskFormModel): string[] {
  return [...(taskFileName(title) === '' ? ['It needs a title.'] : []), ...fieldProblems(values, model)];
}

/**
 * What stops a save of the fields alone. Engine refuses a note without a field its kind requires,
 * so the form does first. With `before`, the values the note had, only for a field this form
 * emptied: a note that never had it can still have its other fields set. Without, for every field:
 * a note that is given a type is to have what that type requires (#1030).
 */
export function fieldProblems(values: FormValues, model: TaskFormModel, before?: FormValues): string[] {
  const problems: string[] = [];
  for (const control of formControls(model)) {
    const value = values[control.field];
    if (control.required && isEmptyValue(value) && !(before && isEmptyValue(before[control.field]))) problems.push(`${control.label} needs a value.`);
    if (control.kind === 'number' && !isEmptyValue(value) && !Number.isFinite(Number(value))) problems.push(`${control.label} needs a number.`);
  }
  return problems;
}

/** A value as it is compared: several values in any order are the same values. */
function comparable(control: FormControl, value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(item => String(item).trim()).filter(item => item !== '').sort());
  const many = control.kind === 'choices' || control.kind === 'words' || (control.kind === 'link' && control.many);
  return many ? '[]' : String(value ?? '').trim();
}

/**
 * The fields an edit changed, as they are to be written: a reference as a link, a list as a list,
 * and null for a field that was emptied. A field left as it was is not in the result, so saving
 * an untouched form writes nothing.
 */
export function changedFields(
  schema: { readonly fields: readonly TaskField[] }, model: TaskFormModel, before: FormValues, after: FormValues,
): Record<string, unknown> {
  const byName = new Map(schema.fields.map(field => [field.name, field]));
  const changed: Record<string, unknown> = {};
  for (const control of formControls(model)) {
    if (comparable(control, before[control.field]) === comparable(control, after[control.field])) continue;
    const value = fieldValue(control, after[control.field]);
    const field = byName.get(control.field);
    const written = isEmptyValue(value) ? null : field ? writtenValue(field, value) : value;
    changed[control.field] = isEmptyValue(written) ? null : written;
  }
  return changed;
}
