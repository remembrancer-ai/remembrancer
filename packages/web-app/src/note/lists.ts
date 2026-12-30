import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown';
import { ChangeSet, EditorSelection, type ChangeSpec, type EditorState, type Line, type SelectionRange, type StateEffect } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import { ITEM_LINE, ListReader, quoteOf, textColumn, wide, type Item } from '@vault/client-core/lines';
import { difference } from './commands.js';
import { closeFolds, foldedLines, foldsOf, isFolded } from './folds.js';

/**
 * The keys of a list (#989), as in Outliner. An item moves with everything under it, and no other item gets
 * another parent. The list is read from the Markdown itself, so an item is under another here when it is drawn
 * under it too.
 *
 * Only what moves is rewritten: its indent, its bullet or number when it joins another list, and the
 * numbers it leaves behind or pushes on, in a list that counts up. A list numbered any other way keeps its numbers.
 */

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree['topNode'];
const isList = (node: SyntaxNode | null): node is SyntaxNode => node?.name === 'BulletList' || node?.name === 'OrderedList';

export type { Item };

/** One move: new text for some lines, and lines that go below another. */
interface Move {
  texts: Map<number, string>;
  /** The items that move, and the one they are under after it; null on the first level. */
  under: Item | null;
  items: readonly Item[];
  /** Lines `first` to `last` go below line `after`. `gap`: past others of their list, so the empty lines after them stay between items. */
  lines?: { first: number; last: number; after: number; gap?: boolean };
}

/** What a line of code says before its first letter: the space past `column`, where the code starts. A tab cut there is spaces. */
function codeSpace(before: string, space: string, column: number): string {
  let at = 0;
  while (at < space.length && wide(before, space.slice(0, at)) < column) at++;
  return ' '.repeat(Math.max(0, wide(before, space.slice(0, at)) - column)) + space.slice(at);
}

/** A line of code or HTML in an item: the item it is right under, and how far past that item's text it starts, or the line of its fence, which says. */
interface Code { inner: Item; from: number | { fence: number } }

