import { Tag, tags } from '@lezer/highlight';
import type { MarkdownConfig } from '@lezer/markdown';

/** `==text==`, which Markdown itself doesn't have. */
export const highlighted = Tag.define();

const EQUALS = 61, around = { resolve: 'Highlight', mark: 'HighlightMark' };
const isSpace = (text: string): boolean => /^\s?$/.test(text);

/** Read as `~~` is: nothing after the first `==` or before the last is a space, so `a == b` is only text. The
 *  reading view has the same rule (`highlights` in @vault/chat-ui). */
export const highlights: MarkdownConfig = {
  defineNodes: [{ name: 'Highlight', style: { 'Highlight/...': highlighted } }, { name: 'HighlightMark', style: tags.processingInstruction }],
  parseInline: [{
    name: 'Highlight', after: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS || cx.slice(pos - 1, pos) === '=') return -1;
      return cx.addDelimiter(around, pos, pos + 2, !isSpace(cx.slice(pos + 2, pos + 3)), !isSpace(cx.slice(pos - 1, pos)));
    },
  }],
};
