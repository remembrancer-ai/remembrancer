// src/global-fields/link-text.ts
//
// A link as the text of it, and a text as the link it is, for a change of a field's type (#1108).

import { coerceValue, type CoercionResult } from '../validation/coerce.js';

const ONE_LINK = /^\[\[[^[\]|\r\n]+(?:\|[^\]\r\n]*)?\]\]$/;

/** The value of a link field has no brackets, and needs them in a text to stay a link. */
export function linkAsText(link: string): string {
  return link.includes('[[') ? link : `[[${link.trim()}]]`;
}

/** One link, or the bare name of a node, is a link. A text that has more in it than a link is not. */
export function textAsLink(text: string): CoercionResult {
  const trimmed = text.trim();
  if (!ONE_LINK.test(trimmed) && /\[\[|\]\]|[\r\n]/.test(trimmed)) {
    return { ok: false, reason: `"${text}" is more than one link`, from_type: 'string', to_type: 'reference' };
  }
  return coerceValue(trimmed, 'reference');
}
