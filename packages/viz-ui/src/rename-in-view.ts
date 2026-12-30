import { canonicalStringify } from './use-viz-query.js';
import type { ColumnWidths, VizSpec } from './viz-spec.js';

/** The keys of a view that hold a field's name, or a list of them. Engine reads the same ones to say which boards
 *  name a field (its `boards/field-names.ts`). */
const NAME_KEYS: ReadonlySet<string> = new Set([
  'display_fields', 'group_by', 'date_field', 'end_date_field', 'sort_by', 'without_fields', 'include_fields', 'rel_type',
]);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The object with one key under another name, in its place. Where both are there, `both` says what is kept. */
function withKey(value: Record<string, unknown>, from: string, to: string, both: (old: unknown, kept: unknown) => unknown): Record<string, unknown> {
  if (!Object.hasOwn(value, from)) return value;
  const kept = Object.hasOwn(value, to) ? both(value[from], value[to]) : value[from];
  return Object.fromEntries(Object.entries(value).flatMap(([key, held]) => (key === from ? [[to, kept]] : key === to ? [] : [[key, held]])));
}

/** Engine takes a filter by a group of values only on its own. */
const byGroup = (filter: Record<string, unknown>): boolean => Object.hasOwn(filter, 'in_group') || Object.hasOwn(filter, 'is_unclassified');

/** Two filters on what is one field now both still hold; where they can't, the kept field's does. */
const bothFilters = (old: unknown, kept: unknown): unknown => (isObject(old) && isObject(kept) && !byGroup(old) && !byGroup(kept) ? { ...old, ...kept } : kept);

function renamed(value: unknown, from: string, to: string): unknown {
  if (Array.isArray(value)) return value.map((item) => renamed(item, from, to));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, held]) => {
    if (NAME_KEYS.has(key)) return [key, Array.isArray(held) ? [...new Set(held.map((name) => (name === from ? to : name)))] : held === from ? to : held];
    if (key === 'column_sort' && isObject(held)) return [key, held['field'] === from ? { ...held, field: to } : held];
    if (key === 'fields' && isObject(held)) return [key, withKey(held, from, to, bothFilters)];
    return [key, renamed(held, from, to)];
  }));
}

/**
 * The view with a field under its new name, wherever it shows, sorts, groups or filters by it: the field was
 * renamed, or merged into another one, which the view may show already.
 */
export function renameInView(spec: VizSpec, from: string, to: string): VizSpec {
  const { column_widths: widths, title, ...rest } = spec;
  const table = isObject(widths) && isObject(widths['table']) ? withKey(widths['table'], from, to, (_old, kept) => kept) : null;
  return {
    ...(renamed(rest, from, to) as Omit<VizSpec, 'title'>), title,
    ...(widths === undefined ? {} : { column_widths: (table ? { ...widths, table } : widths) as ColumnWidths }),
  };
}

/** As a view is saved: without its undefined keys. */
const saved = (spec: VizSpec): string => canonicalStringify(JSON.parse(JSON.stringify(spec)));
const same = (one: VizSpec, other: VizSpec): boolean => saved(one) === saved(other);

/**
 * The view as shown now, with the old name again: the rename or merge was undone. `before` is the view it changed.
 * Where that one named both fields, the merge can't be told apart in a view changed since, which then stays as it is.
 */
export function renameBackInView(shown: VizSpec, before: VizSpec, from: string, to: string): VizSpec {
  const after = renameInView(before, from, to);
  if (same(renameInView(after, to, from), before)) return renameInView(shown, to, from);
  return same(shown, after) ? before : shown;
}
