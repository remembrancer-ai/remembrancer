import { syntaxTree } from '@codemirror/language';
import { StateEffect, type EditorState, type Extension, type Range, type SelectionRange } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { headingIn, splitAlias, wikilinkParts } from '@vault/chat-ui/markdown';
import { decodeString } from 'micromark-util-decode-string';

/**
 * The marks of Markdown, hidden except where the cursor is (#989), as in Obsidian's Live Preview: `**`, `#`,
 * `>`, `[[ ]]` and the addresses of links. The text itself is never changed by it.
 */

type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

/** Has what is drawn in the text looked at again, when nothing in the text or the selection changed. */
export const redraw = StateEffect.define<null>();

/** The app wrote this, and it is done: the cursor it left at its edge isn't writing in it before it moves or types. */
export const finished = StateEffect.define<null>();

/**
 * Where the owner is writing: nowhere while the editor hasn't the focus. While a mouse button is down it stays
 * where it was, so that marks which come up don't move the text under the mouse.
 */
const writing = ViewPlugin.fromClass(class {
  ranges: readonly SelectionRange[] = [];
  held = false;
  private done = false;
  private readonly release: () => void;
  constructor(readonly view: EditorView) {
    this.ranges = view.hasFocus ? view.state.selection.ranges : [];
    // Later, after the editor's own work on it.
    this.release = () => { if (this.held) setTimeout(() => { if (!this.held) return; this.held = false; view.dispatch({ effects: redraw.of(null) }); }); };
    for (const name of ['mouseup', 'dragend'] as const) view.dom.ownerDocument.addEventListener(name, this.release);
  }
  update({ view, state, changes, docChanged, selectionSet, focusChanged, transactions }: ViewUpdate): void {
    if (transactions.some(({ effects }) => effects.some((effect) => effect.is(finished)))) this.done = true;
    else if (docChanged || selectionSet) this.done = false;
    // Let go in another window, it is never heard of here.
    if (focusChanged && !view.hasFocus) this.held = false;
    if (!this.held) this.ranges = view.hasFocus && !this.done ? state.selection.ranges : [];
    else if (docChanged) this.ranges = this.ranges.map((range) => range.map(changes));
  }
  destroy(): void {
    this.held = false;
    for (const name of ['mouseup', 'dragend'] as const) this.view.dom.ownerDocument.removeEventListener(name, this.release);
  }
}, { eventHandlers: { mousedown(event) { if (event.button === 0 && !followed(event)) this.held = true; return false; } } });

/** Whether a part of the text is being written: the cursor is in it or at its edge, or a selection ends inside
 *  it. One that a selection goes over stays as it is, so the text doesn't move under the mouse. */
export function isWritten(view: EditorView, from: number, to: number): boolean {
  return (view.plugin(writing)?.ranges ?? []).some((range) => (range.empty ? range.head >= from && range.head <= to : [range.from, range.to].some((end) => end > from && end < to)));
}

/** Whether what looks like a link is one: not in code, HTML or a comment, and its bracket not escaped. */
export function isLink(state: EditorState, from: number): boolean {
  if (state.sliceDoc(from - 1, from) === '\\') return false;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(from, 1); node; node = node.parent) if (/Code|HTML|Comment|URL/.test(node.name)) return false;
  return true;
}

class TaskBox extends WidgetType {
  constructor(readonly done: boolean) { super(); }
  override eq(other: TaskBox): boolean { return other.done === this.done; }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.done;
    box.className = 'cm-task';
    box.setAttribute('aria-label', this.done ? 'Done' : 'To do');
    // On a click, not on the press: an item is dragged by its box too.
    box.addEventListener('click', (event) => {
      event.preventDefault();
      const at = view.posAtDOM(box);
      view.dispatch({ changes: { from: at + 1, to: at + 2, insert: this.done ? ' ' : 'x' }, userEvent: 'input' });
    });
    return box;
  }
  override ignoreEvent({ type }: Event): boolean { return type !== 'mousedown'; }
}

