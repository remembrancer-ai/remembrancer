import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec, Transaction, type Extension, type Range, type SelectionRange } from '@codemirror/state';
import { Decoration, keymap, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { foldsOf } from './folds.js';
import { Lists, moveItem, outlineKeys, type Item, type Place } from './lists.js';
import { redraw } from './marks.js';

/**
 * Lists as an outline (#989), as Obsidian shows them with Outliner: the cursor stays in the text of an item and off
 * its bullet and box, a selection from one item into another takes them whole, each level is as far in as the text
 * of the one above it, with a line down from its bullet, and an item is dragged by its bullet with all that is
 * under it.
 */

/** How far in a level is, and how wide a bullet, number or box is at least. The styles say the same. */
const STEP = 24;
/** How far in a quote is. */
const QUOTE = 14;

/** With the handles of a phone a selection is made one end at a time: it stays as it was put. */
const byTouch = (): boolean => typeof window !== 'undefined' && (window.matchMedia?.('(hover: none)').matches ?? false);

/** Where the cursor and a selection go in a list. `was`: the selection a key extends. */
function inText(lists: Lists, range: SelectionRange, was: SelectionRange | null): SelectionRange {
  const { doc } = lists.state, { anchor, head, empty, goalColumn } = range;
  const off = (at: number): number => Math.max(at, lists.start(doc.lineAt(at).number) ?? at);
  if (empty) return off(head) === head ? range : EditorSelection.cursor(off(head), 1, undefined, goalColumn);
  // All of the text is all of it.
  if (byTouch() || (range.from === 0 && range.to === doc.length)) return range;
  const down = head > anchor, folds = foldsOf(lists.state);
  // Three clicks select a line up to the start of the next one, which isn't meant.
  const next = Math.max(anchor, head), last = !was && doc.lineAt(next).from === next ? next - 1 : next;
  const itemAt = (at: number): Item | null => lists.within(doc.lineAt(folds.find(({ from, to }) => at > from && at <= to)?.from ?? at).number);
  const start = (item: Item): number => lists.textStart(item.first)!;
  const end = (item: Item, at: number): number => { const own = Math.max(doc.line(lists.ownLast(item)).to, doc.lineAt(at).to); return folds.find(({ from, to }) => own >= from && own <= to)?.to ?? own; };
  const first = itemAt(down ? anchor : last);
  let other = itemAt(down ? last : head), at = down ? last : head;
  if (!first || !other) return last === next && off(anchor) === anchor && off(head) === head ? range : EditorSelection.range(down ? off(anchor) : last === next ? off(anchor) : anchor, down && last !== next ? head : off(head), goalColumn);
  if (first.node.from === other.node.from) return EditorSelection.range(off(down ? anchor : last), off(at), goalColumn);
  // A key that takes some of an item off a selection takes it all.
  if (was && !was.empty && itemAt(was.head)?.node.from === other.node.from && (down ? head < was.head : head > was.head)) {
    let line = down ? other.first - 1 : doc.lineAt(end(other, start(other))).number + 1;
    while (line > 1 && line < doc.lines && lists.isEmpty(line)) line += down ? -1 : 1;
    const near = itemAt(doc.line(Math.min(Math.max(line, 1), doc.lines)).to);
    if (near) { other = near; at = down ? end(near, start(near)) : start(near); }
  }
  return down ? EditorSelection.range(start(first), end(other, at), goalColumn) : EditorSelection.range(end(first, last), start(other), goalColumn);
}

const staysInText = EditorState.transactionFilter.of((tr) => {
  const event = tr.annotation(Transaction.userEvent);
  // Not a search or a jump to a heading: those select what they find.
  if (tr.docChanged || !tr.selection || (event !== 'select' && event !== 'select.pointer')) return tr;
  const { startState: state, selection } = tr, lists = new Lists(state);
  const ranges = selection.ranges.map((range) => inText(lists, range, event === 'select' && selection.ranges.length === 1 ? state.selection.main : null));
  return ranges.every((range, at) => range.eq(selection.ranges[at]!)) ? tr : [tr, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }];
});

const gone = Decoration.mark({ class: 'cm-gone' }), prefix = Decoration.mark({ class: 'cm-prefix' });

/** Where the text of an empty item or line will start. Without it the cursor stands right behind the bullet until something is typed. */
class Start extends WidgetType {
  override eq(): boolean { return true; }
  toDOM(): HTMLElement { const start = document.createElement('span'); start.className = 'cm-start'; return start; }
  override ignoreEvent(): boolean { return false; }
}
// Before the cursor, so that it stands there whichever way it came.
const startOfText = Decoration.widget({ widget: new Start(), side: -1 });
const lineOf = (level: number, quotes: number, starts: boolean): Decoration => Decoration.line({ class: starts ? 'cm-item' : 'cm-item is-more', attributes: { style: `--level: ${level}; --outer: ${quotes}` } });

