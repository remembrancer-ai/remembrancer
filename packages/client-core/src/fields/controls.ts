import { choicesStandTogether } from '@vault/contract';
import { linkName, parseDayKey, shiftDay, type ViewVocabulary } from '@vault/viz-ui';
import type { EditableField } from './note-types.js';
import type { TaskField } from './schema.js';
import { isEmptyValue } from './value.js';

/**
 * The control each field of a note gets, worked out from the fields its types define (#814, #869),
 * so it fits any vault: what the plugin's dialogs draw, and what a chip's menu takes its quick
 * choices from, in the plugin and in the web app.
 */

/** Every control says whether its field is required: one that is cannot be saved empty. */
export type FormControl = { field: string; label: string; required: boolean } & (
  | { kind: 'choice'; options: string[] }
  /** `sets`: the options that can stand together, when not all of them can (EditableField). */
  | { kind: 'choices'; options: string[]; sets?: ReadonlyArray<readonly string[]> }
  /** `linked`: the day is held as a link to its daily note (`[[2026-12-15]]`). */
  | { kind: 'day'; linked?: true }
  | { kind: 'link'; target: string | null; many: boolean }
  | { kind: 'words' }
  | { kind: 'text' | 'number' | 'yesno' }
);

export interface TaskFormModel {
  /** The fields the vault map names, in this order: status, priority, scheduled day, due day. */
  top: FormControl[];
  /** Every other field of the kind, in the schema's order. */
  rest: FormControl[];
}

/** A field's name as a label: its own label, else its name in words (`blockedBy`: "Blocked by"). */
export function fieldLabel(field: Pick<TaskField, 'name' | 'label'>): string {
  if (field.label !== null) return field.label;
  const words = field.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Whether a link field links to the daily note of a day: its schema fills it in with today's, by
 *  name (`$now`, or `$now:YYYY-MM-DD`, which is the same). To a person such a field is a day. */
const isLinkedDay = (field: TaskField): boolean => field.type === 'reference' && (field.defaultValue === '$now' || field.defaultValue === '$now:YYYY-MM-DD');

/** A day's daily note as a link field holds it: `[[2026-12-15]]`. */
export const dayLink = (day: string): string => `[[${day}]]`;

/** The day a linked-day field holds, YYYY-MM-DD: a link to the note a day names, or the day as text.
 *  Null for nothing, and for a link to any other note. */
export function linkedDay(raw: unknown): string | null {
  const text = asText(raw).trim();
  const name = linkName((/^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(text)?.[1] ?? text).trim());
  return /^\d{4}-\d{2}-\d{2}$/.test(name) ? parseDayKey(name) : null;
}

export function controlFor(field: EditableField): FormControl {
  const base = { field: field.name, label: fieldLabel(field), required: field.required };
  switch (field.type) {
    case 'enum': return { kind: 'choice', ...base, options: field.enumValues ?? [] };
    case 'date': return { kind: 'day', ...base };
    case 'reference': return isLinkedDay(field) ? { kind: 'day', ...base, linked: true } : { kind: 'link', ...base, target: field.referenceTarget, many: false };
    case 'boolean': return { kind: 'yesno', ...base };
    case 'number': return { kind: 'number', ...base };
    case 'list':
      if (field.listItemType === 'enum') return { kind: 'choices', ...base, options: field.enumValues ?? [], ...(field.choiceSets ? { sets: field.choiceSets } : {}) };
      if (field.listItemType === 'reference') return { kind: 'link', ...base, target: field.referenceTarget, many: true };
      return { kind: 'words', ...base };
    default: return { kind: 'text', ...base };
  }
}

/** A default that says when a note was made or its file changed: a time of day, or the file's own
 *  times. A field filled in with today alone is not one: a meeting's day starts as today too. */
function isMadeStamp(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /^\$(?:ctime|mtime)(?::|$)/.test(value) || (value.startsWith('$now:') && /HH|mm|ss/.test(value.replace(/\[[^\]]*\]/g, '')));
}

