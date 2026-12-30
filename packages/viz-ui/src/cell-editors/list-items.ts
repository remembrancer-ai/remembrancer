/** What a list's items are, for every editor of one: a cell's, and the box in the form for a node or a task. */

/** A list's items, without the empty ones; one value alone is a list of itself. */
export const itemsOf = (value: unknown): unknown[] =>
  (Array.isArray(value) ? value : [value]).filter((item) => item != null && item !== "");

/** An item as it is shown, on one line. */
export const itemText = (item: unknown): string =>
  (typeof item === "object" && item !== null ? JSON.stringify(item) : String(item)).replace(/\s+/g, " ").trim();

/** How a typed word is kept: trimmed, and a tag without its `#`, as Obsidian's own tags property holds it.
 *  In any other list a `#` is part of the word (an issue's number, say) and stays. */
export const wordFor = (field: string) => (text: string): string =>
  field === "tags" ? text.trim().replace(/^#/, "") : text.trim();

/** The items with what was typed added, several with commas between. One that is there already isn't added again. */
export function withWords<T>(items: readonly T[], typed: string, clean: (text: string) => string): Array<T | string> {
  const next: Array<T | string> = [...items];
  for (const word of typed.split(",").map(clean)) {
    if (word !== "" && !next.some((item) => itemText(item) === itemText(word))) next.push(word);
  }
  return next;
}