/** Every visible line of a list at its level: its own spaces take no room, and what stands before its text has a fixed one. */
const levels = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState) || foldsOf(update.state).length !== foldsOf(update.startState).length) this.decorations = this.build(update.view);
  }
  private build({ state, visibleRanges }: EditorView): DecorationSet {
    const { doc } = state, lists = new Lists(state, false, syntaxTree(state)), found: Array<Range<Decoration>> = [];
    let done = 0;
    for (const { from, to } of visibleRanges) {
      for (let n = Math.max(done + 1, doc.lineAt(from).number); n <= doc.lines && doc.line(n).from <= to; n++) {
        done = n;
        const line = doc.line(n), item = lists.at(n), starts = item?.first === n, under = starts || !lists.isEmpty(n) ? null : lists.under(n);
        const of = under ?? item, level = lists.level(under?.first ?? n);
        if (level === null) continue;
        found.push(lineOf(level, of?.quotes ?? 0, starts).range(line.from));
        if (!of || lists.isEmpty(n) && !starts && !under) continue;
        const text = lists.start(n)!, indent = line.from + lists.quoteOf(n, of).length, mark = starts ? of.at : text;
        if (mark > indent) found.push(gone.range(indent, mark));
        if (text > mark) found.push(prefix.range(mark, text));
        if ((starts || under) && text === line.to) found.push(startOfText.range(text));
      }
    }
    return Decoration.set(found, true);
  }
}, { decorations: (plugin) => plugin.decorations });

/** An item that others can be put around: how deep it is, and the first line of its whole list. */
interface Row { item: Item; level: number; list: number; folded: boolean }
interface Target extends Place { level: number; /** Where the line that shows it goes, from the top of the text. */ y: number; quotes: number }

/** All items in view or out of it, without those that are folded away. */
function rowsOf(lists: Lists): Row[] {
  const rows: Row[] = [], folds = foldsOf(lists.state), { doc } = lists.state;
  let list = 0, level = -1;
  lists.tree.iterate({
    enter: ({ name, node, from }) => {
      if (name === 'BulletList' || name === 'OrderedList') { if (++level === 0) list = from; return; }
      if (name !== 'ListItem') return;
      const item = lists.read(node);
      if (item && !item.inline && !folds.some((fold) => from > fold.from && from <= fold.to)) rows.push({ item, level, list, folded: folds.some((fold) => fold.from === doc.line(item.first).to) });
    },
    leave: ({ name }) => { if (name === 'BulletList' || name === 'OrderedList') level--; },
  });
  return rows;
}

/**
 * Where an item goes when it is let go here. Between two items there can be several places, one for each level: as
 * the first under the one above, after it, or after one of those it is under. How far right the mouse is says which.
 */
function targetAt(view: EditorView, rows: readonly Row[], moved: Item, x: number, y: number): Target | null {
  const { doc } = view.state, height = y - view.documentTop, block = view.lineBlockAtHeight(height), line = doc.lineAt(block.from).number;
  const inside = ({ item }: Row): boolean => item.first >= moved.first && item.first <= moved.last;
  let at = rows.length - 1;
  while (at >= 0 && !(rows[at]!.item.first <= line && rows[at]!.item.last >= line)) at--;
  if (at < 0) return null;
  const { list } = rows[at]!;
  // Over itself it stays between the items it is between.
  if (inside(rows[at]!)) at = rows.findIndex(inside); else if (rows[at]!.item.first !== line || height >= block.top + block.height / 2) at++;
  const before = rows.slice(0, at).filter((row) => row.list === list && !inside(row)).reverse(), above = before[0], below = rows.slice(at).find((row) => row.list === list && !inside(row));
  const near = above ?? below;
  if (!near || near.item.quotes !== moved.quotes) return null;
  const { quotes } = near.item;
  if (!above) return { where: 'before', line: near.item.first, level: near.level, quotes, y: view.lineBlockAt(doc.line(near.item.first).from).top };
  const least = below?.level ?? 0, most = Math.max(least, above.level + (above.folded ? 0 : 1));
  const level = Math.min(most, Math.max(least, Math.round((x - view.contentDOM.getBoundingClientRect().left - quotes * QUOTE - STEP / 4) / STEP)));
  const under = (below?.level ?? 0) > above.level;
  const edge = view.lineBlockAt(doc.line(under ? below!.item.first - 1 : above.item.last).from).bottom;
  if (level > above.level) return { where: 'into', line: above.item.first, level, quotes, y: edge };
  // The one on that level that the item above is, or is under.
  const beside = before.find((row) => row.level === level);
  return beside ? { where: 'after', line: beside.item.first, level, quotes, y: edge } : null;
}

const scrollerOf = (from: Element): Element | null => { for (let one = from.parentElement; one; one = one.parentElement) if (one.scrollHeight > one.clientHeight && /auto|scroll/.test(getComputedStyle(one).overflowY)) return one; return null; };