export class Lists extends ListReader {
  /** `exact`: what is under an item moves just as far as its text does, tabs or not. That is always right, and changes more than is mostly needed. */
  constructor(readonly state: EditorState, private readonly exact = false, tree?: Tree) { super(state.doc, tree ?? ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)); }

  /** Where the text of a line in a list starts: after its bullet or number and its box, or after the indent of a further line. Null outside lists. */
  textStart(line: number): number | null {
    const item = this.within(line);
    if (!item) return null;
    const { from, text } = this.state.doc.line(line);
    if (item.first === line) {
      const mark = item.at - from + item.written.length, after = text.slice(mark);
      const space = /^[ \t]*/.exec(after)![0], gap = space.length < after.length && space.length > item.space.length ? item.space.length : space.length;
      return from + mark + gap + (/^\[[ xX]\](?:[ \t]+|$)/.exec(after.slice(gap))?.[0].length ?? 0);
    }
    return this.indentEnd(line, item);
  }

  /** Where the indent of a further line of an item ends. Of code, only the item's: the rest is what it says. */
  indentEnd(line: number, item: Item): number {
    const { from, text } = this.state.doc.line(line), quote = quoteOf(text, item.quotes), space = /^[ \t]*/.exec(text.slice(quote.length))![0];
    let own = 0;
    while (own < space.length && wide(quote, space.slice(0, own)) < item.column) own++;
    return from + quote.length + own;
  }

  /** The item an empty line is indented into, as Shift+Enter leaves one: what is typed on it is a further line of that item. */
  under(line: number): Item | null {
    let above = line - 1;
    while (above > 0 && this.isEmpty(above)) above--;
    for (let node = above > 0 ? this.within(above)?.node ?? null : null; node; node = node.parent) {
      const item = node.name === 'ListItem' ? this.read(node) : null;
      if (!item) continue;
      const quote = this.quoteOf(line, item), space = this.text(line).slice(quote.length);
      if (this.isOpen(item, above, line) && /^[ \t]+$/.test(space) && wide(quote, space) >= item.column) return item;
      // Right below a text, one that is less far in goes on that text all the same.
      if (above === line - 1) return null;
    }
    return null;
  }

  /** Whether nothing between these lines, all of it empty, ends the item: a line outside its quote does, one of another quote may, and any at all when it has no text yet. */
  private isOpen(item: Item, above: number, line: number): boolean {
    if (above < line - 1 && above === item.first && this.state.sliceDoc(item.at + item.written.length, this.state.doc.line(above).to).trim() === '') return false;
    for (let n = above + 1; n <= line; n++) if ((item.quotes > 0 && this.quoteOf(n, item) === '') || !this.isBlank(n, item.quotes)) return false;
    return true;
  }

  /** Where the cursor goes at the start of a line in a list: at its text, or where that will be. Null outside lists. */
  start(line: number): number | null {
    const under = this.isEmpty(line) ? this.under(line) : null;
    return under ? this.indentEnd(line, under) : this.textStart(line);
  }

  /** How deep a line is in its lists, 0 for the outer one, also an empty line between items. Null outside lists. */
  level(line: number): number | null {
    let level = -1;
    for (let node: SyntaxNode | null = this.isEmpty(line) ? this.tree.resolveInner(this.state.doc.line(line).to, 1) : this.at(line)?.node ?? null; node; node = node.parent) if (isList(node)) level++;
    return level < 0 ? null : level;
  }

  /** The last line of its own text, before the items under it. */
  ownLast(item: Item): number {
    const [bullets, numbers] = [item.node.getChild('BulletList'), item.node.getChild('OrderedList')];
    const child = bullets && numbers ? (bullets.from < numbers.from ? bullets : numbers) : bullets ?? numbers;
    let last = child ? Math.max(item.first, this.state.doc.lineAt(child.from).number - 1) : item.last;
    while (last > item.first && this.isEmpty(last)) last--;
    return last;
  }

  parent(item: Item): Item | null { const up = item.node.parent?.parent; return up?.name === 'ListItem' ? this.read(up) : null; }

  siblings(item: Item): Item[] { return this.items(item.node.parent); }

  /** The items of the list an item ends with, where one more can be added; none when other text comes after its lists. */
  tail(item: Item): Item[] { return isList(item.node.lastChild) ? this.items(item.node.lastChild) : []; }
  /** The items of its first list. */
  head(item: Item): Item[] {
    const [bullets, numbers] = [item.node.getChild('BulletList'), item.node.getChild('OrderedList')];
    return this.items(bullets && numbers ? (bullets.from < numbers.from ? bullets : numbers) : bullets ?? numbers);
  }

  /** The item above on the same level, also when it is the last of a list of another kind. */
  above(item: Item): Item | null {
    const list = this.siblings(item);
    const at = list.findIndex((one) => one.first === item.first);
    if (at > 0) return list[at - 1]!;
    const before = item.node.parent!.prevSibling;
    return isList(before) ? this.items(before).at(-1) ?? null : null;
  }

  below(item: Item): Item | null { const list = this.siblings(item); return list[list.findIndex((one) => one.first === item.first) + 1] ?? null; }

  /** What one level is indented by: as this list does it, else as the text's first list with levels does. */
  private step(item: Item): string | null {
    let top = item.node.parent!;
    for (let up: SyntaxNode | null = top; up; up = up.parent) if (isList(up)) top = up;
    const first = (root: SyntaxNode): string | null => {
      let found: string | null = null;
      root.cursor().iterate((ref) => {
        if (found !== null) return false;
        if (ref.name !== 'ListItem') return undefined;
        const inner = this.read(ref.node), outer = inner && this.parent(inner);
        if (inner && outer && outer.first !== inner.first && inner.indent.startsWith(outer.indent) && inner.indent !== outer.indent) found = inner.indent.slice(outer.indent.length);
        return undefined;
      });
      return found;
    };
    return first(top) ?? first(this.tree.topNode);
  }

  /** The indent an item gets right under this one: far enough in to be drawn there, and not so far that it is code. */
  indentUnder(item: Item, there: readonly Item[]): string {
    if (there[0]) return there[0].indent;
    const step = this.step(item);
    let indent = item.indent + (step ?? '');
    if (step?.includes('\t')) while (wide(item.quote, indent) < item.column) indent += '\t';
    const column = wide(item.quote, indent);
    return step !== null && column >= item.column && column < item.column + 4 ? indent : item.indent + ' '.repeat(item.column - wide(item.quote, item.indent));
  }

  /** An item's lines with another indent or mark. What is under it moves along, so it stays under it. */
  rewrite(item: Item, to: { indent?: string; mark?: string; number?: number | null }): Map<number, string> {
    const { indent = item.indent, mark = item.mark } = to;
    const number = to.number === undefined ? item.number : to.number;
    const out = new Map<number, string>();
    const was = item.number === null ? item.mark : `${item.number}${item.mark}`;
    const now = number === null ? mark : `${number}${mark}`;
    const head = this.text(item.first);
    const { quote } = item;
    const width = wide(quote, item.indent), newWidth = wide(quote, indent);
    const written = ITEM_LINE.exec(head.slice(quote.length))!;
    const markLength = written[0].length - written[1]!.length - written[5]!.length;
    // One that stays keeps its writing too: `01.`
    const emitted = was === now ? head.slice(quote.length + item.indent.length, quote.length + item.indent.length + markLength) : now;
    out.set(item.first, quote + indent + emitted + head.slice(quote.length + item.indent.length + markLength));
    const code = this.codeIn(item);
    const rest: Array<{ line: number; quote: string; space: string; width: number; text: string }> = [];
    for (let line = item.first + 1; line <= item.last; line++) {
      const text = this.text(line), own = quoteOf(text, item.quotes);
      const blank = this.isBlank(line, item.quotes);
      if ((blank && !code.has(line)) || (item.quotes > 0 && own === '')) continue;
      const space = /^[ \t]*/.exec(text.slice(own.length))![0];
      // A line of its paragraph that was never indented is still part of it.
      if (wide(own, space) < width || (space === '' && item.indent !== '')) continue;
      rest.push({ line, quote: own, width: wide(own, space), space: space.startsWith(item.indent) ? indent + space.slice(item.indent.length) : indent + ' '.repeat(wide(own, space) - width), text: text.slice(own.length + space.length) });
    }
    // What was under its text must still reach it, and not land so far in that it is read as code: a longer
    // number moves the text to the right, and a tab is not as wide everywhere.
    const column = textColumn(quote, indent + emitted, written[5]!, quote.length + written[0].length === head.length);
    const under = rest.filter((one) => one.width > width && !code.has(one.line));
    if (under.length > 0) {
      const nearest = (): number => Math.min(...under.map((one) => wide(one.quote, one.space))) - column;
      const wasNearest = Math.min(...under.map((one) => one.width)) - item.column;
      const tab = under.every(({ space }) => space.startsWith(`${indent}\t`));
      const push = (): void => { for (const one of under) one.space = indent + (tab ? '\t' : ' ') + one.space.slice(indent.length); };
      const pull = (): boolean => { const can = under.every(({ space }) => space.length > indent.length); if (can) for (const one of under) one.space = indent + one.space.slice(indent.length + 1); return can; };
      // In `- - text` the lines below are under one or the other by how far in they are, so they move as far as the text does.
      if (!tab && this.head(item)[0]?.inline) {
        const further = column - newWidth - (item.column - width);
        for (let n = 0; n < further; n++) push();
        for (let n = further; n < 0 && pull(); n++);
      }
      if (wasNearest >= 0 && wasNearest < 4) {
        while (nearest() < 0) push();
        while (nearest() >= 4 && pull());
      }
      // Tabs after spaces are not as wide in another place. Where that would move some lines further than others,
      // all go exactly as far as the text of the item does.
      if (this.exact || new Set(under.map((one) => wide(one.quote, one.space) - one.width)).size > 1) {
        for (const one of under) one.space = indent + ' '.repeat(Math.max(0, one.width + column - item.column - wide(one.quote, indent)));
      }
    }
    // Code says all that is past where it starts, so its lines are placed one by one, below the text of their own item.
    const columnNow = (inner: Item): number => {
      if (inner.node.from === item.node.from) return column;
      const line = rest.find((one) => one.line === inner.first);
      if (inner.inline || !line) { const outer = this.parent(inner); return outer ? columnNow(outer) + inner.column - outer.column : inner.column; }
      const found = ITEM_LINE.exec(line.text)!;
      return textColumn(line.quote, line.space + found[0].slice(0, found[0].length - found[5]!.length), found[5]!, found[0].length === line.text.length);
    };
    for (const one of rest) {
      const found = code.get(one.line);
      if (!found) continue;
      const { inner, from } = found, at = columnNow(inner);
      // A fence can be a little further in than the text, and its code is as far in as the fence.
      const by = typeof from === 'number' ? null : rest.find(({ line }) => line === from.fence);
      const [cutWas, cut] = typeof from === 'number' ? [from, from] : by ? [by.width - inner.column, wide(by.quote, by.space) - at] : [0, 0];
      const written = /^[ \t]*/.exec(this.text(one.line).slice(one.quote.length))![0];
      const says = codeSpace(one.quote, written, inner.column + cutWas);
      // An empty line stays as it is where that says the same.
      if (one.text === '' && codeSpace(one.quote, written, at + cut) === says) one.space = written;
      else if (wide(one.quote, one.space) < (by ? at : at + cut) || codeSpace(one.quote, one.space, at + cut) !== says) one.space = indent + ' '.repeat(Math.max(0, at + cut - wide(one.quote, indent))) + says;
    }
    for (const { line, quote: own, space, text } of rest) out.set(line, own + space + text);
    return out;
  }

  /** The lines of code and HTML under an item, without the fences. Those in a quote of the item move as the quote does. */
  private codeIn(item: Item): Map<number, Code> {
    const found = new Map<number, Code>();
    const { doc } = this.state;
    this.tree.iterate({ from: item.node.from, to: item.node.to, enter: ({ name, node }) => {
      const fenced = name === 'FencedCode', html = name === 'HTMLBlock' || name === 'CommentBlock' || name === 'ProcessingInstructionBlock';
      if ((!fenced && !html && name !== 'CodeBlock') || node.parent?.name !== 'ListItem') return;
      const inner = this.read(node.parent);
      if (inner?.quotes !== item.quotes) return;
      const first = doc.lineAt(node.from).number, last = doc.lineAt(node.to).number;
      const ends = fenced && node.lastChild?.name === 'CodeMark' && doc.lineAt(node.lastChild.from).number > first;
      for (let line = fenced ? first + 1 : first; line <= (ends ? last - 1 : last); line++) found.set(line, { inner, from: fenced ? { fence: first } : html ? 0 : 4 });
    } });
    return found;
  }

  /** New numbers for a list, in the order given, when it counted up from its first. `left` are items that move with other changes. */
  count(list: readonly Item[], order: readonly Item[], left: ReadonlySet<number> = new Set()): Map<number, string> {
    const out = new Map<number, string>();
    const start = list[0]?.number ?? null;
    return start === null || !countsUp(list) ? out : this.renumber(order, start, left);
  }

  /** These numbers for a list, whatever it had. */
  renumber(order: readonly Item[], start: number, left: ReadonlySet<number> = new Set()): Map<number, string> {
    const out = new Map<number, string>();
    order.forEach((item, at) => { if (!left.has(item.first) && item.number !== start + at) for (const [line, text] of this.rewrite(item, { number: start + at })) out.set(line, text); });
    return out;
  }
}

