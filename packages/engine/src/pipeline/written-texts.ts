// src/pipeline/written-texts.ts
//
// The text each field's line is written from, where that isn't the value itself.
//
// The database keeps a value with every link reduced to its target ("Ask Dana W"), and beside
// it the text it was written from ("Ask [[Dana W]]"). A link field needs only the value: the
// renderer puts the brackets back. Every other field is written from its text, whether or not a
// type of the node has the field. Before #1085 only a field no type has was, so the first tool
// write to a node, whatever it changed, took the links out of its text fields.

import { isDeepStrictEqual } from 'node:util';
import { createFieldMap } from '../fields/field-map.js';
import { cleanFieldValue } from '../parser/frontmatter.js';
import type { YamlValue } from '../parser/types.js';
import type { GlobalFieldDefinition } from '../validation/types.js';
import { writtenItems } from './carried-raw-text.js';

type Definition = Pick<GlobalFieldDefinition, 'field_type' | 'list_item_type'>;

/** Whether a field is defined as a link or a list of links, which the renderer writes from the value. */
export function isLinkField(definition: Definition): boolean {
  return definition.field_type === 'reference' || (definition.field_type === 'list' && definition.list_item_type === 'reference');
}

/** Whether a field takes any text. The value of any other (a choice, a date) can't become another name for a node. */
export function isTextField(definition: Definition): boolean {
  return definition.field_type === 'string'
    || (definition.field_type === 'list' && (definition.list_item_type === null || definition.list_item_type === 'string'));
}

/** The items of a list's raw text that still read as the item in their place; the others as they are stored. */
function writtenListItems(items: readonly unknown[], raw: string): unknown[] | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(decoded) || decoded.length !== items.length) return null;
  return items.map((item, at) => (isDeepStrictEqual(cleanFieldValue(decoded[at] as YamlValue), item) ? decoded[at] : item));
}

/**
 * What a raw text says, in the shape of the value beside it. A value a type's field holds was
 * fitted to the field (one text in a list field is a list of it, a number in a list of texts is a
 * text), while the raw text is what the file held. Null when the raw text doesn't read as the
 * value, and for a list that is the value itself.
 */
export function writtenInShape(value: unknown, raw: string): unknown {
  const isList = Array.isArray(value);
  const items = writtenItems(isList ? value : [value], raw) ?? (isList ? writtenListItems(value, raw) : null);
  if (!isList) return items?.[0] ?? null;
  return isDeepStrictEqual(items, value) ? null : items;
}

/** The same as the text it is kept as: a list and a map as JSON. */
export function rawTextInShape(value: unknown, raw: string): string | null {
  const written = writtenInShape(value, raw);
  if (typeof written === 'string') return written;
  return written !== null && typeof written === 'object' ? JSON.stringify(written) : null;
}

/**
 * By field, the text its line is written from, for the fields that have one. A field no type of
 * the node has takes its raw text as it is; a type's own field takes it in its value's shape, and
 * none when the text doesn't read as the value. `definitions` are those of the types' fields.
 */
export function writtenTexts(
  fields: Readonly<Record<string, unknown>>,
  orphanFields: Iterable<string>,
  definitions: ReadonlyMap<string, Definition>,
  rawTextOf: (field: string) => string | undefined,
): Record<string, string> {
  const texts = createFieldMap<string>();
  const orphans = new Set(orphanFields);
  for (const field of orphans) {
    const raw = rawTextOf(field);
    if (raw !== undefined) texts[field] = raw;
  }
  for (const [field, value] of Object.entries(fields)) {
    const definition = definitions.get(field);
    if (orphans.has(field) || definition === undefined || isLinkField(definition) || value === null || value === undefined) continue;
    const raw = rawTextOf(field);
    const text = raw === undefined ? null : rawTextInShape(value, raw);
    if (text !== null) texts[field] = text;
  }
  return texts;
}