/** Dragging an item by its bullet, number or box. */
const dragging = ViewPlugin.fromClass(class {
  decorations: DecorationSet = Decoration.none;
  private from: { item: Item; x: number; y: number; onBox: boolean } | null = null;
  private rows: Row[] | null = null;
  private target: Target | null = null;
  private mouse = { x: 0, y: 0 };
  private frame = 0;
  private readonly shown = document.createElement('div');
  constructor(readonly view: EditorView) { this.shown.className = 'cm-drop'; }

  update({ docChanged, view }: ViewUpdate): void {
    // The text it was about is another one now.
    if (docChanged) this.stop();
    const { item } = this.from ?? {};
    if (!this.rows || !item) { this.decorations = Decoration.none; return; }
    const { doc } = view.state;
    this.decorations = Decoration.set(Array.from({ length: item.last - item.first + 1 }, (_, at) => Decoration.line({ class: 'cm-moved' }).range(doc.line(item.first + at).from)));
  }
  destroy(): void { this.stop(); }

  press(event: MouseEvent): boolean {
    const place = (event.target as Element | null)?.closest?.('.cm-prefix');
    if (event.button !== 0 || event.shiftKey || !place || this.view.state.readOnly) return false;
    const item = new Lists(this.view.state).at(this.view.state.doc.lineAt(this.view.posAtDOM(place)).number);
    if (!item) return false;
    this.from = { item, x: event.clientX, y: event.clientY, onBox: event.target instanceof HTMLInputElement };
    const { ownerDocument } = this.view.dom;
    ownerDocument.addEventListener('mousemove', this.move);
    ownerDocument.addEventListener('mouseup', this.drop);
    ownerDocument.addEventListener('keydown', this.key, true);
    return true;
  }

  private readonly move = (event: MouseEvent): void => {
    if (!this.from) return;
    // Let go in another window, it is never heard of here.
    if (event.buttons === 0) { this.end(); return; }
    this.mouse = { x: event.clientX, y: event.clientY };
    if (!this.rows) {
      if (Math.hypot(event.clientX - this.from.x, event.clientY - this.from.y) < 5) return;
      this.rows = rowsOf(new Lists(this.view.state));
      this.view.dom.append(this.shown);
      this.view.dom.ownerDocument.body.classList.add('is-dragging-item');
      this.view.dispatch({ effects: redraw.of(null) });
      this.scroll();
    }
    event.preventDefault();
    this.show();
  };

  private show(): void {
    const { view } = this;
    this.target = targetAt(view, this.rows!, this.from!.item, this.mouse.x, this.mouse.y);
    this.shown.hidden = !this.target;
    if (!this.target) return;
    const { left, top } = view.dom.getBoundingClientRect(), text = view.contentDOM.getBoundingClientRect();
    const x = text.left - left + this.target.quotes * QUOTE + this.target.level * STEP;
    Object.assign(this.shown.style, { left: `${x}px`, top: `${view.documentTop - top + this.target.y}px`, width: `${text.right - left - x}px` });
  }

  /** Near the top or the bottom of what is in view the text goes on. */
  private scroll(): void {
    const area = scrollerOf(this.view.dom);
    if (!area) return;
    const step = (): void => {
      if (!this.rows) return;
      const { top, bottom } = area.getBoundingClientRect(), { y } = this.mouse, was = area.scrollTop;
      const by = y < top + 40 ? y - top - 40 : y > bottom - 40 ? y - bottom + 40 : 0;
      if (by !== 0) { area.scrollTop += Math.max(-12, Math.min(12, by / 3)); if (area.scrollTop !== was) this.show(); }
      this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  private readonly drop = (event: MouseEvent): void => {
    const { from, target, rows, view } = this;
    if (!from) return;
    if (rows) {
      // The click that comes after it is not one on what is under the mouse.
      view.dom.ownerDocument.addEventListener('click', this.swallow, { capture: true, once: true });
      setTimeout(() => view.dom.ownerDocument.removeEventListener('click', this.swallow, true));
    }
    this.end();
    if (event.button !== 0) return;
    if (rows ? !target : from.onBox) return;
    // The cursor goes along with the item, and Ctrl+Z is about it.
    view.dispatch({ selection: { anchor: new Lists(view.state).textStart(from.item.first)! }, userEvent: 'select' });
    if (target) moveItem(view, from.item.first, target);
    view.focus();
  };
  private readonly swallow = (event: Event): void => { event.preventDefault(); event.stopPropagation(); };
  private readonly key = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.rows) return;
    event.preventDefault();
    event.stopPropagation();
    this.end();
  };

  private end(): void { const drawn = this.rows !== null; this.stop(); if (drawn) this.view.dispatch({ effects: redraw.of(null) }); }
  private stop(): void {
    this.from = this.rows = this.target = null;
    cancelAnimationFrame(this.frame);
    this.shown.remove();
    const { ownerDocument } = this.view.dom;
    ownerDocument.body.classList.remove('is-dragging-item');
    ownerDocument.removeEventListener('mousemove', this.move);
    ownerDocument.removeEventListener('mouseup', this.drop);
    ownerDocument.removeEventListener('keydown', this.key, true);
  }
}, { decorations: (plugin) => plugin.decorations, eventHandlers: { mousedown(event) { return this.press(event); } } });

// The levels last of all: what comes earlier is drawn inside, and a bullet, box or number has one room.
export const outliner: Extension = [Prec.highest(keymap.of(outlineKeys)), staysInText, Prec.lowest(levels), dragging];