const countsUp = (list: readonly Item[]): boolean => list.every(({ number }, at) => number === list[0]!.number! + at);
/** The number after the last of a list, or the same again in a list numbered `1. 1. 1.` */
const nextNumber = (list: readonly Item[]): number | null => (list.at(-1)?.number == null ? null : list.length > 1 && !countsUp(list) && list.at(-1)!.number === list.at(-2)!.number ? list.at(-1)!.number : list.at(-1)!.number! + 1);

/** Items of one list, under the item above them, as the last there. The first of a list has none above it, so the others go under that one. */
function indent(lists: Lists, items: readonly Item[]): Move | null {
  const list = lists.siblings(items[0]!);
  const above = lists.above(items[0]!) ?? items[0]!;
  const group = above === items[0] ? items.slice(1) : items;
  if (group.length === 0) return null;
  const there = lists.tail(above), joined = there.at(-1);
  const indented = lists.indentUnder(above, there);
  const same = joined ? there.length > 1 && !countsUp(there) : list.length > 1 && list.every(({ number }) => number === list[0]!.number);
  const start = joined ? nextNumber(there) : group[0]!.number === null ? null : 1;
  const moved = new Set(group.map((one) => one.first));
  const texts = lists.count(list, list.filter((one) => !moved.has(one.first)));
  group.forEach((item, at) => { for (const [line, text] of lists.rewrite(item, { indent: indented, mark: joined?.mark ?? item.mark, number: start === null ? null : start + (same ? 0 : at) })) texts.set(line, text); });
  return { texts, items: group, under: above };
}

/** Items of one list, out of the item they are under, to right below it. What followed them there stays there. */
function outdent(lists: Lists, group: readonly Item[], box?: string): Move | null {
  const parent = lists.parent(group[0]!);
  if (!parent) return null;
  const uncles = lists.siblings(parent), siblings = lists.siblings(group[0]!), last = group.at(-1)!;
  const at = uncles.findIndex((one) => one.first === parent.first), counts = countsUp(uncles);
  const moved = new Set(group.map((one) => one.first));
  const texts = lists.count(uncles, [...uncles.slice(0, at + 1), ...group, ...uncles.slice(at + 1)], new Set([...moved, parent.first]));
  for (const [line, text] of lists.count(siblings, siblings.filter((one) => !moved.has(one.first)))) texts.set(line, text);
  group.forEach((item, n) => { for (const [line, text] of lists.rewrite(item, { indent: parent.indent, mark: parent.mark, number: parent.number === null ? null : parent.number + (counts ? n + 1 : 0) })) texts.set(line, text); });
  if (box !== undefined) texts.set(last.first, `${texts.get(last.first)!.replace(/([-*+]|\d+[.)])[ \t]*(?:\[[ xX]\])?[ \t]*$/, '$1 ')}${box}`);
  return { texts, items: group, under: lists.parent(parent), ...(last.last < parent.last ? { lines: { first: group[0]!.first, last: last.last, after: parent.last, gap: lists.below(last) !== null } } : {}) };
}