class Rule extends WidgetType {
  override eq(): boolean { return true; }
  toDOM(): HTMLElement { const line = document.createElement('span'); line.className = 'cm-rule'; return line; }
  /** A click puts the cursor on it, and shows how it is written. */
  override ignoreEvent(): boolean { return false; }
}

// Without size rather than taken out: where something is taken out a line may break, and the comma after bold text went to the next one.
const hidden = Decoration.mark({ class: 'cm-gone' }), rule = Decoration.replace({ widget: new Rule() }), bullet = Decoration.mark({ class: 'cm-bullet' });
const box = { open: Decoration.replace({ widget: new TaskBox(false) }), done: Decoration.replace({ widget: new TaskBox(true) }) };
const quoted = [1, 2, 3, 4, 5, 6].map((depth) => Decoration.line({ class: 'cm-quoted', attributes: { style: `--depth: ${depth}` } }));
/** A link drawn without its marks: a click follows it. `address` or `node` says where to. */
const follows = (kind: 'address' | 'node', to: string): Decoration => Decoration.mark({ class: 'cm-follow', attributes: { [`data-${kind}`]: to } });

const WRAPS = new Set(['Emphasis', 'StrongEmphasis', 'Strikethrough', 'Highlight', 'InlineCode', 'Autolink']);
const WIKILINK = /\[\[([^\]\n]+)\]\]/g;
/** What a link may open: a page, a message or another app's own link, never a script. */
const ADDRESS = /^(?:https?|mailto|tel|obsidian):/i;
/** Where an address goes that stands in the text as it is: one of a person or a page can do without what comes first. */
const whole = (address: string): string => (/^www\./i.test(address) ? `http://${address}` : /^[^\s:/]+@/.test(address) ? `mailto:${address}` : address);

/** Where a link goes, from what is between its brackets: the node and the heading in it as written, or `#Heading`
 *  alone for one of the same text. Null when it goes nowhere, as to a block of the same text. */
export function linkGoes(inner: string): string | null {
  const { written } = splitAlias(inner);
  return wikilinkParts(inner).target !== '' || headingIn(written) !== null ? written : null;
}

