/** How the full clients read and compare a field's value, whether it comes from frontmatter or from Engine. */

/** No value: nothing is written for the field. */
export function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  return Array.isArray(value) && value.length === 0;
}

/** An unquoted `[[A]]` as YAML reads it (a one-item list holding a one-item list of text), as text. */
function nestedLink(value: unknown): string | null {
  return Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1
    && typeof value[0][0] === 'string' ? `[[${value[0][0]}]]` : null;
}

/**
 * A field's value as it is compared: nothing (absent, null, empty text, an empty list) is one
 * value; a list keeps its items apart and in order, so `['a, b']` is not `['a', 'b']`; a number or a
 * yes/no is its text, as a chip holds it; a link is the same quoted or not.
 */
function comparable(value: unknown): string {
  const one = (item: unknown): unknown => nestedLink(item) ?? (item !== null && typeof item === 'object' ? item : item === null || item === undefined ? '' : String(item));
  const whole = nestedLink(value);
  if (whole !== null) return JSON.stringify(whole);
  if (Array.isArray(value)) return value.length === 0 ? '""' : JSON.stringify(value.map(one));
  return JSON.stringify(one(value));
}

/** Whether two field values are the same value, as `comparable` reads them. */
export function sameFieldValue(a: unknown, b: unknown): boolean {
  return comparable(a) === comparable(b);
}
