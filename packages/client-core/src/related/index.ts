import {
  calendarZone, fieldDay, fieldText, parseDayKey, priorityTone,
  type NoteType, type NoteTypes, type PriorityTone, type TaskFacts, type ViewVocabulary,
} from '@vault/viz-ui';

/**
 * How the notes related to one are listed (#870, #977): grouped by type, and tasks by what is left to
 * do. The plugin's related-notes panel and the web app's lists of links both go by it. A host says
 * how it names a note (`key`): the plugin by its path, the web app by its id.
 */

export interface TypeGroup {
  /** The type the notes are of; null for the notes with none the vault defines. */
  type: NoteType | null;
  keys: string[];
}

/**
 * Notes in a group for each type, in order of its name, and the notes of no defined type last. A note
 * of several types is in the group of the first one the vault defines, the one its chip has. Within
 * a group, notes with a day (the vault map's date field) come first, the latest on top, then the
 * others by title.
 */
export function groupByType(
  keys: readonly string[], factsOf: (key: string) => TaskFacts | null, titleOf: (key: string) => string,
  types: NoteTypes, v: ViewVocabulary, timeZone: string | null,
): TypeGroup[] {
  const zone = calendarZone(timeZone);
  const groups = new Map<NoteType | null, Array<{ key: string; title: string; day: string }>>();
  for (const key of keys) {
    const facts = factsOf(key);
    const type = facts?.types.map(name => types.get(name)).find(found => found !== undefined) ?? null;
    const day = facts === null || v.dateField === null ? null : fieldDay(facts.fields[v.dateField], zone);
    const row = { key, title: titleOf(key), day: day ?? '' };
    const group = groups.get(type);
    if (group === undefined) groups.set(type, [row]); else group.push(row);
  }
  return [...groups]
    .sort(([a], [b]) => a === b ? 0 : a === null ? 1 : b === null ? -1 : a.label.localeCompare(b.label) || a.name.localeCompare(b.name))
    .map(([type, rows]) => ({
      type,
      keys: rows.sort((a, b) => a.day === b.day ? a.title.localeCompare(b.title) : a.day < b.day ? 1 : -1).map(row => row.key),
    }));
}

/** Where a task's status puts it in a list: to do now, for later, or finished with. */
export type TaskGroup = 'open' | 'backlog' | 'closed';

/** Open: an active or blocked status, or one the vault map doesn't list. Backlog: a backlog status.
 *  Closed: done, or ignored (dropped). */
export function taskGroup(facts: TaskFacts, v: ViewVocabulary): TaskGroup {
  const status = v.taskStatusField === null ? '' : fieldText(facts.fields[v.taskStatusField]).trim();
  if (v.taskDoneStatuses.includes(status) || v.taskIgnoredStatuses.includes(status)) return 'closed';
  return v.taskBacklogStatuses.includes(status) ? 'backlog' : 'open';
}

const TONE_RANK: Readonly<Record<PriorityTone, number>> = { urgent: 0, high: 1, normal: 2, other: 3, low: 4 };

export interface SortableTask { title: string; facts: TaskFacts }

/**
 * The order of tasks in a list: overdue first, then by due day, by scheduled day, by priority
 * (highest first), by title. A task with no day comes after those that have one.
 */
export function compareTasks(a: SortableTask, b: SortableTask, v: ViewVocabulary, today: string, timeZone: string | null = null): number {
  const zone = calendarZone(timeZone);
  const day = (task: SortableTask, field: string | null): string | null => field === null ? null : parseDayKey(task.facts.fields[field], zone);
  const byDay = (x: string | null, y: string | null): number => x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
  const dueA = day(a, v.dueField), dueB = day(b, v.dueField);
  const overdue = (due: string | null): number => due !== null && due < today ? 0 : 1;
  const rank = (task: SortableTask): number => {
    const value = v.priorityField === null ? '' : fieldText(task.facts.fields[v.priorityField]).trim();
    return value === '' ? TONE_RANK.other : TONE_RANK[priorityTone(value)];
  };
  return overdue(dueA) - overdue(dueB)
    || byDay(dueA, dueB)
    || byDay(day(a, v.scheduledField), day(b, v.scheduledField))
    || rank(a) - rank(b)
    || a.title.localeCompare(b.title);
}

/** Most recently completed first; a task with no completed day after those that have one, by title. */
export function compareCompleted(a: SortableTask, b: SortableTask, v: ViewVocabulary, timeZone: string | null = null): number {
  const zone = calendarZone(timeZone);
  const day = (task: SortableTask): string | null => v.taskCompletedField === null ? null : parseDayKey(task.facts.fields[v.taskCompletedField], zone);
  const x = day(a), y = day(b);
  return x === y ? a.title.localeCompare(b.title) : x === null ? 1 : y === null ? -1 : x > y ? -1 : 1;
}
