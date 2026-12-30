import { invertedEffects } from '@codemirror/commands';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { Annotation, ChangeSet, EditorSelection, EditorState, StateEffect, StateField, Transaction, type Extension, type Line, type Range, type SelectionRange } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type Command, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { differences } from './commands.js';

/**
 * Folding (#989): a list item hides everything under it, a heading its section, as in Obsidian. The text is
 * never changed by it.
 *
 * - What you do to hidden text shows it. A key that would delete some of it only unfolds, the first time.
 * - A move carries its folds along (`closeFolds` with the change), and so does its undo.
 * - A change from elsewhere leaves folds as they are, and a fold never grows over text that was in view.
 */

/** A change that came from outside: shown, never sent back as typing. */
export const fromOutside = Annotation.define<boolean>();

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = Tree['topNode'];
interface Hidden { from: number; to: number }

const levelOf = (node: SyntaxNode): number | null => { const found = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name); return found && Number(found[1]); };

/** The item or heading that starts on a line; the outer one in `- - text`. */
function startsOn(tree: Tree, line: Line): SyntaxNode | null {
  let found: SyntaxNode | null = null;
  for (let node: SyntaxNode | null = tree.resolveInner(line.from + /^[\s>]*/.exec(line.text)![0].length, 1); node && node.from >= line.from; node = node.parent) {
    if (node.name === 'ListItem' || (found === null && levelOf(node) !== null)) found = node;
  }
  return found;
}

/** What a line can hide, from its end to the end of the last line under it; null for nothing. */
export function foldAt(state: EditorState, line: Line, tree: Tree = syntaxTree(state)): Hidden | null {
  const node = startsOn(tree, line);
  if (!node) return null;
  const level = levelOf(node);
  let end = node;
  if (level !== null) {
    for (let next = node.nextSibling; next; next = next.nextSibling) { const other = levelOf(next); if (other !== null && other <= level) break; end = next; }
  }
  let last = state.doc.lineAt(end.to);
  while (last.number > line.number && /^[\s>]*$/.test(last.text)) last = state.doc.line(last.number - 1);
  // A heading underlined with `===` has two lines of its own.
  return last.number > (level === null ? line.number : state.doc.lineAt(node.to).number) ? { from: line.to, to: last.to } : null;
}

const positions = { map: (at: readonly number[], changes: { mapPos: (pos: number, assoc?: number) => number }): readonly number[] => at.map((one) => changes.mapPos(one, 1)) };
/** Folds the lines these places are on. With a change: a move, whose folds these are after it. */
export const closeFolds = StateEffect.define<readonly number[]>(positions);
export const openFolds = StateEffect.define<readonly number[]>(positions);

class Dots extends WidgetType {
  override eq(): boolean { return true; }
  toDOM(view: EditorView): HTMLElement {
    const dots = document.createElement('button');
    dots.type = 'button';
    dots.className = 'cm-dots';
    dots.tabIndex = -1;
    dots.textContent = '…';
    dots.setAttribute('aria-label', 'Unfold');
    dots.addEventListener('mousedown', (event) => event.preventDefault());
    dots.addEventListener('click', () => unfold(view, [view.posAtDOM(dots)]));
    return dots;
  }
  override ignoreEvent(): boolean { return true; }
}
const hides = Decoration.replace({ widget: new Dots() });

const treeOf = (state: EditorState): Tree | null => ensureSyntaxTree(state, state.doc.length, 100);
const listOf = (folds: DecorationSet, length: number): Hidden[] => { const found: Hidden[] = []; folds.between(0, length, (from, to) => { found.push({ from, to }); }); return found; };
const setOf = (folds: Iterable<Hidden>): DecorationSet => Decoration.set([...folds].map(({ from, to }) => hides.range(from, to)), true);

