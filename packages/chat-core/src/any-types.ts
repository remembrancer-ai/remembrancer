/**
 * A view of several types. Engine reads a `types` list as "has every one of them", which a note seldom
 * does, so "notes of any of them" is a `where` group: the form viz-ui's type row reads and writes (#890).
 * A model that lists two types means either, so what it writes for a view is put in that form.
 */

/** The most types a view can show together: Engine takes up to eight choices in a `where` group. */
export const MAX_VIEW_TYPES = 8;

/** The types an "any of these types" group names; null for any other `where`. */
export function anyTypesOf(where: unknown): string[] | null {
  const any = (where as { any?: unknown } | null | undefined)?.any;
  if (!Array.isArray(any) || any.length < 2 || Object.keys(where as object).length !== 1) return null;
  const types = any.map((leaf: unknown) => {
    const l = (leaf ?? {}) as { types?: unknown };
    return Object.keys(l).length === 1 && Array.isArray(l.types) && l.types.length === 1 ? (l.types[0] as unknown) : undefined;
  });
  return types.every((t): t is string => typeof t === 'string') ? types : null;
}

/** The types a query names, in either form. */
export function viewTypes(query: Record<string, unknown>): string[] {
  const types = Array.isArray(query.types) ? query.types : anyTypesOf(query.where) ?? [];
  return types.filter((t): t is string => typeof t === 'string');
}

/** The query with a list of several types read as any of them, beside any other condition it has. */
export function anyTypesQuery(query: Record<string, unknown>): Record<string, unknown> {
  const types = Array.isArray(query.types) ? viewTypes(query) : [];
  if (types.length < 2) return query;
  const { types: _types, where, ...rest } = query;
  const any = { any: types.map((t) => ({ types: [t] })) };
  return { ...rest, where: where === undefined ? any : { all: [where, any] } };
}
