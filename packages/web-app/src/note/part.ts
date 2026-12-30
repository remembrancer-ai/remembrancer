import { markdownLanguage } from '@codemirror/lang-markdown';
import { commentsOf, isWithin } from './comments.js';
import { headingNamed, outlineOf } from './outline.js';

/** The block that has `^id` at its end or below it, without the id: a list item with what is under it, a paragraph, code, a table, a quote. */
function blockOf(text: string, id: string): string | null {
  const tree = markdownLanguage.parser.parse(text);
  for (const mark of text.matchAll(new RegExp(`(?:^|[ \\t])\\^${id}[ \\t]*$`, 'gim'))) {
    const line = text.lastIndexOf('\n', mark.index - 1) + 1, alone = /^[\s>]*$/.test(text.slice(line, mark.index));
    let block = tree.resolveInner(text.indexOf('^', mark.index) + 1, 1);
    while (block.parent && !block.type.is('Block')) block = block.parent;
    if (/Code/.test(block.name)) continue;
    // On its own it is a paragraph, and says the name of what is before it.
    if (alone && block.from >= line) {
      const before = block.prevSibling;
      if (!before?.type.is('Block')) return null;
      block = before;
    }
    // An item's own text stands for the item, and what is quoted for the quote.
    while (block.parent && (block.parent.name === 'Blockquote' || (block.parent.name === 'ListItem' && !block.prevSibling?.type.is('Block')))) block = block.parent;
    // The parser counts a nested item from before its indent. In code by indent, the indent is what makes it code.
    const start = text.lastIndexOf('\n', block.from - 1) + 1, from = block.name === 'CodeBlock' ? start : block.from + /^[ \t]*/.exec(text.slice(block.from, block.to))![0].length;
    const written = mark.index >= from && mark.index < block.to ? text.slice(from, mark.index) + text.slice(mark.index + mark[0].length, block.to) : text.slice(from, block.to);
    // Its other lines stand as far to the right as it does.
    return written.replace(new RegExp(`\\n[ \\t>]{0,${from - start}}`, 'g'), '\n').trimEnd();
  }
  return null;
}

/** The lines of a text like `[1]: address`, which say where its links written `[page][1]` go. */
function addressesIn(text: string): string {
  if (!text.includes(']:')) return '';
  const tree = markdownLanguage.parser.parse(text), hidden = commentsOf(text, tree), found: string[] = [];
  tree.iterate({ enter: ({ name, from, to }) => {
    // Not a footnote of one word, which reads the same to the parser.
    if (name !== 'LinkReference' || text[from + 1] === '^' || isWithin(hidden, from)) return;
    // One in a quote or a list counts for the whole text too. On one line, without the marks of the quote.
    found.push(text.slice(from, to).replace(/\s*\n[\s>]*/g, ' '));
  } });
  return found.join('\n');
}

/** The part of a text that an embed names after the `#`: a heading with what is under it, or a block (`^id`). All of it for none; null for one that isn't there. With the addresses its links may need. */
export function partOf(text: string, part: string): string | null {
  if (part === '') return text;
  const written = writtenPart(text, part), addresses = written === null ? '' : addressesIn(text);
  // Before it, in their order: of two with one name the first counts.
  return addresses === '' ? written : `${addresses}\n\n${written}`;
}

function writtenPart(text: string, part: string): string | null {
  const block = /(?:^|#)\^([\w-]+)$/.exec(part)?.[1];
  if (block !== undefined) return blockOf(text, block);
  const headings = outlineOf(text), at = headingNamed(headings, part), named = headings[at];
  if (!named) return null;
  const next = headings.slice(at + 1).find(({ level }) => level <= named.level);
  return text.split('\n').slice(named.line - 1, next ? next.line - 1 : undefined).join('\n').trimEnd();
}