const folded = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(was, tr) {
    const { doc, selection: { main } } = tr.state;
    const close = tr.effects.flatMap((effect) => (effect.is(closeFolds) ? effect.value : [])), open = tr.effects.flatMap((effect) => (effect.is(openFolds) ? effect.value : []));
    if (was.size === 0 && close.length === 0) return was;
    if (!tr.docChanged && !tr.selection && close.length === 0 && open.length === 0) return was;
    const moved = tr.docChanged && close.length > 0;
    // Null for a text too long to read in time: its folds stay as the change left them.
    const tree = tr.docChanged || close.length > 0 ? treeOf(tr.state) : null;
    const now = new Map<number, Hidden>();
    let kept = was;
    if (tr.docChanged) {
      if (!moved && !tr.annotation(fromOutside)) kept = kept.update({ filter: (from, to) => !tr.changes.touchesRange(from + 1, to) });
      kept = kept.map(tr.changes);
    }
    for (const { from, to } of listOf(kept, doc.length)) {
      if (!tr.docChanged || !tree) { now.set(from, { from, to }); continue; }
      const line = doc.lineAt(from), whole = foldAt(tr.state, line, tree);
      if (!whole) continue;
      const end = Math.min(whole.to, doc.lineAt(to).to);
      // An item moved to the end of a folded one: that one shows what it has.
      if (end > line.to && !(moved && main.head > end && main.head <= whole.to)) now.set(line.to, { from: line.to, to: end });
    }
    for (const at of open) now.delete(doc.lineAt(at).to);
    for (const at of close) {
      const line = doc.lineAt(Math.min(at, doc.length)), whole = now.has(line.to) ? null : foldAt(tr.state, line, tree ?? syntaxTree(tr.state));
      if (whole) now.set(whole.from, whole);
    }
    // The cursor is never in hidden text. A selection may go over it.
    const shows = ({ from, to }: Hidden): boolean => (main.empty ? main.head > from && main.head <= to : [main.head, main.anchor].some((end) => end > from && end < to));
    return setOf([...now.values()].filter((one) => !shows(one)));
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const foldsOf = (state: EditorState): Hidden[] => listOf(state.field(folded, false) ?? Decoration.none, state.doc.length);
/** Where the folded lines start. */
export const foldedLines = (state: EditorState): number[] => foldsOf(state).map(({ from }) => state.doc.lineAt(from).from);
export const isFolded = (state: EditorState, line: Line): boolean => foldsOf(state).some(({ from }) => from === line.to);

/** Undoing a move folds again what it had folded. */
const undoneMoves = invertedEffects.of((tr) => {
  if (!tr.docChanged || !tr.effects.some((effect) => effect.is(closeFolds))) return [];
  const { doc } = tr.startState;
  const were = foldsOf(tr.startState).map(({ from, to }) => ({ from: doc.lineAt(from).from, to })).filter(({ from, to }) => tr.changes.touchesRange(from, to));
  return were.length > 0 ? [closeFolds.of(were.map(({ from }) => from))] : [];
});

/** A cursor that a key or a click would put in hidden text: over it, or back to the line that hides it. */
function besides(folds: readonly Hidden[], range: SelectionRange, was: number, end: number): SelectionRange {
  const { anchor, head, empty, goalColumn } = range;
  const fold = folds.find(({ from, to }) => head > from && head <= to);
  if (!fold || (head === fold.to && !empty)) return range;
  const forward = was <= fold.from && head < fold.to;
  if (!empty) return EditorSelection.range(anchor, forward ? fold.to : fold.from, goalColumn);
  return EditorSelection.cursor(forward && fold.to < end ? fold.to + 1 : fold.from, 0, undefined, goalColumn);
}

const aroundFolds = EditorState.transactionFilter.of((tr) => {
  const folds = foldsOf(tr.startState);
  if (folds.length === 0) return tr;
  if (tr.docChanged) {
    // Backspace below a fold or Delete before it would take hidden text away unseen.
    if (!tr.isUserEvent('delete') || tr.effects.some((effect) => effect.is(closeFolds)) || !tr.startState.selection.ranges.every(({ empty }) => empty)) return tr;
    const hit = folds.filter(({ from, to }) => tr.changes.touchesRange(from + 1, to));
    return hit.length > 0 ? { effects: openFolds.of(hit.map(({ from }) => from)) } : tr;
  }
  const event = tr.annotation(Transaction.userEvent);
  // Not a search or a jump to a heading: those show what they find.
  if (!tr.selection || (event !== 'select' && event !== 'select.pointer')) return tr;
  const was = tr.startState.selection.ranges, next = tr.selection.ranges;
  const ranges = next.map((range, at) => besides(folds, range, was.length === next.length ? was[at]!.head : range.head, tr.startState.doc.length));
  return ranges.every((range, at) => range === next[at]) ? tr : [tr, { selection: EditorSelection.create(ranges, tr.selection.mainIndex), sequential: true }];
});

const say = (text: string): StateEffect<string> => EditorView.announce.of(text);

/** Folds the lines at these places. A cursor in what they hide goes to the line that hides it. */
export function fold(view: EditorView, at: readonly number[]): boolean {
  const { state } = view, { doc } = state, tree = treeOf(state) ?? syntaxTree(state);
  const hidden = at.flatMap((one) => foldAt(state, doc.lineAt(one), tree) ?? []).filter(({ from }) => !isFolded(state, doc.lineAt(from)));
  if (hidden.length === 0) return false;
  const out = (pos: number): number => Math.min(pos, ...hidden.filter(({ from, to }) => pos > from && pos <= to).map(({ from }) => from));
  const selection = EditorSelection.create(state.selection.ranges.map(({ anchor, head }) => EditorSelection.range(out(anchor), out(head))), state.selection.mainIndex);
  view.dispatch({ effects: [closeFolds.of(hidden.map(({ from }) => from)), say('Folded')], ...(selection.eq(state.selection) ? {} : { selection }) });
  return true;
}

export function unfold(view: EditorView, at: readonly number[]): boolean {
  const lines = at.map((one) => view.state.doc.lineAt(one)).filter((line) => isFolded(view.state, line));
  if (lines.length === 0) return false;
  view.dispatch({ effects: [openFolds.of(lines.map(({ from }) => from)), say('Unfolded')] });
  return true;
}

/** The lines the cursors are about: of the item they are in, also from its second line of text. */
function linesAt({ state }: EditorView): { at: number[]; inList: boolean } {
  const tree = treeOf(state) ?? syntaxTree(state);
  let inList = false;
  const at = state.selection.ranges.map(({ head }) => {
    const line = state.doc.lineAt(head);
    let node: SyntaxNode | null = tree.resolveInner(line.from + /^[\s>]*/.exec(line.text)![0].length, 1);
    while (node && node.name !== 'ListItem') node = node.parent;
    if (node) inList = true;
    return node ? node.from : line.from;
  });
  return { at, inList };
}

// In a list the keys are taken either way: on a Mac they would else jump to the start or the end of the text.
export const foldHere: Command = (view) => { const { at, inList } = linesAt(view); return fold(view, at) || inList; };
export const unfoldHere: Command = (view) => { const { at, inList } = linesAt(view); return unfold(view, at) || inList; };
export const foldAll: Command = (view) => { const { doc } = view.state; return fold(view, Array.from({ length: doc.lines }, (_, at) => doc.line(at + 1).from)); };
export const unfoldAll: Command = (view) => unfold(view, foldedLines(view.state));

const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

class Arrow extends WidgetType {
  constructor(readonly closed: boolean) { super(); }
  override eq(other: Arrow): boolean { return other.closed === this.closed; }
  toDOM(view: EditorView): HTMLElement {
    const place = document.createElement('span');
    place.className = `cm-fold${this.closed ? ' is-closed' : ''}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    button.innerHTML = CHEVRON;
    button.setAttribute('aria-label', this.closed ? 'Unfold' : 'Fold');
    button.setAttribute('aria-expanded', String(!this.closed));
    // The cursor stays where the owner writes.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => (this.closed ? unfold : fold)(view, [view.posAtDOM(place)]));
    place.append(button);
    return place;
  }
  override ignoreEvent(): boolean { return true; }
}

/** An arrow before each line that can hide something. */
const arrows = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState) || update.state.field(folded) !== update.startState.field(folded, false)) this.decorations = this.build(update.view);
  }
  private build({ state, visibleRanges }: EditorView): DecorationSet {
    const found: Array<Range<Decoration>> = [], folds = new Map(foldsOf(state).map(({ from, to }) => [from, to])), tree = syntaxTree(state);
    let done = -1;
    for (const { from, to } of visibleRanges) {
      for (let at = Math.max(from, done + 1); at <= to;) {
        const line = state.doc.lineAt(at), hidden = folds.get(line.to);
        if (hidden !== undefined || foldAt(state, line, tree)) found.push(Decoration.widget({ widget: new Arrow(hidden !== undefined), side: -1 }).range(line.from + /^[\s>]*/.exec(line.text)![0].length));
        done = hidden ?? line.to;
        at = done + 1;
      }
    }
    return Decoration.set(found);
  }
}, { decorations: (plugin) => plugin.decorations });

/** Outliner's keys, and the usual ones of code editors. */
const keys = keymap.of([
  { key: 'Mod-ArrowUp', run: foldHere }, { key: 'Mod-ArrowDown', run: unfoldHere },
  { key: 'Ctrl-Shift-[', mac: 'Cmd-Alt-[', run: foldHere }, { key: 'Ctrl-Shift-]', mac: 'Cmd-Alt-]', run: unfoldHere },
  { key: 'Ctrl-Alt-[', run: foldAll }, { key: 'Ctrl-Alt-]', run: unfoldAll },
]);

export const folding: Extension = [folded, undoneMoves, aroundFolds, arrows, keys];

/** What was folded in each node when its text was last on screen, for as long as the page is open. */
const left = new Map<string, { text: string; at: readonly number[] }>();

export function rememberFolds(id: string, state: EditorState): void {
  if (!state.field(folded, false)) return;
  const at = foldedLines(state);
  if (at.length > 0) left.set(id, { text: state.doc.toString(), at }); else left.delete(id);
}

/** Folds it again, also where the text has changed since. */
export function recallFolds(id: string, state: EditorState): StateEffect<unknown> | null {
  const was = left.get(id);
  if (!was) return null;
  const changes = ChangeSet.of(differences(was.text, state.doc.toString()), was.text.length);
  return closeFolds.of(was.at.flatMap((at) => (changes.touchesRange(at) === 'cover' ? [] : [changes.mapPos(at, 1)])));
}

export const forgetFolds = (): void => left.clear();
