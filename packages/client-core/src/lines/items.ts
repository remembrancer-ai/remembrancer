import { countColumn, type Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';

/**
 * The items of the lists in a Markdown text, read from its syntax tree (`@lezer/markdown`), so an item is under
 * another here when it is drawn under it too. Shared by the web app's list keys and by both editors where a line
 * becomes a node (typed-line.ts).
 */

/** An item as it stands in the text. */
export interface Item {
  node: SyntaxNode;
  /** Where its bullet or number starts. The node can start at the spaces before it. */
  at: number;
  /** Its lines, with all that is under it. */
  first: number;
  last: number;
  /** How many quotes it is in: their marks come before its indent on each line. */
  quotes: number;
  /** Those marks on its first line. */
  quote: string;
  indent: string;
  /** `-`, `*` or `+`; for a number, what comes after it: `.` or `)`. */
  mark: string;
  /** The bullet, or the number with what comes after it, as it is written: `01.` */
  written: string;
  /** Between that and its text. */
  space: string;
  number: number | null;
  /** The column its text starts in, counted without the quotes. */
  column: number;
  /** It starts on the line of the item it is under, as in `- - text`: that line is not its own to move or rewrite. */
  inline: boolean;
}

/** How wide an indent is after what stands before it, which moves the stops of its tabs. */
export const wide = (before: string, indent: string): number => countColumn(before + indent, 4) - countColumn(before, 4);

/** A list item's first line: its indent, its bullet or number, and the space after that. */
export const ITEM_LINE = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]*)/;

/** The column an item's text starts in: `mark` is its indent and bullet or number, `space` what follows. */
export function textColumn(quote: string, mark: string, space: string, empty: boolean): number {
  const at = wide(quote, mark), text = wide(quote, mark + space);
  // Four spaces after the mark are code, and one alone is its own.
  return empty || text - at > 4 ? at + 1 : Math.max(text, at + 1);
}

/** The marks of the outer quotes a line starts with. */
export const quoteOf = (text: string, quotes: number): string => (quotes === 0 ? '' : new RegExp(`^(?:[ \\t]*>[ ]?){${quotes}}`).exec(text)?.[0] ?? '');

export class ListReader {
  constructor(readonly doc: Text, readonly tree: Tree) {}

  text(line: number): string { return this.doc.line(line).text; }
  /** The marks of the quotes an item is in, as they are on this line. */
  quoteOf(line: number, { quotes }: Item): string { return quoteOf(this.text(line), quotes); }
  isEmpty(line: number): boolean { return /^[\s>]*$/.test(this.text(line)); }
  /** Nothing on it but the marks of these quotes. A `>` past them is text, or a quote in the item. */
  protected isBlank(line: number, quotes: number): boolean { const text = this.text(line); return text.slice(quoteOf(text, quotes).length).trim() === ''; }

  read(node: SyntaxNode): Item | null {
    const { doc } = this;
    const first = doc.lineAt(node.from);
    let quotes = 0;
    for (let up = node.parent; up; up = up.parent) if (up.name === 'Blockquote') quotes++;
    let last = doc.lineAt(node.to).number;
    while (last > first.number && this.isBlank(last, quotes)) last--;
    const quote = quoteOf(first.text, quotes);
    const start = node.from - first.from;
    const before = first.text.slice(quote.length, Math.max(start, quote.length));
    const inline = /\S/.test(before);
    const found = ITEM_LINE.exec(first.text.slice(quote.length + before.length));
    // A quote that starts on an item's line can't be told from its text here.
    if (!found || (quotes > 0 && quote === '')) return null;
    const [written, space0, bullet, number, after, space] = found as unknown as [string, string, string?, string?, string?, string?];
    // Below it, what is on its line before it is blank.
    const indent = before.replace(/[^\t]/g, ' ') + space0, all = indent + written.slice(space0.length);
    const empty = quote.length + before.length + written.length === first.text.length;
    const column = textColumn(quote, all.slice(0, all.length - space!.length), space!, empty);
    // More than four spaces after the mark are code, and none is an empty item without one.
    const gap = empty || space!.length === 0 || wide(quote, all) - wide(quote, all.slice(0, all.length - space!.length)) > 4 ? ' ' : space!;
    return { node, at: first.from + quote.length + before.length + space0.length, first: first.number, last, quotes, quote, indent, mark: bullet ?? after!, written: (bullet ?? `${number}${after}`), space: gap, number: number === undefined ? null : Number(number), column, inline };
  }

  /** The item a line is in. In `- - text`, the outer one. */
  at(line: number): Item | null {
    const { from, text } = this.doc.line(line);
    const start = /^[\s>]*/.exec(text)![0].length;
    let node: SyntaxNode | null = this.tree.resolveInner(from + start, 1);
    while (node && node.name !== 'ListItem') node = node.parent;
    for (let up = node?.parent; node && up; up = up.parent) {
      if (up.name === 'ListItem' && this.doc.lineAt(up.from).number === this.doc.lineAt(node.from).number) node = up;
    }
    return node && this.read(node);
  }

  /** The innermost item a line is in. In `- - text`, the inner one. */
  within(line: number): Item | null {
    let item = this.at(line);
    while (item?.first === line) {
      const inner = this.items(item.node.getChild('BulletList') ?? item.node.getChild('OrderedList'))[0];
      if (inner?.first !== line) break;
      item = inner;
    }
    return item;
  }

  items(list: SyntaxNode | null | undefined): Item[] { return list ? list.getChildren('ListItem').flatMap((node) => this.read(node) ?? []) : []; }
}
