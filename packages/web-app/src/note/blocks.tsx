import { syntaxTree } from '@codemirror/language';
import { searchPanelOpen } from '@codemirror/search';
import { StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, keymap, WidgetType, type Command, type DecorationSet } from '@codemirror/view';
import { TaskChipProvider, type PreviewRef } from '@vault/viz-ui';
import { chips } from '../lib/chips.js';
import { inComment } from './comments.js';
import { draw, undraw, type DrawHost } from './draw.js';
import { isNode } from './embed.js';
import { isLink } from './marks.js';
import { ReadNote } from './read.js';

/**
 * Tables, callouts, diagrams and embedded nodes drawn in the text (#989), as in Obsidian's Live Preview: whole lines, which
 * show as they are written while the cursor is in them. The text itself is never changed by it.
 */

type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];
type Kind = 'table' | 'callout' | 'diagram' | 'embed';
interface Block { kind: Kind; from: number; to: number }

/** A line that embeds a node and has nothing else. */
const EMBED = /^ {0,3}!\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\][ \t]*$/;
const CALLOUT = /^ {0,3}>[ \t]*\[![A-Za-z][\w-]*\]/;

/** Where the text of a cell starts in a line of a table; at its end when the line has fewer. */
function cellStart(line: string, cell: number): number {
  let at = /^\s*\|?/.exec(line)![0].length;
  for (let n = 0; n < cell; n++) {
    while (at < line.length && line[at] !== '|') at += line[at] === '\\' ? 2 : 1;
    if (at < line.length - 1) at++;
  }
  const space = /^[ \t]*/.exec(line.slice(at))![0].length;
  // In an empty one after its first space.
  return Math.min(line.length, at + (line[at + space] === '|' || at + space >= line.length ? Math.min(space, 1) : space));
}

/** Where the text starts in a line of a block, for the cursor that comes to it. */
const lineStart = (kind: Kind, line: string): number => (kind === 'table' ? cellStart(line, 0) : kind === 'diagram' || kind === 'embed' ? 0 : /^[\s>]*(?:\[![\w-]+\][+-]?[ \t]*)?/.exec(line)![0].length);

/** The place in a table's text that was pressed: the cell. */
function inTableText(text: string, on: Element): number {
  const cell = on.closest<HTMLTableCellElement>('td, th'), row = cell?.closest('tr'), lines = text.split('\n');
  // Its second line says how the columns stand, and isn't drawn.
  const line = Math.min(lines.length - 1, row && row.rowIndex > 0 ? row.rowIndex + 1 : 0);
  return lines.slice(0, line).reduce((at, one) => at + one.length + 1, 0) + cellStart(lines[line]!, cell?.cellIndex ?? 0);
}