/** Several items of one list, past the one below or above; at the end of it, on to the item its parent would go past. */
function shift(lists: Lists, group: readonly Item[], down: boolean): Move | null {
  const list = lists.siblings(group[0]!);
  const from = list.findIndex((one) => one.first === group[0]!.first), to = from + group.length;
  const rest = [...list.slice(0, from), ...list.slice(to)];
  const passed = down ? list[to] : list[from - 1];
  if (group.some((one) => one.inline) || passed?.inline) return null;
  if (passed) {
    const order = [...rest];
    order.splice(down ? from + 1 : from - 1, 0, ...group);
    const texts = lists.count(list, order);
    // Moving up is the same as the one above moving down.
    return { texts, items: group, under: lists.parent(group[0]!), lines: down ? { first: group[0]!.first, last: group.at(-1)!.last, after: passed.last, gap: true } : { first: passed.first, last: passed.last, after: group.at(-1)!.last, gap: true } };
  }
  const parent = lists.parent(group[0]!);
  const uncle = parent && (down ? lists.below(parent) : lists.above(parent));
  if (!uncle) return null;
  const there = down ? lists.head(uncle) : lists.tail(uncle);
  // Before the first there, or after the last. One that starts on its parent's line stays the first.
  const joined = there[0], before = down && joined !== undefined && !joined.inline;
  const indented = lists.indentUnder(uncle, there);
  const texts = lists.count(list, rest);
  const counts = countsUp(there);
  const start = joined === undefined ? 1 : joined.number === null ? null : before ? joined.number : down ? joined.number + (there.length === 1 || counts ? 1 : 0) : nextNumber(there);
  group.forEach((item, at) => {
    const number = joined === undefined && item.number === null ? null : start === null ? null : start + (counts ? at : 0);
    for (const [line, text] of lists.rewrite(item, { indent: indented, mark: joined?.mark ?? item.mark, number })) texts.set(line, text);
  });
  if (down && joined) for (const [line, text] of lists.count(there, before ? [...group, ...there] : [joined, ...group, ...there.slice(1)], new Set(group.map((one) => one.first)))) texts.set(line, text);
  return { texts, items: group, under: uncle, lines: { first: group[0]!.first, last: group.at(-1)!.last, after: before ? joined.first - 1 : down && joined ? joined.last : uncle.last } };
}

/** A move made: the text after it, and where a place in the text before it is now. `edge`: the start of a line stays there, before a new indent. */
function make(state: EditorState, { texts, lines }: Pick<Move, 'texts' | 'lines'>): { changes: ChangeSet; to: (at: number, edge?: boolean) => number; line: (line: number) => number } {
  const { doc } = state;
  const specs: ChangeSpec[] = [];
  const moves = (line: number): boolean => lines !== undefined && line >= lines.first && line <= lines.last;
  const textOf = (line: number): string => texts.get(line) ?? doc.line(line).text;
  for (const [line, text] of texts) {
    const change = moves(line) ? null : difference(doc.line(line).text, text);
    if (change) specs.push({ from: doc.line(line).from + change.from, to: doc.line(line).from + change.to, insert: change.insert });
  }
  let place = (line: number): number => line;
  if (lines) {
    const { first, last, after } = lines;
    const size = last - first + 1;
    const moved = Array.from({ length: size }, (_, at) => textOf(first + at));
    if (after > last) {
      let next = last + 1;
      while (lines.gap && next < after && /^[\s>]*$/.test(doc.line(next).text)) next++;
      const gap = next - last - 1;
      specs.push({ from: doc.line(first).from, to: doc.line(next).from },
        { from: doc.line(after).to, insert: state.lineBreak + [...Array.from({ length: gap }, (_, at) => doc.line(last + 1 + at).text), ...moved].join(state.lineBreak) });
      const past = after - next + 1;
      place = (line) => (line < first || line > after ? line : line <= last ? line + past + gap : line < next ? line - size + past : line - size - gap);
    } else {
      const all = moved.join(state.lineBreak);
      specs.push({ from: doc.line(first - 1).to, to: doc.line(last).to }, after === 0 ? { from: 0, insert: all + state.lineBreak } : { from: doc.line(after).to, insert: state.lineBreak + all });
      place = (line) => (line <= after || line > last ? line : line >= first ? line - first + after + 1 : line + size);
    }
  }
  const changes = state.changes(specs);
  const now = changes.apply(doc);
  return { changes, line: place, to: (at, edge = false) => {
    const line = doc.lineAt(at), column = at - line.from;
    const change = difference(line.text, textOf(line.number));
    const moved = !change || column < change.from || (edge && column === 0) ? column : column >= change.to ? column + change.insert.length - (change.to - change.from) : change.from + change.insert.length;
    return now.line(place(line.number)).from + moved;
  } };
}

/** A selection after a move. Its ends stay with the lines of text in it: an empty line beside them, or the
 *  start of the line below, belongs to what is there after the move. */
function follow({ doc }: EditorState, range: SelectionRange, to: (at: number, edge?: boolean) => number, length: number): SelectionRange {
  if (range.empty) return EditorSelection.cursor(to(range.head));
  let first = doc.lineAt(range.from), last = doc.lineAt(range.to);
  const isText = (line: Line): boolean => /[^\s>]/.test(line.text);
  while (last.number > first.number && (range.to === last.from || !isText(last))) last = doc.line(last.number - 1);
  while (first.number < last.number && !isText(first)) first = doc.line(first.number + 1);
  const from = to(Math.max(range.from, first.from), true);
  const end = range.to > last.to ? Math.min(to(last.to) + 1, length) : to(range.to);
  return range.anchor <= range.head ? EditorSelection.range(from, end) : EditorSelection.range(end, from);
}

/** The lines each selection touches. One that ends before a line's first character doesn't touch it. */
function touched(state: EditorState): number[] {
  const found = new Set<number>();
  for (const { from, to, empty } of state.selection.ranges) {
    const end = state.doc.lineAt(to);
    const last = !empty && to === end.from ? end.number - 1 : end.number;
    for (let line = state.doc.lineAt(from).number; line <= last; line++) found.add(line);
  }
  return [...found];
}

/** The items selected, without those under another of them; null where something else is selected, or code in an item. */
function selected(lists: Lists): Item[] | null {
  for (let node: SyntaxNode | null = lists.tree.resolveInner(lists.state.selection.main.head, -1); node; node = node.parent) if (node.name === 'FencedCode' || node.name === 'CodeBlock') return null;
  const found = new Map<number, Item>();
  for (const line of touched(lists.state)) {
    if (lists.isEmpty(line)) continue;
    const item = lists.at(line);
    if (!item) return null;
    found.set(item.first, item);
  }
  const items = [...found.values()].sort((a, b) => a.first - b.first);
  let end = 0;
  const tops = items.filter((item) => { if (item.last <= end) return false; end = item.last; return true; });
  return tops.length === 0 ? null : tops;
}

/** The parts a text is made of. A move changes none of them. */
const PARTS = new Set(['ListItem', 'Paragraph', 'Task', 'Blockquote', 'FencedCode', 'CodeBlock', 'Table', 'HTMLBlock', 'CommentBlock', 'HorizontalRule', 'ATXHeading1', 'ATXHeading2', 'ATXHeading3', 'SetextHeading1', 'SetextHeading2']);
/** How many of each there are. `besides`: not the text of the item the cursor is in, an empty one that gets another box or none. */
function partsOf({ tree, state }: Lists, besides: boolean): string {
  const own = besides ? state.doc.lineAt(state.selection.main.head) : null;
  const counted = new Map<string, number>();
  tree.iterate({ enter: ({ name, from }) => { if (PARTS.has(name) && !(own && (name === 'Paragraph' || name === 'Task') && from >= own.from && from <= own.to)) counted.set(name, (counted.get(name) ?? 0) + 1); } });
  return [...counted].sort().join();
}

