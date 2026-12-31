// src/global-fields/list-to-single.ts
//
// What a list becomes when its field changes to a type that takes a single value (#1075). Only a change
// of a field's type does this: a list written to such a field is refused as before (`coerceValue`).

import { coerceValue, type CoercionResult } from '../validation/coerce.js';
import type { FieldType } from '../validation/types.js';
import { writtenFormOf } from '../parser/raw-field-texts.js';
import { linkAsText, textAsLink } from './link-text.js';

export const JOIN_LISTS = ['commas', 'lines'] as const;
/** How the items of a list become one text: with commas between them, or each on a line of its own. */
export type JoinLists = (typeof JOIN_LISTS)[number];

const BETWEEN: Record<JoinLists, string> = { commas: ', ', lines: '\n' };

const holdsSomething = (item: unknown): boolean => item !== null && item !== undefined && (typeof item !== 'string' || item.trim() !== '');

/** An item of a list of links has no brackets, and needs them in a text to stay a link. */
function asText(item: unknown, itemType: FieldType | null): CoercionResult {
  return coerceValue(itemType === 'reference' && typeof item === 'string' ? linkAsText(item) : item, 'string');
}

/**
 * One item is converted as a single value is, and an empty list becomes no value (`null`). Several items
 * become one text when `join` says how, and nothing else. A text and a link are made of the items as they were
 * written (`writtenText`, as read from a file): the values of those have lost the brackets of their links.
 */
export function listToSingle(
  list: readonly unknown[],
  writtenText: string | null,
  itemType: FieldType | null,
  to: Exclude<FieldType, 'list'>,
  options: { enum_values?: string[]; join?: JoinLists },
): CoercionResult {
  const written = (to === 'string' || to === 'reference') && writtenText !== null ? writtenFormOf(writtenText, list) : null;
  const items = (Array.isArray(written) ? written : list).filter(holdsSomething);
  const refused = (reason: string): CoercionResult => ({ ok: false, reason, from_type: 'list', to_type: to });
  if (items.length === 0) return { ok: true, value: null, changed: true };
  if (items.length === 1) {
    const [item] = items;
    if (to === 'string') return asText(item, itemType);
    return to === 'reference' && typeof item === 'string' ? textAsLink(item) : coerceValue(item, to, { enum_values: options.enum_values });
  }
  if (to !== 'string') return refused(`Cannot coerce a list of ${items.length} items to ${to}`);
  if (!options.join) return refused(`Cannot coerce a list of ${items.length} items to string without join_lists`);
  const texts: string[] = [];
  for (const item of items) {
    const text = asText(item, itemType);
    if (!text.ok) return text;
    texts.push(String(text.value).trim());
  }
  return { ok: true, value: texts.join(BETWEEN[options.join]), changed: true };
}
