import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Range } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { decodeString } from 'micromark-util-decode-string';
import { drawnBlocks } from './blocks.js';
import { comments, inComment } from './comments.js';
import type { DrawHost } from './draw.js';
import { isLink, isWritten, redraw } from './marks.js';
import { IMAGE, imagePaths, imageSrc, sized } from './read.js';

/**
 * Images drawn in the text (#989), as in Obsidian's Live Preview. Each shows as it is written while the cursor is
 * in it, with the picture below. The text itself is never changed by it. What takes whole lines, as a table does,
 * is in `blocks.tsx`.
 */

class Picture extends WidgetType {
  /** `paths`: where the file may be, best first. `below`: under its text, which is being written. */
  constructor(readonly paths: readonly string[], readonly label: string, readonly below: boolean) { super(); }
  override eq(other: Picture): boolean { return other.label === this.label && other.below === this.below && other.paths.join('\n') === this.paths.join('\n'); }

  toDOM(view: EditorView): HTMLElement {
    const place = document.createElement('span'), { alt, width, height } = sized(this.label);
    place.className = `cm-picture${this.below ? ' is-below' : ''}`;
    const image = document.createElement('img');
    image.className = 'wa-image';
    image.alt = alt || this.paths[0]!;
    image.draggable = false;
    if (width) image.width = width;
    if (height) image.height = height;
    let tried = 0;
    image.addEventListener('load', () => view.requestMeasure());
    image.addEventListener('error', () => {
      if (++tried < this.paths.length) { image.src = imageSrc(this.paths[tried]!); return; }
      const missing = document.createElement('span');
      missing.className = 'wa-dim';
      missing.textContent = `${image.alt} (image not found)`;
      image.replaceWith(missing);
      view.requestMeasure();
    });
    image.src = imageSrc(this.paths[0]!);
    place.append(image);
    return place;
  }
  /** A click puts the cursor at it, and shows how it is written. */
  override ignoreEvent(): boolean { return false; }
}

const EMBED = /!\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g;

/** A table that shows as text shows all of its text. */
export function inTable(state: EditorState, at: number): boolean {
  for (let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) if (node.name === 'Table') return true;
  return false;
}

const pictures = (host: DrawHost): Extension => ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || syntaxTree(update.state) !== syntaxTree(update.startState)
      || update.transactions.some((transaction) => transaction.effects.some((effect) => effect.is(redraw)))) this.decorations = this.build(update.view);
  }
  private build(view: EditorView): DecorationSet {
    const { state } = view, found = new Map<number, Range<Decoration>>();
    const show = (from: number, to: number, paths: readonly string[], label: string): void => {
      if (inComment(state, from)) return;
      const written = isWritten(view, from, to), widget = new Picture(paths, label, written);
      found.set(from, written ? Decoration.widget({ widget, side: 1 }).range(to) : Decoration.replace({ widget }).range(from, to));
    };
    for (const { from, to } of view.visibleRanges) {
      for (const match of state.sliceDoc(from, to).matchAll(EMBED)) {
        const at = from + match.index, name = match[1]!.replace(/\\$/, '').trim();
        if (IMAGE.test(name) && isLink(state, at + 1) && state.sliceDoc(at - 1, at) !== '\\' && !inTable(state, at)) show(at, at + match[0].length, [name], match[2] ?? '');
      }
      syntaxTree(state).iterate({ from, to, enter: ({ name, node }) => {
        if (name === 'Table') return false;
        if (name !== 'Image') return;
        const marks = node.getChildren('LinkMark'), url = node.getChild('URL');
        if (!url || marks.length < 2) return;
        const src = decodeString(state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '')), paths = imagePaths(src, host.path());
        // One of another site isn't fetched, so a node can't tell it that it was read. It stays as it is written.
        // So does one with a label of several lines: no line break can be replaced here.
        if (paths && state.doc.lineAt(node.from).to >= node.to && IMAGE.test(paths[0]!)) show(node.from, node.to, paths, state.sliceDoc(marks[0]!.to, marks[1]!.from));
      } });
    }
    return Decoration.set([...found.values()], true);
  }
}, { decorations: (plugin) => plugin.decorations });

export const drawnParts = (host: DrawHost): Extension => [comments, pictures(host), drawnBlocks(host)];
