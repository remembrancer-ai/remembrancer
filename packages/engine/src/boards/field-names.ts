import type Database from 'better-sqlite3';

/** The keys of a saved view that hold a field's name, or a list of them. A link's `rel_type` is the field it stands in. */
const NAME_KEYS: ReadonlySet<string> = new Set([
  'display_fields', 'group_by', 'date_field', 'end_date_field', 'sort_by', 'without_fields', 'include_fields', 'rel_type',
]);

/** Whether a saved view shows, sorts, groups or filters by a field: its filters can nest, so every level is read. */
function names(spec: unknown, field: string): boolean {
  if (Array.isArray(spec)) return spec.some(item => names(item, field));
  if (spec === null || typeof spec !== 'object') return false;
  return Object.entries(spec).some(([key, value]) => {
    if (NAME_KEYS.has(key)) return Array.isArray(value) ? value.includes(field) : value === field;
    if (key === 'column_sort') return (value as { field?: unknown } | null)?.field === field;
    if (key === 'fields') return value !== null && typeof value === 'object' && Object.hasOwn(value, field);
    return names(value, field);
  });
}

/** The boards with a view that names this field, by name (#1013). */
export function boardsNaming(db: Database.Database, field: string): Array<{ id: string; name: string }> {
  const rows = db.prepare('SELECT id, name, cards_json FROM boards ORDER BY name, id').all() as Array<{ id: string; name: string; cards_json: string }>;
  return rows.filter(row => names(JSON.parse(row.cards_json), field)).map(({ id, name }) => ({ id, name }));
}