export function hiddenMarks({ isChip }: { isChip: (target: string) => boolean }): Extension {
  return [writing, ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || syntaxTree(update.state) !== syntaxTree(update.startState)
        || update.transactions.some((transaction) => transaction.effects.some((effect) => effect.is(redraw)))) this.decorations = this.build(update.view);
    }

    private build(view: EditorView): DecorationSet {
      const { state } = view, { doc } = state;
      const found: Array<Range<Decoration>> = [];
      const hide = (from: number, to: number): void => { if (to > from) found.push(hidden.range(from, to)); };
      const follow = (from: number, to: number, address: string): void => { if (ADDRESS.test(address)) found.push(follows('address', address).range(from, to)); };
      const quotes = new Map<number, number>(), seen = new Set<string>();
      for (const { from, to } of view.visibleRanges) {
        syntaxTree(state).iterate({ from, to, enter: (ref) => {
          const { name, node } = ref, key = `${name} ${ref.from}`;
          // One that reaches over a fold is met on both sides of it.
          if (seen.has(key)) return;
          seen.add(key);
          if (WRAPS.has(name)) {
            const first = node.firstChild, last = node.lastChild;
            if (!first || !last || last.from <= first.to || isWritten(view, ref.from, ref.to)) return;
            hide(first.from, first.to);
            hide(last.from, last.to);
            if (name === 'Autolink') follow(first.to, last.from, whole(doc.sliceString(first.to, last.from)));
          } else if (name === 'URL') {
            // One that stands in the text by itself.
            if (!/^(?:Link|Image|Autolink|LinkReference)$/.test(node.parent?.name ?? '') && !isWritten(view, ref.from, ref.to)) follow(ref.from, ref.to, whole(doc.sliceString(ref.from, ref.to)));
          } else if (/^ATXHeading\d$/.test(name)) {
            const line = doc.lineAt(ref.from), marks = node.getChildren('HeaderMark'), start = marks[0]!;
            const end = marks.length > 1 ? marks.at(-1)!.from : ref.to;
            const text = doc.sliceString(start.to, end);
            if (text.trim() === '' || isWritten(view, line.from, line.to)) return;
            hide(start.from, start.to + (text.length - text.trimStart().length));
            if (marks.length > 1) hide(start.to + text.trimEnd().length, ref.to);
          } else if (name === 'Link') {
            const marks = node.getChildren('LinkMark'), url = node.getChild('URL'), close = marks[1];
            // `[text]` alone, or with a label, has no address here to hide.
            if (!url || !close || close.from <= marks[0]!.to || isWritten(view, ref.from, ref.to)) return;
            hide(marks[0]!.from, marks[0]!.to);
            hide(close.from, ref.to);
            // As written it may have `&amp;` and backslashes in it, which aren't part of where it goes.
            follow(marks[0]!.to, close.from, decodeString(doc.sliceString(url.from, url.to).replace(/^<|>$/g, '')));
          } else if (name === 'Escape') {
            if (!isWritten(view, ref.from, ref.to)) hide(ref.from, ref.from + 1);
          } else if (name === 'QuoteMark') {
            const line = doc.lineAt(ref.from);
            // One after a bullet has no edge of its own to draw.
            if (!/^[\s>]*$/.test(line.text.slice(0, ref.from - line.from))) return;
            quotes.set(line.from, (quotes.get(line.from) ?? 0) + 1);
            if (!isWritten(view, line.from, line.to)) hide(ref.from, ref.to + (doc.sliceString(ref.to, ref.to + 1) === ' ' ? 1 : 0));
          } else if (name === 'HorizontalRule') {
            if (!isWritten(view, ref.from, ref.to)) found.push(rule.range(ref.from, ref.to));
          } else if (name === 'ListMark' && node.parent?.parent?.name === 'BulletList') {
            const task = node.parent.getChild('Task')?.getChild('TaskMarker');
            if (task && doc.lineAt(task.from).from === doc.lineAt(ref.from).from && !isWritten(view, ref.from, task.to)) hide(ref.from, task.from);
            else found.push(bullet.range(ref.from, ref.to));
          } else if (name === 'TaskMarker') {
            const mark = node.parent?.parent?.getChild('ListMark');
            if (!isWritten(view, mark?.from ?? ref.from, ref.to)) found.push((/x/i.test(doc.sliceString(ref.from, ref.to)) ? box.done : box.open).range(ref.from, ref.to));
          }
        } });
        const text = doc.sliceString(from, to);
        for (const match of text.matchAll(WIKILINK)) {
          const at = from + match.index, end = at + match[0].length, inner = match[1]!;
          const { target, text: shown } = wikilinkParts(inner);
          if (text[match.index - 1] === '!' || shown === '' || !isLink(state, at) || isWritten(view, at, end) || isChip(target)) continue;
          const bar = inner.indexOf('|'), alias = bar >= 0 && inner.slice(bar + 1).trim() === shown;
          const start = at + 2 + inner.indexOf(shown, alias ? bar + 1 : 0);
          hide(at, start);
          hide(start + shown.length, end);
          const to = linkGoes(inner);
          if (to !== null) found.push(follows('node', to).range(start, start + shown.length));
        }
      }
      for (const [line, depth] of quotes) found.push(quoted[Math.min(depth, quoted.length) - 1]!.range(line));
      return Decoration.set(found, true);
    }
  }, { decorations: (plugin) => plugin.decorations })];
}

/** The drawn link that was pressed, and where it goes. */
export function followed(event: MouseEvent): { address: string } | { node: string } | null {
  const link = (event.target as Element | null)?.closest?.<HTMLElement>('.cm-follow');
  const { address, node } = link?.dataset ?? {};
  return address !== undefined ? { address } : node !== undefined ? { node } : null;
}
