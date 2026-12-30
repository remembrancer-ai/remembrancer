// src/discovery/list-field-values.ts
//
// Discovery comes before definition — this module operates on node_fields
// directly and works whether or not a global field exists for the field name.

import type Database from 'better-sqlite3';

export interface ListFieldValuesResult {
  /** `item`: with `list_items`, a value that is an item of a list, which `includes` finds and `eq` does not. */
  values: Array<{ value: unknown; count: number; item?: true }>;
  total_nodes: number;
  total_distinct: number;
}

export function listFieldValues(
  db: Database.Database,
  fieldName: string,
  options?: { types?: string[]; limit?: number; list_items?: boolean },
): ListFieldValuesResult {
  if (options?.list_items) return listItemValues(db, fieldName, options);
  const limit = options?.limit ?? 50;
  const types = options?.types;

  // Build query. When types filter is provided, join against node_types.
  // Use COALESCE to produce a consistent group key across the typed columns.
  // We also need to recover the actual typed value for the result, so we
  // include each column individually and select the first non-null one.
  const typeJoin = types && types.length > 0
    ? `JOIN node_types nt ON nf.node_id = nt.node_id AND nt.schema_type IN (${types.map(() => '?').join(',')})`
    : '';

  const sql = `
    SELECT
      COALESCE(nf.value_text, CAST(nf.value_number AS TEXT), nf.value_date, nf.value_json) AS group_key,
      nf.value_text,
      nf.value_number,
      nf.value_date,
      nf.value_json,
      COUNT(*) AS cnt
    FROM node_fields nf
    ${typeJoin}
    WHERE nf.field_name = ?
    GROUP BY group_key
    ORDER BY cnt DESC
    LIMIT ?
  `;

  const params: unknown[] = [];
  if (types && types.length > 0) {
    params.push(...types);
  }
  params.push(fieldName, limit);

  interface Row {
    group_key: string | null;
    value_text: string | null;
    value_number: number | null;
    value_date: string | null;
    value_json: string | null;
    cnt: number;
  }

  const rows = db.prepare(sql).all(...params) as Row[];

  // Count totals — we need a separate query for total_nodes (before limit)
  // and total_distinct.
  const totalSql = `
    SELECT
      COUNT(*) AS total_nodes,
      COUNT(DISTINCT COALESCE(nf.value_text, CAST(nf.value_number AS TEXT), nf.value_date, nf.value_json)) AS total_distinct
    FROM node_fields nf
    ${typeJoin}
    WHERE nf.field_name = ?
  `;

  const totalParams: unknown[] = [];
  if (types && types.length > 0) {
    totalParams.push(...types);
  }
  totalParams.push(fieldName);

  const totals = db.prepare(totalSql).get(...totalParams) as {
    total_nodes: number;
    total_distinct: number;
  };

  const values = rows.map(row => {
    let value: unknown;
    if (row.value_number !== null) {
      value = row.value_number;
    } else if (row.value_date !== null) {
      value = row.value_date;
    } else if (row.value_json !== null) {
      try {
        value = JSON.parse(row.value_json);
      } catch {
        value = row.value_json;
      }
    } else {
      value = row.value_text;
    }
    return { value, count: row.cnt };
  });

  return {
    values,
    total_nodes: totals.total_nodes,
    total_distinct: totals.total_distinct,
  };
}

/**
 * The same with each list taken apart: a count is how many nodes hold the item, however often one
 * repeats it, so it equals what `includes` finds. Values that are not lists count as they are.
 */
function listItemValues(
  db: Database.Database,
  fieldName: string,
  { types, limit = 50 }: { types?: string[]; limit?: number },
): ListFieldValuesResult {
  const ofTypes = types && types.length > 0
    ? `AND nf.node_id IN (SELECT node_id FROM node_types WHERE schema_type IN (${types.map(() => '?').join(',')}))`
    : '';
  const isList = "(nf.value_json IS NOT NULL AND json_valid(nf.value_json) AND json_type(nf.value_json) = 'array')";
  const from = `
    WITH held AS (
      SELECT nf.node_id, 1 AS item, je.type AS kind, je.value AS value
      FROM node_fields nf, json_each(CASE WHEN ${isList} THEN nf.value_json ELSE '[]' END) je
      WHERE nf.field_name = ? ${ofTypes} AND je.type <> 'null'
      UNION ALL
      SELECT nf.node_id, 0, CASE WHEN nf.value_number IS NOT NULL THEN 'number' WHEN nf.value_date IS NOT NULL THEN 'text' WHEN nf.value_json IS NOT NULL THEN 'json' ELSE 'text' END,
        COALESCE(nf.value_number, nf.value_date, nf.value_json, nf.value_text)
      FROM node_fields nf
      WHERE nf.field_name = ? ${ofTypes} AND NOT ${isList}
    )`;
  const scope = [fieldName, ...(types ?? [])];
  const params = [...scope, ...scope];
  const rows = db.prepare(`${from}
    SELECT item, kind, value, COUNT(DISTINCT node_id) AS cnt FROM held
    GROUP BY item, kind, value ORDER BY cnt DESC, value LIMIT ?`)
    .all(...params, limit) as Array<{ item: number; kind: string; value: unknown; cnt: number }>;
  const totals = db.prepare(`${from}
    SELECT (SELECT COUNT(DISTINCT node_id) FROM held) AS total_nodes,
      (SELECT COUNT(*) FROM (SELECT 1 FROM held GROUP BY item, kind, value)) AS total_distinct`)
    .get(...params) as { total_nodes: number; total_distinct: number };
  const read = (kind: string, value: unknown): unknown => {
    if (kind === 'true' || kind === 'false') return kind === 'true';
    if (kind !== 'json' && kind !== 'object' && kind !== 'array') return value;
    try { return JSON.parse(value as string); } catch { return value; }
  };
  return {
    values: rows.map(({ item, kind, value, cnt }) => ({ value: read(kind, value), count: cnt, ...(item === 1 ? { item: true as const } : {}) })),
    ...totals,
  };
}