/** The letter under the mouse: the text it is in, and how far. */
function letterAt({ clientX, clientY }: MouseEvent, { ownerDocument: page }: Element): { node: Node; offset: number } | null {
  const found = page.caretPositionFromPoint?.(clientX, clientY);
  if (found) return { node: found.offsetNode, offset: found.offset };
  const range = page.caretRangeFromPoint?.(clientX, clientY);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/** The place in a callout's or a diagram's text that was pressed. What is drawn doesn't say where it is written, so its
 *  words are looked for in the text: the third "North" that is drawn is the third one written. */
function inText(kind: Kind, text: string, on: Element, place: HTMLElement, event: MouseEvent): number {
  // In a diagram past its fence.
  const letter = letterAt(event, place), first = kind === 'diagram' ? text.indexOf('\n') + 1 : lineStart(kind, text.split('\n')[0]!);
  const node = letter && place.contains(letter.node) ? letter.node : [...on.childNodes].find(({ nodeType }) => nodeType === 3), value = node?.nodeValue ?? '';
  const pressed = letter && node === letter.node ? letter.offset : 0;
  if (!node) return first;
  /** Where the piece of the drawn text around the letter is written, if it is. */
  const written = (from: number, piece: string): number | null => {
    if (piece === '') return null;
    let nth = value.slice(0, from).split(piece).length - 1;
    const walk = place.ownerDocument.createTreeWalker(place, NodeFilter.SHOW_TEXT, (one) => (one.parentElement?.closest('style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    for (let one = walk.nextNode(); one && one !== node; one = walk.nextNode()) nth += one.nodeValue!.split(piece).length - 1;
    let at = text.indexOf(piece, first);
    for (let next = at; nth > 0 && next >= 0; nth--) { next = text.indexOf(piece, next + piece.length); if (next >= 0) at = next; }
    return at < 0 ? null : at + Math.min(piece.length, Math.max(0, pressed - from));
  };
  // Only the line that was pressed: where a line ends in it, the text has the marks of the quote before the next.
  const start = pressed === 0 ? 0 : value.lastIndexOf('\n', pressed - 1) + 1, line = value.slice(start).split('\n')[0]!;
  // Or else only the word there, or the one before: `&amp;` and `\*` are written otherwise than they are drawn.
  const words = [...value.matchAll(/[\p{L}\p{N}]+/gu)], near = words.find((one) => pressed >= one.index && pressed <= one.index + one[0].length) ?? words.filter((one) => one.index < pressed).pop();
  return written(start + line.length - line.trimStart().length, line.trim()) ?? (near ? written(near.index, near[0]) : null) ?? first;
}

/** What each place shows now. */
const shown = new WeakMap<HTMLElement, BlockView>(), sizes = new WeakMap<HTMLElement, ResizeObserver>();
/** A text with none of its tasks done. */
const undone = (text: string): string => text.replace(/^([\s>]*(?:[-*+]|\d+[.)])[ \t]+\[)[xX](?=\])/gm, '$1 ');

class BlockView extends WidgetType {
  /** `addresses`: what the text says elsewhere about links written `[page][1]`. `below`: under its text, which may be being written. */
  constructor(readonly kind: Kind, readonly text: string, readonly addresses: string, readonly path: string, readonly host: DrawHost, readonly below = false) { super(); }
  override eq(other: BlockView): boolean { return other.kind === this.kind && other.text === this.text && other.addresses === this.addresses && other.path === this.path; }
  override get estimatedHeight(): number { const lines = this.text.split('\n').length; return this.kind === 'table' ? (lines - 1) * 32 + 8 : this.kind === 'diagram' || this.kind === 'embed' ? 320 : lines * 25 + 24; }

  toDOM(view: EditorView): HTMLElement {
    const place = document.createElement('div');
    place.className = `cm-drawn is-${this.kind}`;
    shown.set(place, this);
    place.addEventListener('mousedown', (event) => {
      const on = event.target as Element;
      // What a file in it says opens in a dialog, whose text can be selected.
      if (on.closest('dialog')) return;
      event.preventDefault();
      // A link, a chip, a picture's own button or a title that folds does what it does everywhere.
      if (event.button !== 0 || on.closest('a, button, input, summary, .vz-chip')) return;
      // An embed is written on one line, and has nothing in it that is in this text.
      if (this.kind === 'embed') { view.dispatch({ selection: { anchor: view.state.doc.lineAt(view.posAtDOM(place)).to }, userEvent: 'select' }); view.focus(); return; }
      const { kind, text } = shown.get(place)!, at = kind === 'table' ? inTableText(text, on) : inText(kind, text, on, place, event);
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, view.posAtDOM(place) + at) }, userEvent: 'select' });
      view.focus();
    });
    // Folded, or with its diagram drawn, it is another height.
    if (typeof ResizeObserver !== 'undefined') { const one = new ResizeObserver(() => view.requestMeasure()); one.observe(place); sizes.set(place, one); }
    // The name of a node being typed isn't looked up at every letter.
    if (this.below) setTimeout(() => { if (place.isConnected) this.show(place, view); }, 500); else this.show(place, view);
    return place;
  }
  /** Where only a task was ticked the place stays, with what was unfolded in it and the focus. */
  override updateDOM(place: HTMLElement, view: EditorView): boolean {
    const was = shown.get(place);
    if (this.kind !== 'callout' || was?.kind !== 'callout' || was.addresses !== this.addresses || was.path !== this.path || undone(was.text) !== undone(this.text)) return false;
    shown.set(place, this);
    this.show(place, view);
    return true;
  }
  private show(place: HTMLElement, view: EditorView): void {
    const open = (ref: PreviewRef): void => { if ('title' in ref) this.host.open(ref.heading === undefined ? ref.title : `${ref.title}#${ref.heading}`); };
    draw(place, view, this.host, <TaskChipProvider source={chips}><ReadNote text={`${this.text}\n\n${this.addresses}`} path={this.path} onOpen={open} onHeading={(heading) => this.host.open(`#${heading}`)} onTick={(box) => this.tick(box, place, view)} /></TaskChipProvider>);
  }
  /** Ticks the task whose box was pressed: the third box that is drawn is the third one written. */
  private tick(box: HTMLInputElement, place: HTMLElement, view: EditorView): void {
    const from = view.posAtDOM(place), marks: number[] = [], boxes = [...place.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:enabled')];
    syntaxTree(view.state).iterate({ from, to: Math.min(view.state.doc.length, from + this.text.length), enter: ({ name, from: at }) => { if (name === 'TaskMarker') marks.push(at + 1); } });
    const at = marks[boxes.indexOf(box)];
    // Where the two don't agree on what is a task, its text shows, to change by hand.
    if (at === undefined || marks.length !== boxes.length) { view.dispatch({ selection: { anchor: from }, userEvent: 'select' }); view.focus(); return; }
    view.dispatch({ changes: { from: at, to: at + 1, insert: view.state.sliceDoc(at, at + 1) === ' ' ? 'x' : ' ' }, userEvent: 'input' });
  }
  override destroy(place: HTMLElement): void { sizes.get(place)?.disconnect(); undraw(place); }
  override ignoreEvent(): boolean { return true; }
}

