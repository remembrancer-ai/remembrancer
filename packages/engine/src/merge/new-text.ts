import { createHash } from 'node:crypto';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { List, ListItem, Root, RootContent } from 'mdast';
import { normalizeBody } from '../duplicates/text.js';

/**
 * What one note's text has that another's does not (#985), for a merge of two near copies.
 *
 * Texts are compared block by block: a heading, a paragraph, an item of a bulleted list with all that
 * is under it, a numbered list (its order says something), a table, a code block, a quote, and a formula, comment or HTML element with all it
 * holds. A block is never cut, and any difference makes it new, however small.
 *
 * A block is held only where it says the same: "Yes." under "Paid" is not the "Yes." under
 * "Approved". So it is compared with the headings above it, and with the line that leads up to it
 * ("Absent:", or a line all in bold). The note's own title is left out of that, since the merge
 * makes the two notes one. A block that is there twice is held only by two.
 */

/** The heading a merged note's text goes under in the kept note. */
export const MERGED_HEADING = 'Merged from';

interface Block {
  kind: 'heading' | 'rule' | 'other';
  /** As written: whole lines. */
  text: string;
  /** What is compared: a hash of its words and of the key of `under`, so of all it stands under. */
  key: string;
  /** The heading or leading line right above it, which has its own in turn. Not the note's title. */
  under: Block | null;
  /** The list an item is of, to write items of one list together. */
  list?: List;
}

/** What to add. `lines` leaves out empty lines, and headings that are only there to say where a block stood. */
export interface NewText { text: string; lines: number; whole: boolean }

const markdown = unified().use(remarkParse).use(remarkGfm);
/** A line of its own that names the block before it, for links to that block. */
const BLOCK_ID = /^\^[A-Za-z0-9-]+$/;
const VOID_TAG = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

/** What begins in a block without ending there, or ends without having begun: a count for each kind of mark. */
function openIn(node: RootContent, text: string): Map<string, number> {
  const open = new Map<string, number>();
  if (node.type === 'code') return open;
  const read = text.replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, '');
  for (const mark of ['$$', '%%']) if (read.split(mark).length % 2 === 0) open.set(mark, 1);
  const comments = read.split('<!--').length - read.split('-->').length;
  if (comments !== 0) open.set('<!--', comments);
  for (const [, close, name, rest] of read.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-z][a-z0-9-]*)((?:\s[^<>]*|\/)?)>/gi)) {
    if (rest!.endsWith('/') || VOID_TAG.test(name!)) continue;
    const tag = name!.toLowerCase();
    open.set(tag, (open.get(tag) ?? 0) + (close ? -1 : 1));
  }
  return open;
}

/** The block, from `at` on, where all that begins in the first of them has ended; null when it never does. */
function endOf(nodes: readonly RootContent[], at: number, written: (node: RootContent) => string): number | null {
  const open = new Map<string, number>();
  for (let end = at; end < nodes.length; end++) {
    for (const [mark, count] of openIn(nodes[end]!, written(nodes[end]!))) {
      const now = (open.get(mark) ?? 0) + count;
      // These two are written the same at either end.
      const still = mark === '$$' || mark === '%%' ? now % 2 : now;
      if (still === 0) open.delete(mark); else open.set(mark, still);
    }
    if (open.size === 0) return end;
  }
  return null;
}

