import type Database from 'better-sqlite3';

/**
 * query-nodes' `sort_by` when it names a field, such as `due`.
 *
 * A field's value sits in one of `node_fields`' typed columns. Read back as one value, SQLite orders
 * numbers as numbers and before text; dates are ISO text, so text order is date order. A note with no
 * value for the field, or an empty one, comes last in both directions.
 */
export function fieldSortSql(field: string, order: 'asc' | 'desc'): { sql: string; params: string[] } {
  const value = `(SELECT CASE
      WHEN f.value_json IN ('null', '[]', '{}', '""') THEN NULL
      WHEN f.value_json IS NOT NULL THEN f.value_json
      ELSE COALESCE(f.value_number, f.value_date, NULLIF(TRIM(f.value_text), ''))
    END FROM node_fields f WHERE f.node_id = n.id AND f.field_name = ?)`;
  return { sql: `${value} COLLATE NOCASE ${order === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, n.title ASC, n.id ASC`, params: [field] };
}

/** Whether any note or the field catalog knows the field. One that neither knows can't order anything. */
export function isKnownField(db: Database.Database, field: string): boolean {
  return db.prepare('SELECT 1 FROM global_fields WHERE name = ? UNION ALL SELECT 1 FROM node_fields WHERE field_name = ? LIMIT 1').get(field, field) !== undefined;
}
