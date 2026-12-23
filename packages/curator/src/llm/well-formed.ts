/**
 * The text with each half of a split character replaced: a text cut to a length can end in the middle of
 * an emoji, and a provider refuses a whole request, or a whole batch, that holds one.
 */
export function wellFormed(text: string): string {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}
