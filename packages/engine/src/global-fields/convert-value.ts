// src/global-fields/convert-value.ts
//
// What a value, and a default, becomes when its field changes to another type (#1108). A write to a
// field goes by `coerceValue` alone; a change of type also has to keep the links of what is there.

import { defaultToken } from '@vault/contract';
import { writtenFormOf } from '../parser/raw-field-texts.js';
import { coerceValue, type CoercionResult } from '../validation/coerce.js';
import { resolveDefaultValue } from '../validation/resolve-default.js';
import type { FieldType } from '../validation/types.js';
import { linkAsText, textAsLink } from './link-text.js';
import { listToSingle, type JoinLists } from './list-to-single.js';

export interface TypeChange {
  from: { type: FieldType; itemType: FieldType | null };
  to: { type: FieldType; itemType: FieldType | null; enumValues?: string[] };
  join?: JoinLists;
}

/** The type of a single value of the field: that of its items, for a list. */
const holds = ({ type, itemType }: TypeChange['from']): FieldType | null => (type === 'list' ? itemType : type);

/** Whether links become text, whose brackets the renderer no longer writes. */
export function linksBecomeText({ from, to }: TypeChange): boolean {
  return holds(from) === 'reference' && holds(to) === 'string';
}

/** `writtenText` is the text the value was read from, when that holds a link: the value has lost its brackets. */
export function convertValue(value: unknown, writtenText: string | null, change: TypeChange): CoercionResult {
  const { from, to, join } = change;
  if (Array.isArray(value) && to.type !== 'list') {
    return listToSingle(value, writtenText, from.itemType, to.type, { enum_values: to.enumValues, join });
  }
  const options = { enum_values: to.enumValues, list_item_type: to.itemType ?? undefined };
  const toText = linksBecomeText(change);
  if (!toText && holds(to) !== 'reference') {
    const result = coerceValue(value, to.type, options);
    // Of a list, the reason names the items.
    return !result.ok && result.element_errors ? { ...result, reason: result.element_errors.map(({ reason }) => reason).join('; ') } : result;
  }

  // Links are read as they were written.
  const written = (writtenText === null ? null : writtenFormOf(writtenText, value)) ?? value;
  const several = Array.isArray(value) && Array.isArray(written);
  const converted: unknown[] = [];
  for (const item of several ? written : [typeof written === 'string' ? written : value]) {
    if (typeof item !== 'string' || item.trim() === '') { converted.push(item); continue; }
    const result: CoercionResult = toText ? { ok: true, value: linkAsText(item), changed: true } : textAsLink(item);
    if (!result.ok) return result;
    converted.push(result.value);
  }
  return coerceValue(several ? converted : converted[0], to.type, options);
}

/**
 * A default is converted as a value is. A date token stays one, where what it stands for fits the new
 * type as it is: a default is written into a node without being converted.
 */
export function convertDefault(value: unknown, change: TypeChange): CoercionResult {
  if (defaultToken(value) === null) return convertValue(value, null, change);
  const { type } = change.to;
  const stands = resolveDefaultValue(value, null);
  const fits = type === 'enum' ? null : convertValue(stands, null, change);
  if (fits?.ok && fits.value === stands) return { ok: true, value, changed: false };
  return { ok: false, reason: `The date token ${String(value)} does not give a value for ${type}`, from_type: change.from.type, to_type: type };
}