const focused = StateEffect.define<boolean>();
interface Found { at: readonly Block[]; addresses: string }
/** `shows`: the cursor counts. It doesn't while the editor hasn't the focus, unless its search has: what that finds has to be seen. */
interface Blocks extends Found { focus: boolean; shows: boolean; drawn: DecorationSet }
const asText = Decoration.line({ class: 'cm-table-text' });

/** Code that is a diagram, once its fence is closed and there is something in it. */
function isDiagram({ doc }: EditorState, node: SyntaxNode): boolean {
  const info = node.getChild('CodeInfo');
  return info !== null && /^mermaid$/i.test(doc.sliceString(info.from, info.to).trim()) && node.getChildren('CodeMark').length === 2 && node.getChild('CodeText') !== null;
}

/** The blocks of the text that are in no list or quote: those have the marks of these on each line. With the lines like `[1]: address`. Nothing of what is in a comment. */
function blocksOf(state: EditorState): Found {
  const { doc } = state, at: Block[] = [], addresses: string[] = [];
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    const { name } = node, line = doc.lineAt(node.from), hidden = inComment(state, node.from);
    if (name === 'LinkReference' && !hidden) addresses.push(doc.sliceString(node.from, node.to));
    const kind = name === 'Table' ? 'table' : name === 'Blockquote' && CALLOUT.test(line.text) ? 'callout' : name === 'FencedCode' && isDiagram(state, node) ? 'diagram' : null;
    if (kind && !hidden) at.push({ kind, from: line.from, to: doc.lineAt(node.to).to });
    // A comment may end in the middle of a paragraph.
    if (name === 'Paragraph') for (let one = line; ; one = doc.line(one.number + 1)) {
      const title = EMBED.exec(one.text)?.[1], start = one.from + one.text.indexOf('!');
      if (title !== undefined && isNode(title.trim()) && isLink(state, start) && !inComment(state, start)) at.push({ kind: 'embed', from: one.from, to: one.to });
      if (one.to >= node.to) break;
    }
  }
  return { at, addresses: addresses.join('\n') };
}

const blockField = (host: DrawHost): StateField<Blocks> => {
  const make = (state: EditorState, { at, addresses }: Found, focus: boolean): Blocks => {
    const { doc, selection: { ranges } } = state, found: Array<Range<Decoration>> = [], shows = focus || searchPanelOpen(state);
    for (const { kind, from, to } of at) {
      const written = shows && ranges.some((range) => (range.empty ? range.head >= from && range.head <= to : [range.from, range.to].some((end) => end > from && end < to)));
      const widget = (): BlockView => new BlockView(kind, doc.sliceString(from, to), kind === 'embed' ? '' : addresses, host.path(), host, written);
      if (!written) found.push(Decoration.replace({ widget: widget(), block: true }).range(from, to));
      // The node stays in sight below the line that names it.
      else if (kind === 'embed') found.push(Decoration.widget({ widget: widget(), block: true, side: 1 }).range(to));
      else if (kind === 'table') for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) { found.push(asText.range(line.from)); if (line.to >= to) break; }
    }
    return { at, addresses, focus, shows, drawn: Decoration.set(found, true) };
  };
  return StateField.define<Blocks>({
    create: (state) => make(state, blocksOf(state), false),
    update(was, tr) {
      const focus = tr.effects.reduce((now, effect) => (effect.is(focused) ? effect.value : now), was.focus);
      const other = tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState);
      if (!other && !tr.selection && (focus || searchPanelOpen(tr.state)) === was.shows) return focus === was.focus ? was : { ...was, focus };
      const now = other ? blocksOf(tr.state) : was;
      return now.at.length === 0 && was.at.length === 0 ? { ...now, focus, shows: focus || searchPanelOpen(tr.state), drawn: was.drawn } : make(tr.state, now, focus);
    },
    provide: (field) => EditorView.decorations.from(field, ({ drawn }) => drawn),
  });
};

/** Up and Down go into a drawn block, where the editor would step over it. */
const into = (field: StateField<Blocks>, down: boolean): Command => (view) => {
  const { state } = view, { doc, selection: { main } } = state, line = doc.lineAt(main.head);
  const block = state.field(field, false)?.at.find(({ from, to }) => (down ? from === line.to + 1 : to === line.from - 1));
  if (!block || !main.empty) return false;
  // Not from a wrapped line that goes on.
  const next = view.moveVertically(main, down).head;
  if (next >= line.from && next <= line.to && next !== main.head) return false;
  const row = doc.lineAt(down ? block.from : block.to);
  view.dispatch({ selection: { anchor: row.from + lineStart(block.kind, row.text) }, scrollIntoView: true, userEvent: 'select' });
  return true;
};

export function drawnBlocks(host: DrawHost): Extension {
  const field = blockField(host);
  return [field, EditorView.focusChangeEffect.of((_state, focusing) => focused.of(focusing)), keymap.of([{ key: 'ArrowDown', run: into(field, true) }, { key: 'ArrowUp', run: into(field, false) }])];
}