/**
 * The form for a note that is no task (#869), from the fields its types define. On top, the ones the
 * vault map has a meaning for: the status, the priority and the days. Then the others in the
 * schema's order, without the time stamps nobody fills in by hand.
 */
export function noteFormModel(fields: readonly EditableField[], v: ViewVocabulary): TaskFormModel {
  const byName = new Map(fields.map(field => [field.name, field]));
  const topNames = [...new Set([v.projectStatusField, v.taskStatusField, v.priorityField, v.dateField, v.scheduledField, v.dueField]
    .filter((name): name is string => name !== null && byName.has(name) && !isMadeStamp(byName.get(name)!.defaultValue)))];
  return {
    top: topNames.map(name => controlFor(byName.get(name)!)),
    rest: fields.filter(field => !topNames.includes(field.name) && !isMadeStamp(field.defaultValue)).map(controlFor),
  };
}

export const formControls = (model: TaskFormModel): FormControl[] => [...model.top, ...model.rest];

/** An unquoted `[[A]]` as YAML reads it: a one-item list holding a one-item list of text. */
function nestedLink(value: unknown): string | null {
  return Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1
    && typeof value[0][0] === 'string' ? `[[${value[0][0]}]]` : null;
}
const asText = (value: unknown): string =>
  value === null || value === undefined ? '' : typeof value === 'string' ? value : nestedLink(value) ?? String(value);
const asList = (value: unknown): string[] => {
  if (isEmptyValue(value)) return [];
  const whole = nestedLink(value);
  const items: unknown[] = whole !== null ? [whole] : Array.isArray(value) ? value : [value];
  return items.map(asText).filter(text => text.trim() !== '');
};

/** A yes/no field as a note may hold it: true or false, or one of the words Engine reads as
 *  them (`"true"`, `"yes"`, `"false"`, `"no"`, in any case). Anything else is no answer. */
function asYesNo(raw: unknown): 'yes' | 'no' | '' {
  const word = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
  return word === true || word === 'true' || word === 'yes' ? 'yes' : word === false || word === 'false' || word === 'no' ? 'no' : '';
}

/** A control's value read from a note's field, as the form holds it. */
export function formValue(control: FormControl, raw: unknown): unknown {
  switch (control.kind) {
    case 'choices': case 'words': return asList(raw);
    case 'link': return control.many ? asList(raw) : asText(raw);
    case 'yesno': return asYesNo(raw);
    default: return asText(raw);
  }
}

/** Whether a choice can be added to the ones picked. Not when they could stand together before and
 *  would not after: Engine refuses such a list. A list that is wrong already is the user's to mend. */
export function canAdd(control: FormControl & { kind: 'choices' }, picked: readonly string[], choice: string): boolean {
  return control.sets === undefined || !choicesStandTogether(picked, control.sets) || choicesStandTogether([...picked, choice], control.sets);
}

/** A time written with its zone names another day for some readers: the dialog shows it as it is, and
 *  the note is the place to change it. */
const ZONED = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i;

/** The fields a click or two can change, in the form's order. */
export function quickControls(menu: {
  fields: readonly EditableField[]; values: Readonly<Record<string, unknown>>; vocabulary: ViewVocabulary;
}): FormControl[] {
  return formControls(noteFormModel(menu.fields, menu.vocabulary)).filter((control) => {
    switch (control.kind) {
      case 'choice': case 'choices': return control.options.length > 0;
      case 'yesno': return true;
      case 'day': return !ZONED.test(String(menu.values[control.field] ?? '').trim());
      default: return false;
    }
  });
}

/** A day put in the place of the one a value holds: a time of day written after it stays. */
export function withTimeOf(raw: unknown, day: string): string {
  const time = typeof raw === 'string' ? /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)$/.exec(raw.trim())?.[1] : undefined;
  return `${day}${time ?? ''}`;
}

/** The days a task menu offers for a due or scheduled day (#814), from today. */
export function dayChoices(today: string): Array<{ title: string; day: string }> {
  return [
    { title: 'Today', day: today },
    { title: 'Tomorrow', day: shiftDay(today, 1) },
    { title: 'In a week', day: shiftDay(today, 7) },
  ];
}
