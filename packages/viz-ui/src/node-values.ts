import type { CurrentNode } from '@vault/query-core';

/** get-node's field details as plain values: `{ value, type, source }` → `value`. */
export function plainFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([name, detail]) => [
    name,
    detail !== null && typeof detail === 'object' && 'value' in (detail as object) ? (detail as { value: unknown }).value : detail,
  ]));
}

/** What a node's file says in the fields that hold a link (#1107), from either form the Engine gives it in:
 *  get-node beside each value, query-nodes and a refused change in `written_fields`. */
export function writtenFields({ fields, written_fields }: Pick<CurrentNode, 'fields' | 'written_fields'>): Record<string, unknown> {
  return { ...written_fields, ...Object.fromEntries(Object.entries(fields).flatMap(([name, detail]) =>
    (detail !== null && typeof detail === 'object' && 'written' in detail ? [[name, detail.written]] : []))) };
}

/** A field's value in a map of them, and none for a name only every object has, such as `constructor`. */
export const ownValue = (fields: Readonly<Record<string, unknown>> | undefined, name: string): unknown =>
  (fields !== undefined && Object.hasOwn(fields, name) ? fields[name] : undefined);

/** A text as it is shown: a link in it by the name of its node, as the Engine gives a text it read from a
 *  file. One just saved comes back as it was typed, brackets included. */
export const shownText = (text: string): string => text.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1');
