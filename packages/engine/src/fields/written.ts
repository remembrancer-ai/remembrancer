import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import { reconstructValue, type FieldColumns } from '../pipeline/classify-value.js';
import { writtenInShape } from '../pipeline/written-texts.js';
import { createFieldMap } from './field-map.js';

/**
 * What a node's file says in the fields that hold a link, where the stored value has only the
 * link's bare name (#1107): "Ask [[Dana W]]" for "Ask Dana W". A reader that changes such a
 * value and sends it back takes the link out of the file, so it is shown what to change instead.
 *
 * A link field of one of the node's types has none: the Engine writes its brackets itself.
 */
export function writtenFieldsReader(db: Database.Database): (nodeId: string) => Record<string, unknown> {
  const texts = db.prepare(`
    SELECT f.field_name, f.value_text, f.value_number, f.value_date, f.value_json, f.value_raw_text
    FROM node_fields f
    WHERE f.node_id = ? AND f.value_raw_text IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM node_explicit_null_fields e WHERE e.node_id = f.node_id AND e.field_name = f.field_name)
      AND NOT EXISTS (
        SELECT 1 FROM node_types t
        JOIN schema_field_claims c ON c.schema_name = t.schema_type AND c.field = f.field_name
        JOIN global_fields g ON g.name = c.field
        WHERE t.node_id = f.node_id AND (g.field_type = 'reference' OR (g.field_type = 'list' AND g.list_item_type = 'reference')))
    ORDER BY f.field_name`);
  return nodeId => {
    const written = createFieldMap<unknown>();
    for (const row of texts.all(nodeId) as Array<FieldColumns & { field_name: string; value_raw_text: string }>) {
      const value = reconstructValue(row);
      const form = writtenInShape(value, row.value_raw_text);
      // Some values keep their brackets themselves, such as those of the settings notes.
      if (form !== null && !isDeepStrictEqual(form, value)) written[row.field_name] = form;
    }
    return written;
  };
}

/** The same as a node's `written_fields`, which is there only when a field has one. */
export function writtenFieldsOf(written: Readonly<Record<string, unknown>>): { written_fields?: Record<string, unknown> } {
  return Object.keys(written).length === 0 ? {} : { written_fields: written };
}