/** Each item by its line, with the item it is under. A line can start several: `- - text` starts `4.0` and, under it, `4.1`. */
function parentsOf({ tree, state }: Lists, lineNow = (line: number): number => line): { parents: Map<string, string | null>; nameOf: (node: SyntaxNode) => string } {
  const parents = new Map<string, string | null>(), names = new Map<number, string>(), open: Array<{ name: string; line: number; at: number }> = [];
  tree.iterate({
    enter: (ref) => {
      if (ref.name !== 'ListItem') return;
      const line = state.doc.lineAt(ref.from).number, up = open.at(-1);
      const at = up?.line === line ? up.at + 1 : 0, name = `${lineNow(line)}.${at}`;
      parents.set(name, up?.name ?? null);
      names.set(ref.from, name);
      open.push({ name, line, at });
    },
    leave: (ref) => { if (ref.name === 'ListItem') open.pop(); },
  });
  return { parents, nameOf: (node) => names.get(node.from)! };
}

/** Whether the text after a move is what was meant: the items moved are under the one named, all others where they were, and nothing is read as something else. */
function asMeant(before: Lists, after: Lists, { items, under }: Move, lineNow: (line: number) => number, isEmpty: boolean): boolean {
  // A text too long to read in time is not held up by this.
  if (before.tree.length < before.state.doc.length || after.tree.length < after.state.doc.length) return true;
  if (partsOf(before, isEmpty) !== partsOf(after, isEmpty)) return false;
  const { parents, nameOf } = parentsOf(before, lineNow), now = parentsOf(after).parents;
  for (const item of items) parents.set(nameOf(item.node), under && nameOf(under.node));
  return parents.size === now.size && [...parents].every(([name, parent]) => now.get(name) === parent);
}

/**
 * The lists a move is about, each by the line of one of its items, where their items are not all indented alike. Those
 * can be of one list as they stand, and of two once their order changes: one is then far enough in to be under the other.
 */
function unevenLists(lists: Lists, item: Item): number[] {
  const parent = lists.parent(item), above = lists.above(item);
  const near = [parent && lists.above(parent), parent && lists.below(parent)];
  return [lists.siblings(item), parent ? lists.siblings(parent) : [], above ? lists.tail(above) : [], ...near.flatMap((one) => (one ? [lists.head(one), lists.tail(one)] : []))]
    .filter((list) => list.some((one) => one.indent !== list[0]!.indent)).map((list) => list.at(-1)!.first);
}

/** What was folded stays folded where a change takes it. */
const foldsAfter = (places: readonly number[]): StateEffect<unknown>[] => (places.length > 0 ? [closeFolds.of(places)] : []);

/** The items selected, by the list they are in: those of one list move together. */
function groupsOf(lists: Lists): Array<[number, number]> | null {
  const groups: Array<{ list: number; lines: [number, number] }> = [];
  for (const item of selected(lists) ?? []) {
    const last = groups.at(-1), list = item.node.parent!.from;
    if (last?.list === list) last.lines[1] = item.first; else groups.push({ list, lines: [item.first, item.first] });
  }
  return groups.length === 0 ? null : groups.map(({ lines }) => lines);
}

/**
 * Does the moves one after the other, as one change with one undo. False: not in a list, so the key does what it did.
 * A move that would leave something else than was meant is not made: under an item whose code has no closing fence,
 * a list item would become code. `asOne`: when one of them isn't made, none is.
 */
function run(view: EditorView, userEvent: string, groupLines: (lists: Lists) => Array<[number, number]> | null, move: (lists: Lists, group: Item[], lines: readonly [number, number], at: number) => Move | null, { isEmpty = false, asOne = false } = {}): boolean {
  if (view.state.readOnly) return false;
  const start = view.state, groups = groupLines(new Lists(start));
  if (groups === null) return false;
  let done = { state: start, lists: new Lists(start), changes: ChangeSet.empty(start.doc.length), places: groups.map((lines) => lines.map((line) => start.doc.line(line).from)), folds: foldedLines(start) };
  const apply = (on: typeof done, by: Pick<Move, 'texts' | 'lines'>): typeof done & { line: (line: number) => number } => {
    const { changes, to, line } = make(on.state, by);
    const selection = EditorSelection.create(on.state.selection.ranges.map((range) => follow(on.state, range, to, changes.newLength)), on.state.selection.mainIndex);
    const state = on.state.update({ changes, selection }).state;
    return { state, lists: new Lists(state), changes: on.changes.compose(changes), places: on.places.map((lines) => lines.map((place) => to(place, true))), folds: on.folds.map((place) => to(place, true)), line };
  };
  /** The state after one move, or null when there is none to make, or it would go wrong. */
  const attempt = (on: typeof done, at: number): typeof done | null => {
    const [from, to] = on.places[at]!.map((place) => on.state.doc.lineAt(place).number) as [number, number];
    const first = on.lists.at(from);
    const group = !first ? [] : from === to ? [first] : on.lists.siblings(first).filter((one) => one.first >= from && one.first <= to);
    const next = first && move(on.lists, group, [from, to], at);
    if (!next) return null;
    const after = apply(on, next);
    return asMeant(on.lists, after.lists, next, after.line, isEmpty) ? after : null;
  };
  for (let at = 0; at < groups.length; at++) {
    const exactly = (on: typeof done): typeof done => ({ ...on, lists: new Lists(on.state, true) });
    let after = attempt(done, at) ?? attempt(exactly(done), at);
    if (!after) {
      let even = exactly(done);
      const item = done.lists.at(done.state.doc.lineAt(done.places[at]![0]!).number);
      const uneven = item ? unevenLists(done.lists, item) : [];
      for (const line of uneven) {
        const list = even.lists.siblings(even.lists.at(line)!), texts = new Map<number, string>();
        for (const one of list) if (one.indent !== list[0]!.indent) for (const [n, text] of even.lists.rewrite(one, { indent: list[0]!.indent })) texts.set(n, text);
        even = exactly(apply(even, { texts }));
      }
      if (uneven.length > 0) after = attempt(even, at);
    }
    if (after) done = after; else if (asOne) return true;
  }
  // An item with nowhere to go takes the key all the same: text put in before it would break the list.
  // One that was dropped is where the owner looks, and the cursor can be anywhere.
  if (!done.changes.empty) view.dispatch({ changes: done.changes, selection: done.state.selection, effects: foldsAfter(done.folds), scrollIntoView: userEvent !== 'move.drop', userEvent });
  return true;
}

