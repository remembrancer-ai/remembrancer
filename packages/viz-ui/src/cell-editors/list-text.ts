/**
 * A list as one line of text, and that text as a list again (#1077). The text is only how the list is
 * edited: it is never the value, or a list's items would be saved as one.
 */
const asText = (item: unknown): string =>
  (typeof item === "object" && item !== null ? JSON.stringify(item) : String(item)).replace(/\s+/g, " ").trim();

/** A list's items, without the empty ones; one value alone is a list of itself. */
export const itemsOf = (value: unknown): unknown[] =>
  (Array.isArray(value) ? value : [value]).filter((item) => item != null && item !== "");

/** The items, with a comma between them. */
export function listText(value: unknown): string {
  return itemsOf(value).map(asText).join(", ");
}

/**
 * The items a text names, a comma between them. One the list `had` stays the item it was: a comma of
 * its own doesn't part it, and a number stays a number.
 */
export function listFrom(text: string, had: unknown): unknown[] {
  const known = itemsOf(had).map((item) => ({ item, text: asText(item) })).sort((a, b) => b.text.length - a.text.length);
  const items: unknown[] = [];
  let rest = text.trim();
  while (rest !== "") {
    const kept = known.find((k) => rest.startsWith(k.text) && /^\s*(,|$)/.test(rest.slice(k.text.length)));
    const comma = rest.indexOf(",");
    const end = kept ? kept.text.length : comma === -1 ? rest.length : comma;
    const word = rest.slice(0, end).trim();
    if (word !== "") items.push(kept ? kept.item : word);
    rest = rest.slice(end).replace(/^\s*,/, "").trim();
  }
  return items;
}