/** A text's blocks in order, and whether something in it begins and never ends. */
function blocksOf(body: string): { blocks: Block[]; unclosed: boolean } {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const nodes = (markdown.parse(lines.join('\n')) as Root).children;
  const written = (from: RootContent | ListItem, to: RootContent | ListItem = from): string =>
    lines.slice(from.position!.start.line - 1, to.position!.end.line).join('\n');
  const isMerged = (node: RootContent): boolean => node.type === 'heading' && node.depth === 2 && written(node).startsWith(`## ${MERGED_HEADING} `);
  const blocks: Block[] = [];
  let unclosed = false;
  let headings: Array<{ depth: number; block: Block }> = [];
  let lead: { block: Block; next: boolean } | null = null;

  /** A note's title: the first level's only heading, where it opens the text or what an earlier merge added. */
  const titles = new Set<RootContent>();
  let from = 0;
  for (let at = 0; at <= nodes.length; at++) {
    if (at < nodes.length && !isMerged(nodes[at]!)) continue;
    const firsts = nodes.slice(from, at).filter((node) => node.type === 'heading' && node.depth === 1);
    if (firsts.length === 1 && firsts[0] === nodes[from]) titles.add(firsts[0]!);
    from = at + 1;
  }

  const add = (kind: Block['kind'], text: string, words = normalizeBody(text), list?: List): Block => {
    const under = lead?.block ?? headings.at(-1)?.block ?? null;
    const key = createHash('sha256').update(JSON.stringify([under?.key ?? '', kind, words])).digest('base64');
    const block: Block = { kind, text, key, under, ...(list ? { list } : {}) };
    blocks.push(block);
    return block;
  };

  for (let at = 0; at < nodes.length; at++) {
    const node = nodes[at]!;
    // What begins here may end some blocks on. After something that never ends, blocks are read one by one.
    const closes: number | null = unclosed ? at : endOf(nodes, at, written);
    if (closes === null) unclosed = true;
    let end = closes ?? at;
    if (node.type === 'heading' && end === at) {
      lead = null;
      if (isMerged(node)) headings = [];
      else headings = headings.filter(({ depth }) => depth < node.depth);
      const block = add('heading', written(node));
      if (!titles.has(node) && !isMerged(node)) headings.push({ depth: node.depth, block });
      continue;
    }
    const next = nodes[end + 1];
    if (next !== undefined && BLOCK_ID.test(written(next).trim())) end++;

    if (end > at) add('other', written(node, nodes[end]!));
    else if (node.type === 'thematicBreak') { lead = null; add('rule', written(node)); }
    else if (node.type === 'list' && !node.ordered) for (const item of node.children) add('other', written(item), itemWords(written(item)), node);
    else if (node.type === 'paragraph') {
      const bold = node.children.length === 1 && node.children[0]!.type === 'strong';
      if (bold) lead = null;
      const block = add('other', written(node));
      if (bold || /:[*_]*\s*$/.test(block.text)) { lead = { block, next: !bold }; at = end; continue; }
    } else add('other', written(node));
    if (lead?.next) lead = null;
    at = end;
  }
  return { blocks, unclosed };
}

/** An item without its bullet, and with what is under it moved left by as much. */
function itemWords(text: string): string {
  const [marker] = /^[ \t]*[-*+][ \t]*/.exec(text) ?? [''];
  const [first = '', ...rest] = text.slice(marker.length).split('\n');
  const indent = new RegExp(`^[ \\t]{0,${marker.length}}`);
  return `- ${normalizeBody([first, ...rest.map((line) => line.replace(indent, ''))].join('\n'))}`;
}

const filled = (text: string): number => text.split('\n').filter((line) => line.trim() !== '').length;

/** What `body` has that `held` does not, in its order; null when that is nothing. */
export function newText(held: string, body: string): NewText | null {
  const whole: NewText = { text: body.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, ''), lines: filled(body), whole: true };
  if (normalizeBody(body) === '' || normalizeBody(body) === normalizeBody(held)) return null;
  const left = new Map<string, number>();
  for (const { key } of blocksOf(held).blocks) left.set(key, (left.get(key) ?? 0) + 1);
  const { blocks, unclosed } = blocksOf(body);
  const shared = blocks.some(({ kind, key }) => kind !== 'rule' && left.has(key));

  // A line across the page says nothing by itself, and a heading nothing by being there twice.
  const fresh = blocks.filter(({ kind, key }) => {
    if (kind === 'rule') return false;
    const more = left.get(key) ?? 0;
    if (kind !== 'heading') left.set(key, more - 1);
    return more <= 0;
  });
  if (fresh.length === 0) return null;
  // Nothing in common, or a part would be read as something else: the text goes in as it is written.
  if (!shared || unclosed) return whole;

  let text = '';
  const there = new Set<Block>();
  let last: Block | null = null;
  const write = (block: Block): void => {
    const together = last?.list !== undefined && last.list === block.list && block.list?.spread !== true;
    text += `${text === '' ? '' : together ? '\n' : '\n\n'}${block.text.replace(/\s+$/, '')}`;
    last = block;
    there.add(block);
  };
  for (const block of fresh) {
    // The headings and leading lines it stands under, outermost first, unless they were just written.
    const above: Block[] = [];
    for (let one = block.under; one !== null && !there.has(one); one = one.under) above.unshift(one);
    for (const one of above) write(one);
    write(block);
  }
  return { text, lines: fresh.reduce((sum, block) => sum + filled(block.text), 0), whole: false };
}