export const indentItems: Command = (view) => run(view, 'input.indent', groupsOf, indent);
// From the last, so that they end up in the order they were in.
export const outdentItems: Command = (view) => run(view, 'delete.dedent', (lists) => groupsOf(lists)?.reverse() ?? null, (lists, group) => outdent(lists, group));

const shiftItems = (down: boolean): Command => (view) => run(view, 'move.line', (lists) => groupsOf(lists)?.slice(0, 1) ?? null, (lists) => {
  const items = selected(lists)!;
  // Items of several lists move as the items they are all under.
  let first = items[0]!;
  const end = items.at(-1)!;
  for (;;) {
    const list = lists.siblings(first);
    if (list.at(-1)!.last >= end.last) return shift(lists, list.filter((one) => one.last >= first.first && one.first <= end.last), down);
    const parent = lists.parent(first);
    if (!parent) return null;
    first = parent;
  }
});
export const itemsUp = shiftItems(false);
export const itemsDown = shiftItems(true);

/** Enter on an item with nothing in it: out one level, as an item of the list there. */
const leaveEmptyItem: Command = (view) => {
  const { main, ranges } = view.state.selection;
  if (!main.empty || ranges.length > 1) return false;
  const line = view.state.doc.lineAt(main.head);
  if (!/^[\s>]*(?:[-*+]|\d{1,9}[.)])[ \t]*(?:\[[ xX]\][ \t]*)?$/.test(line.text) || line.text.slice(main.head - line.from).trim() !== '') return false;
  const { doc } = view.state;
  if (!run(view, 'input', (lists) => {
    const item = lists.at(line.number);
    return item && item.first === line.number && item.last === line.number && lists.parent(item) ? [[line.number, line.number]] : null;
  }, (lists, group) => outdent(lists, group, boxOf(lists, lists.parent(group[0]!)!)), { isEmpty: true }) || view.state.doc === doc) return false;
  view.dispatch({ selection: { anchor: view.state.doc.lineAt(view.state.selection.main.head).to } });
  return true;
};

/** The box a new item gets beside this one. */
const boxOf = (lists: Lists, item: Item): string => (/^\[[ xX]\][ \t]/.test(lists.state.sliceDoc(item.at + item.written.length + item.space.length, item.at + item.written.length + item.space.length + 4)) ? '[ ] ' : '');
/** The start of a new item beside this one, as this one is written. */
const beside = (lists: Lists, item: Item, number = item.number): string => `${item.quote}${item.indent}${number === null ? '' : number}${item.mark}${item.space}${boxOf(lists, item)}`;

/** One edit in a list, with new numbers in the list it changes when that counted up. */
interface Edit {
  change: ChangeSpec;
  /** Where the cursor goes, in the text after it. */
  cursor: number;
  /** The list to count: one of its items, by a place in the text after it, and what it counts from. */
  count: { at: number; from: number } | null;
  /** One item more after it, or without the one whose bullet is here. */
  more: 1 | { without: number };
  /** The items under one item, those past a place in it, are under another after it: where its bullet is, in the text after it. Null: under none. */
  goes?: { from: number; past: number; to: number | null };
  userEvent: string;
}

/** Each item, by where its bullet or number is, with that of the one it is under. */
function startsOf({ tree }: Lists): Map<number, number | null> {
  const found = new Map<number, number | null>(), open: number[] = [];
  tree.iterate({ enter: ({ name, node }) => { if (name === 'ListItem') { const at = node.getChild('ListMark')?.from ?? node.from; found.set(at, open.at(-1) ?? null); open.push(at); } }, leave: ({ name }) => { if (name === 'ListItem') open.pop(); } });
  return found;
}

/** How many parts are code by their indent alone. */
function indentedCode({ tree }: Lists): number {
  let found = 0;
  tree.iterate({ enter: ({ name }) => { if (name === 'CodeBlock') found++; } });
  return found;
}

/** Makes it, unless an item would be lost by it, or be under another one than it says, or a text would become code. */
function edit(view: EditorView, { change, cursor, count, more, goes, userEvent }: Edit): boolean {
  const { state } = view, first = state.changes(change), on = state.update({ changes: first }).state;
  const lists = new Lists(on), item = count && lists.within(on.doc.lineAt(count.at).number);
  const { changes, to } = make(on, { texts: count && item ? lists.renumber(lists.siblings(item), count.from) : new Map() });
  const all = first.compose(changes);
  // A new item is read as if it had text: with none, a numbered one isn't an item yet right under a text.
  const seen = more === 1 ? all.compose(ChangeSet.of({ from: to(cursor), insert: 'x' }, all.newLength)) : all;
  const before = new Lists(state), after = new Lists(state.update({ changes: seen }).state), were = startsOf(before), are = startsOf(after);
  if (indentedCode(after) > indentedCode(before)) return false;
  if (more !== 1) were.delete(more.without);
  if (are.size !== were.size + (more === 1 ? 1 : 0)) return false;
  for (const [at, under] of were) {
    const [place, by] = goes && under === goes.from && at > goes.past ? [goes.to, changes] : [under, seen];
    if (are.get(seen.mapPos(at, 1)) !== (place === null ? null : by.mapPos(place, 1))) return false;
  }
  view.dispatch({ changes: all, selection: { anchor: to(cursor) }, effects: foldsAfter(foldedLines(state).map((line) => all.mapPos(line, 1))), scrollIntoView: true, userEvent });
  return true;
}

/** The item the only cursor is in, with its line. Null elsewhere, and in code, a table or HTML. */
function atCursor(state: EditorState): { lists: Lists; item: Item; line: Line; head: number; start: number } | null {
  const { main: { empty, head }, ranges } = state.selection;
  if (state.readOnly || !empty || ranges.length > 1) return null;
  const lists = new Lists(state), line = state.doc.lineAt(head), item = lists.within(line.number), start = lists.textStart(line.number);
  if (!item || start === null || head < start || lists.isEmpty(line.number)) return null;
  for (let node: SyntaxNode | null = lists.tree.resolveInner(head, -1); node; node = node.parent) if (/Code(?:Block)?$|^Table$|^(?:HTML|Comment)Block$/.test(node.name) && node.name !== 'InlineCode') return null;
  return { lists, item, line, head, start };
}

