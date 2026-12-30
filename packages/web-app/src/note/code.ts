import { syntaxTree } from '@codemirror/language';
import type { Extension, Range } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { copyCode } from './code-block.js';
import { isWritten, redraw } from './marks.js';

/**
 * Code in the text (#989), as in Obsidian's Live Preview: a block in its colors, to write in where it stands. Its
 * fences show only while the cursor is in it; else the first line has the language and a button that copies the code.
 * The text itself is never changed by it.
 */

/** Code as it is without its fences: of as many spaces as stand before the first of them, none are part of it. */
const without = (code: string, spaces: number): string => (spaces === 0 ? code : code.replace(new RegExp(`^ {1,${spaces}}`, 'gm'), ''));

/** Lucide (ISC). */
const COPY = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

class Copy extends WidgetType {
  constructor(readonly language: string, readonly code: string) { super(); }
  override eq(other: Copy): boolean { return other.language === this.language && other.code === this.code; }
  toDOM(): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'wa-code-copy';
    button.tabIndex = -1;
    button.setAttribute('aria-label', 'Copy the code');
    button.innerHTML = `<span></span>${COPY}`;
    button.firstElementChild!.textContent = this.language;
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => copyCode(this.code));
    return button;
  }
  override ignoreEvent(): boolean { return true; }
}

const gone = Decoration.mark({ class: 'cm-gone' }), codeLine = (more: string): Decoration => Decoration.line({ class: `cm-codeblock${more}` });
const LINES = new Map(['', ' is-first', ' is-last', ' is-first is-last'].map((more) => [more, codeLine(more)]));

export const codeBlocks: Extension = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || syntaxTree(update.state) !== syntaxTree(update.startState)
      || update.transactions.some((transaction) => transaction.effects.some((effect) => effect.is(redraw)))) this.decorations = this.build(update.view);
  }
  private build(view: EditorView): DecorationSet {
    const { state } = view, { doc } = state, found: Array<Range<Decoration>> = [], seen = new Set<number>(), drawn = new Set<number>();
    for (const { from, to } of view.visibleRanges) {
      syntaxTree(state).iterate({ from, to, enter: ({ name, node }) => {
        if (name !== 'FencedCode' && name !== 'CodeBlock') return;
        // In a list or a quote its lines have their own look already; there it gets only its letters.
        const nested = node.parent?.parent != null, first = doc.lineAt(node.from), last = doc.lineAt(node.to);
        for (let n = Math.max(first.number, doc.lineAt(from).number); n <= last.number; n++) {
          const line = doc.line(n);
          if (line.from > to) break;
          if (seen.has(n)) continue;
          seen.add(n);
          found.push(nested ? codeLine(' is-inner').range(line.from) : LINES.get(`${n === first.number ? ' is-first' : ''}${n === last.number ? ' is-last' : ''}`)!.range(line.from));
        }
        const fences = node.getChildren('CodeMark'), open = fences[0], close = fences[1];
        if (nested || !open || !close || drawn.has(node.from) || isWritten(view, first.from, last.to)) return false;
        drawn.add(node.from);
        const info = node.getChild('CodeInfo'), start = Math.min(first.to + 1, last.from);
        found.push(gone.range(first.from, first.to), gone.range(last.from, last.to));
        found.push(Decoration.widget({ widget: new Copy(info ? /^\S*/.exec(doc.sliceString(info.from, info.to))![0].toLowerCase() : '', without(doc.sliceString(start, Math.max(start, last.from - 1)), open.from - first.from)), side: 1 }).range(first.to));
        return false;
      } });
    }
    return Decoration.set(found, true);
  }
}, { decorations: (plugin) => plugin.decorations });
