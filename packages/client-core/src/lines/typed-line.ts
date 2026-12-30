import { countColumn } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import type { VaultSettings } from '@vault/settings-registry';
import type { TaskField } from '../fields/index.js';
import { inlineReferenceLinks, lineBody, readLine, referenceDefinitions, type NodeLine } from '../form/line.js';
import type { ListReader } from './items.js';

/**
 * `#` gives a line a type and makes it a node (#1030), in both editors: what the menu of types offers, and
 * the line with what is under it. Each editor draws the menu and puts the link where the text was. Pure.
 */

/** A type as the menu offers it. */
export interface TypeChoice { name: string; label: string }

/** What the menu offers: a type, the word left as it is (no type has it), or a new type of that name. */
export type MenuChoice = { kind: 'type'; type: TypeChoice } | { kind: 'word' } | { kind: 'new' };

/** Words as they are compared: `daily-note` finds "Daily Note". */
const plain = (text: string): string => text.toLowerCase().replace(/[\s_/-]+/g, ' ').trim();

/**
 * The menu for what was typed after `#`: the types with a word that starts with it, those that start with it
 * themselves first. From the start of a word only: `#ask` is a tag, not the type Task. A new type is last, and
 * never what Enter picks by itself: a word that no type has comes before it, as the choice that changes nothing.
 * Empty for a number: `#12` is no tag either.
 */
export function typeMenu(types: readonly TypeChoice[], typed: string): MenuChoice[] {
  if (/^\d+$/.test(typed)) return [];
  const wanted = plain(typed);
  const names = ({ name, label }: TypeChoice): string[] => [plain(label), plain(name)];
  const matches = types.filter((type) => names(type).some((name) => ` ${name}`.includes(` ${wanted}`)));
  const starts = matches.filter((type) => names(type).some((name) => name.startsWith(wanted)));
  const menu = [...starts, ...matches.filter((type) => !starts.includes(type))].map((type): MenuChoice => ({ kind: 'type', type }));
  if (wanted !== '' && !matches.some((type) => names(type).includes(wanted))) {
    if (matches.length === 0) menu.push({ kind: 'word' });
    menu.push({ kind: 'new' });
  }
  return menu;
}

/** Whether a type can start after this text of a line: at the start of a word or right after a link, and not in a link still being written. */
export const canStartType = (before: string): boolean => !/(?:[^\s\]]|(?:^|[^\]])\])$/.test(before) && !/\[\[[^\]]*$/.test(before);

/** A line whose type was picked. */
export interface TypedLine {
  /** The type; null for a new one, to be named `typed`. */
  type: string | null;
  typed: string;
  /** Where the line and what is under it start, and what they say. */
  from: number;
  was: string;
  /** The indent and quote marks a list item starts with. */
  before: string;
  /** Its first line after that, without the `#name`. */
  first: string;
  /** The `#name` stood in that line, not in one further on. */
  onFirst: boolean;
  /** What is under it, or goes on from it, with the indent they share taken off. */
  rest: string[];
  /** Where the links go that the text writes apart from their addresses (`[text][1]`). */
  definitions: ReturnType<typeof referenceDefinitions>;
}

/** Nothing on it but what a list item, a quote or a task starts with. */
const EMPTY = /^[\s>]*(?:(?:[-*+]|\d+[.)]|#{1,6})\s+)?(?:\[.\]\s+)?$/;

/** A text with something taken out between these two, and not the space on both sides of it. */
function joined(before: string, after: string): string {
  if (after === '') return EMPTY.test(before) ? before : before.trimEnd();
  return /\s$/.test(before) && /^\s/.test(after) ? before + after.slice(1) : before + after;
}

/** Whether this is in a block of code that only its indent makes one, right under the item that starts here. */
function isCodeOf(tree: Tree, at: number, item: number): boolean {
  for (let node: SyntaxNode | null = tree.resolveInner(at, 1); node; node = node.parent) if (node.name === 'CodeBlock') return node.parent?.name === 'ListItem' && node.parent.from === item;
  return false;
}

/**
 * The line `from` is in: a list item with all that is under it, or else the one line. `from` to `to` is the `#name`
 * typed in it, which is left out; the same place twice when there is none.
 */
export function readTyped(lists: ListReader, { from, to }: { from: number; to: number }, type: string | null): TypedLine {
  const { doc } = lists, line = doc.lineAt(from), item = lists.within(line.number);
  const first = doc.line(item?.first ?? line.number), last = doc.line(item?.last ?? line.number);
  /** A line's text from a place in it, without the `#name`. */
  const text = (start: number, end: number): string => (from < to && from >= start && to <= end ? joined(doc.sliceString(start, from), doc.sliceString(to, end)) : doc.sliceString(start, end));
  const indent = (one: string): number => /^[ \t]*/.exec(one)![0].length;
  const under: Array<{ text: string; code: boolean }> = [];
  for (let n = first.number + 1; item && n <= last.number; n++) {
    const start = doc.line(n).from + lists.quoteOf(n, item).length, one = text(start, doc.line(n).to);
    under.push({ text: one, code: one.trim() !== '' && isCodeOf(lists.tree, start + indent(one), item.node.from) });
  }
  // A line of the item's own text may have no indent at all, which says nothing of the ones that have.
  const shared = Math.min(...under.filter((one) => !one.code && one.text.trim() !== '' && indent(one.text) > 0).map((one) => indent(one.text)));
  /** Code that is made by its indent alone keeps what it has past the item's text: less, and it would be prose. */
  const dedented = ({ text: one, code }: { text: string; code: boolean }): string => (code
    ? ' '.repeat(Math.max(0, countColumn(one.slice(0, indent(one)), 4) - item!.column)) + one.slice(indent(one)) : one.slice(Math.min(indent(one), shared)));
  const start = item?.at ?? first.from;
  return {
    type, typed: doc.sliceString(from + 1, to), from: first.from, was: doc.sliceString(first.from, last.to),
    before: doc.sliceString(first.from, start), first: text(start, first.to), onFirst: to <= first.to, rest: under.map(dedented),
    definitions: referenceDefinitions(doc.toString()),
  };
}

/** What a line says as a node, with the text it takes along. `schema` and `task` as `readLine` takes them. The links in that text are as they were typed. */
export function readNode(line: TypedLine, schema: { readonly fields: readonly TaskField[] }, task: VaultSettings | null): NodeLine & { text: string } {
  const [first = '', ...rest] = inlineReferenceLinks([line.first, ...line.rest].join('\n'), line.definitions).split('\n');
  const read = readLine(first, schema, task);
  return { ...read, prefix: line.before + read.prefix, text: lineBody(rest, read.links, read.cutFrom, true) };
}

/** The line without the `#name`, for one that stays the link it was. A line whose node becomes a task leaves its
 *  checkbox behind, as a line that is made one does: the task's chip has its own. */
export function linkLine(line: TypedLine, task: VaultSettings | null): string {
  const { prefix } = readNode(line, { fields: [] }, null);
  return (task === null ? prefix : readNode(line, { fields: [] }, task).prefix) + (line.before + line.first).slice(prefix.length);
}

/** Where a text is in a longer one: where it was, or the one other place that says the same. */
export function placeOf(all: string, at: number, text: string): number | null {
  if (all.startsWith(text, at)) return at;
  const found = all.indexOf(text);
  return found >= 0 && all.indexOf(text, found + 1) < 0 ? found : null;
}

/** The same for whole lines: more written at the end of the last one makes it another line. */
export const linesAt = (all: string, at: number, lines: string): number | null => placeOf(`\n${all}\n`, at, `\n${lines}\n`);