/** The first item under this one, when nothing but empty lines comes between it and here. */
function nextUnder(lists: Lists, item: Item, head: number): Item | null {
  const { doc } = lists.state;
  for (let node = item.node.firstChild; node; node = node.nextSibling) {
    if (node.from <= head || !isList(node)) continue;
    return /^[\s>]*$/.test(doc.sliceString(head, doc.lineAt(node.from).from)) ? lists.items(node)[0] ?? null : null;
  }
  return null;
}

/**
 * Enter in an item, as Outliner does it: at its end a new item below it, or the first one under it when it has
 * some, and below all that is hidden when it is folded. In its text, what comes after the cursor goes along, with
 * all that is under it.
 */
const newItem: Command = (view) => {
  const { state } = view, { doc } = state, found = atCursor(state);
  if (!found) return false;
  const { lists, item, line, head, start } = found, list = lists.siblings(item);
  const rest = line.text.slice(head - line.from), atEnd = rest.trim() === '';
  // One with nothing in it ends its list, or leaves its level.
  if (atEnd && head === start && line.number === item.first && item.last === item.first) return false;
  const first = item.number !== null && countsUp(list) ? list[0]!.number : null;
  // In a list that doesn't count up the number after this one; `edit` counts the others.
  const number = item.number === null || first !== null ? item.number : nextNumber(list.slice(0, list.findIndex((one) => one.node.from === item.node.from) + 1));
  const add = (from: number, to: number, insert: string, cursor: number, goes?: Edit['goes']): boolean => edit(view, { change: { from, to, insert }, cursor, count: first === null ? null : { at: from + insert.length, from: first }, more: 1, ...(goes ? { goes } : {}), userEvent: 'input' });
  if (head === line.to && isFolded(state, line)) {
    const outer = lists.at(line.number)!, end = doc.line(outer.last).to, insert = `${state.lineBreak}${beside(lists, item, number)}`;
    return add(end, end, insert, end + insert.length);
  }
  const under = atEnd ? nextUnder(lists, item, head) : null;
  if (under && !under.inline) {
    const { from } = doc.line(under.first), insert = beside(lists, under) + state.lineBreak, others = lists.siblings(under);
    const texts = under.number !== null && countsUp(others) ? lists.renumber(others, under.number + 1) : new Map<number, string>();
    return edit(view, { change: [{ from, insert }, make(state, { texts }).changes], cursor: from + insert.length - 1, count: null, more: 1, userEvent: 'input' });
  }
  if (head === start && line.number === item.first && !item.inline) {
    // Before its text: the item stays as it is, its box too, and the new one is above it.
    const insert = beside(lists, item) + state.lineBreak;
    return add(line.from, line.from, insert, head + insert.length);
  }
  const from = Math.max(start, line.from + line.text.slice(0, head - line.from).trimEnd().length), to = atEnd ? line.to : head + rest.length - rest.trimStart().length;
  const insert = `${state.lineBreak}${beside(lists, item, number)}`;
  return add(from, to, insert, from + insert.length, { from: item.at, past: head, to: from + state.lineBreak.length + item.quote.length + item.indent.length });
};

/** The list of an item that goes, to be counted without it. `change` takes the item away. */
function without(lists: Lists, item: Item, change: { from: number; to: number }): Edit['count'] {
  const list = lists.siblings(item), left = list.find((one) => one.at !== item.at);
  return left && item.number !== null && countsUp(list) ? { at: left.at < change.to ? left.at : left.at - (change.to - change.from), from: list[0]!.number! } : null;
}

/** Shift+Enter: a further line in the item, under its text. */
const newLineInItem: Command = (view) => {
  const found = atCursor(view.state);
  if (!found || isFolded(view.state, found.line)) return false;
  // Before its text it would leave a bullet with nothing after it, which can be read as text.
  if (found.head === found.start && found.line.number === found.item.first) return true;
  const { item, head } = found, insert = `${view.state.lineBreak}${item.quote}${item.indent}${' '.repeat(item.column - wide(item.quote, item.indent))}`;
  view.dispatch({ changes: { from: head, insert }, selection: { anchor: head + insert.length }, scrollIntoView: true, userEvent: 'input' });
  return true;
};

/** Backspace at the start of a text in a list: what stands before it goes as one, as the cursor can't be in it. */
const backAtStart: Command = (view) => {
  const { state } = view, { doc } = state, found = atCursor(state);
  if (!found) {
    // An empty further line goes as one too.
    const { main: { empty, head }, ranges } = state.selection, line = doc.lineAt(head), lists = new Lists(state);
    if (state.readOnly || !empty || ranges.length > 1 || !lists.under(line.number) || lists.start(line.number) !== head) return false;
    const above = doc.line(line.number - 1);
    view.dispatch({ changes: lists.isEmpty(above.number) ? { from: above.from, to: line.from } : { from: above.to, to: line.to }, scrollIntoView: true, userEvent: 'delete.backward' });
    return true;
  }
  const { lists, item, line, head, start } = found;
  if (head !== start || head === line.from) return false;
  const above = line.number > 1 ? doc.line(line.number - 1) : null;
  if (line.number !== item.first) {
    // An empty line above goes as it is: this one needs its indent to stay in the item.
    view.dispatch({ changes: lists.isEmpty(above!.number) ? { from: above!.from, to: line.from } : { from: above!.to, to: head }, scrollIntoView: true, userEvent: 'delete.backward' });
    return true;
  }
  const change = above && { from: above.to, to: line.to };
  if (above && change && lists.within(above.number) && !item.inline && item.last === item.first && head === line.to) {
    // An empty one goes. Where the line above is hidden, the cursor goes to the one that hides it.
    const hidden = foldsOf(state).find(({ from, to }) => above.to > from && above.to <= to);
    return edit(view, { change, cursor: hidden?.from ?? above.to, count: without(lists, item, change), more: { without: item.at }, userEvent: 'delete.backward' });
  }
  const last = lists.above(item);
  if (last && above && !last.inline && !item.inline && last.first === above.number && last.last === above.number && lists.textStart(above.number) === above.to && last.node.parent!.from === item.node.parent!.from) {
    // So does an empty one above it.
    const empty = { from: above.from, to: line.from };
    return edit(view, { change: empty, cursor: head - (line.from - above.from), count: without(lists, last, empty), more: { without: last.at }, userEvent: 'delete.backward' });
  }
  const mark = item.at + item.written.length + item.space.length;
  if (head > mark) { view.dispatch({ changes: { from: mark, to: head }, userEvent: 'delete.backward' }); return true; }
  // Any other loses its bullet, as everywhere.
  return false;
};

/** Delete at the end of a line, with a line of a list below it: its text comes up, without its bullet and box. */
const deleteAtEnd: Command = (view) => {
  const { state } = view, { doc } = state, { main: { empty, head }, ranges } = state.selection;
  const line = doc.lineAt(head);
  if (state.readOnly || !empty || ranges.length > 1 || head !== line.to || line.number === doc.lines || isFolded(state, line)) return false;
  const lists = new Lists(state), next = doc.line(line.number + 1), start = lists.textStart(next.number), item = lists.at(next.number);
  if (start === null || !item || start === next.from) return false;
  if (lists.isEmpty(line.number)) {
    // An empty line goes as it is: the next one keeps its indent, and its bullet.
    view.dispatch({ changes: { from: line.from, to: next.from }, selection: { anchor: line.from + start - next.from }, userEvent: 'delete.forward' });
    return true;
  }
  if (item.first !== next.number) { view.dispatch({ changes: { from: head, to: start }, userEvent: 'delete.forward' }); return true; }
  const own = lists.within(line.number), change = { from: head, to: start };
  // What is under that item is under the joined one, or it is not made. The key is taken all the same.
  edit(view, { change, cursor: head, count: without(lists, item, change), more: { without: item.at }, goes: { from: item.at, past: head, to: own?.at ?? null }, userEvent: 'delete.forward' });
  return true;
};

/** Ctrl+A in a list: the text of the item, then all under it too, then the list. After that, everything. */
const selectMore: Command = (view) => {
  const { state } = view, { doc } = state, { main, ranges } = state.selection;
  const lists = new Lists(state), item = lists.within(doc.lineAt(main.head).number);
  if (!item || ranges.length > 1) return false;
  const start = lists.textStart(item.first)!;
  let top = item.node.parent!;
  for (let up: SyntaxNode | null = top; up; up = up.parent) if (isList(up)) top = up;
  const all = lists.items(top);
  const step = [[start, doc.line(lists.ownLast(item)).to], [start, doc.line(item.last).to], [doc.line(all[0]?.first ?? item.first).from, doc.line(all.at(-1)?.last ?? item.last).to]]
    .find(([from, to]) => from! <= main.from && to! >= main.to && (from! < main.from || to! > main.to));
  if (!step) return false;
  view.dispatch({ selection: { anchor: step[0]!, head: step[1]! }, userEvent: 'select.list' });
  return true;
};

/** Left at the start of a text in a list: over its bullet, to the end of the line above. */
const leftOfText = (extend: boolean): Command => (view) => {
  const { state } = view, { main, ranges } = state.selection, line = state.doc.lineAt(main.head);
  if (ranges.length > 1 || (!extend && !main.empty) || main.head === line.from || new Lists(state).start(line.number) !== main.head) return false;
  if (line.number > 1) view.dispatch({ selection: extend ? { anchor: main.anchor, head: line.from - 1 } : { anchor: line.from - 1 }, scrollIntoView: true, userEvent: 'select' });
  return true;
};

/** Where an item is dropped: below another on its level, above it, or as the first under it. By the line that one starts on. */
export interface Place { where: 'after' | 'before' | 'into'; line: number }

/**
 * An item with all under it, to anywhere in a list of the text. In three steps, each read from the text as it is
 * then, as one of the two lists can be under an item of the other: the list it leaves counts without it, it goes,
 * and the list it joins counts with it.
 */
export function moveItem(view: EditorView, line: number, { where, line: beside }: Place): boolean {
  // What the list it joins counted from; null when it didn't count up.
  let start: number | null = null;
  return run(view, 'move.drop', () => [[line, beside], [line, beside], [line, beside]], (lists, _group, [from, to], step) => {
    const item = lists.at(from), at = lists.at(to), into = where === 'into';
    if (!item || !at || item.inline || at.inline || at.quotes !== item.quotes || (at.first >= item.first && at.first <= item.last)) return null;
    const list = lists.siblings(item), stay = { items: [], under: null };
    if (step === 2) return { texts: start === null ? new Map<number, string>() : lists.renumber(list, start), ...stay };
    const there = into ? lists.head(at) : lists.siblings(at), others = there.filter((one) => one.first !== item.first), first = others[0];
    if (there[0]?.inline) return null;
    const same = others.length < there.length, place = into ? 0 : others.findIndex((one) => one.first === at.first) + (where === 'after' ? 1 : 0);
    if (step === 0) {
      start = there[0]?.number != null && countsUp(there) ? there[0].number : null;
      return { texts: same ? new Map<number, string>() : lists.count(list, list.filter((one) => one.first !== item.first)), ...stay };
    }
    const number = first === undefined ? (item.number === null ? null : start ?? 1) : first.number === null ? null : start !== null ? start + place : place === 0 ? there[0]!.number : same ? item.number : nextNumber(others.slice(0, place));
    // In one list the others get theirs here too: a list can't begin with a 2 right under a text.
    const texts = same && start !== null ? lists.renumber([...others.slice(0, place), item, ...others.slice(place)], start, new Set([item.first])) : new Map<number, string>();
    for (const [n, text] of lists.rewrite(item, { indent: into ? lists.indentUnder(at, others) : at.indent, mark: first?.mark ?? item.mark, number })) texts.set(n, text);
    const after = into ? (there[0] ? there[0].first - 1 : at.last) : where === 'after' ? at.last : at.first - 1;
    return { texts, items: [item], under: into ? at : lists.parent(at), ...(after >= item.first - 1 && after <= item.last ? {} : { lines: { first: item.first, last: item.last, after, gap: same } }) };
  }, { asOne: true });
}

// On the last level an empty item ends the list; CodeMirror would first put an empty line above it.
const continueList = insertNewlineContinueMarkupCommand({ nonTightLists: false });

export const listKeys = [
  { key: 'Tab', run: indentItems, shift: outdentItems },
  { key: 'Alt-ArrowUp', run: itemsUp },
  { key: 'Alt-ArrowDown', run: itemsDown },
  { key: 'Enter', run: (view: EditorView): boolean => leaveEmptyItem(view) || continueList(view) },
];

/** Those that take bullets and boxes as something the cursor is never in. Not for the plain text, and before the others. */
export const outlineKeys = [
  { key: 'Enter', run: newItem, shift: newLineInItem },
  { key: 'Backspace', run: backAtStart, shift: backAtStart },
  { key: 'Delete', run: deleteAtEnd },
  { key: 'Mod-a', run: selectMore },
  { key: 'ArrowLeft', run: leftOfText(false), shift: leftOfText(true) },
  { key: 'Ctrl-ArrowLeft', mac: 'Alt-ArrowLeft', run: leftOfText(false), shift: leftOfText(true) },
];
