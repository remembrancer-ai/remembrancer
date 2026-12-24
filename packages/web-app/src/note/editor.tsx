import { useEffect, useRef, type RefObject } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Annotation, Compartment, EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { apply, block, difference, lines, wrap } from './commands.js';

/** A change that came from outside: shown, never sent back as typing. */
const fromOutside = Annotation.define<boolean>();

const formatted = HighlightStyle.define([
  { tag: tags.heading1, class: 'cm-h1' }, { tag: tags.heading2, class: 'cm-h2' }, { tag: tags.heading3, class: 'cm-h3' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: 'cm-h4' },
  { tag: tags.strong, class: 'cm-strong' }, { tag: tags.emphasis, class: 'cm-em' }, { tag: tags.strikethrough, class: 'cm-strike' },
  { tag: tags.monospace, class: 'cm-code' }, { tag: [tags.link, tags.url], class: 'cm-link' }, { tag: tags.quote, class: 'cm-quote' },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator], class: 'cm-mark' },
]);

const WIKILINK = /!?\[\[([^\]\n]+)\]\]/g;
const wikilinks = new MatchDecorator({ regexp: WIKILINK, decoration: Decoration.mark({ class: 'cm-wikilink' }) });
const wikilinkMarks = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = wikilinks.createDeco(view); }
  update(update: ViewUpdate) { this.decorations = wikilinks.updateDeco(update, this.decorations); }
}, { decorations: (plugin) => plugin.decorations });

class TaskBox extends WidgetType {
  constructor(readonly done: boolean) { super(); }
  override eq(other: TaskBox) { return other.done === this.done; }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.done;
    box.className = 'cm-task';
    box.setAttribute('aria-label', this.done ? 'Done' : 'To do');
    box.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const at = view.posAtDOM(box);
      view.dispatch({ changes: { from: at + 1, to: at + 2, insert: this.done ? ' ' : 'x' }, userEvent: 'input' });
    });
    return box;
  }
  override ignoreEvent() { return true; }
}

/** `[ ]` as a box to tick, except on the line being written. */
const taskBoxes = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || update.selectionSet || syntaxTree(update.state) !== syntaxTree(update.startState)) this.decorations = this.build(update.view);
  }
  build(view: EditorView): DecorationSet {
    const found: Array<Range<Decoration>> = [];
    const writing = new Set(view.state.selection.ranges.map((range) => view.state.doc.lineAt(range.head).number));
    for (const { from, to } of view.visibleRanges) {
      syntaxTree(view.state).iterate({ from, to, enter: (node) => {
        if (node.name !== 'TaskMarker' || (view.hasFocus && writing.has(view.state.doc.lineAt(node.from).number))) return;
        found.push(Decoration.replace({ widget: new TaskBox(/x/i.test(view.state.sliceDoc(node.from, node.to))) }).range(node.from, node.to));
      } });
    }
    return Decoration.set(found, true);
  }
}, { decorations: (plugin) => plugin.decorations });

/** The wikilink around a position: the note it names. */
export function wikilinkAt(line: string, column: number): string | null {
  for (const match of line.matchAll(WIKILINK)) {
    if (column < match.index || column > match.index + match[0].length) continue;
    return match[1]!.split('|')[0]!.split('#')[0]!.trim() || null;
  }
  return null;
}

const BLOCKS: Array<{ label: string; detail: string; run: (view: EditorView) => void }> = [
  { label: 'Heading 1', detail: '#', run: (view) => apply(view, lines('heading1')) },
  { label: 'Heading 2', detail: '##', run: (view) => apply(view, lines('heading2')) },
  { label: 'Heading 3', detail: '###', run: (view) => apply(view, lines('heading3')) },
  { label: 'Bulleted list', detail: '-', run: (view) => apply(view, lines('bullets')) },
  { label: 'Numbered list', detail: '1.', run: (view) => apply(view, lines('numbers')) },
  { label: 'Checklist', detail: '- [ ]', run: (view) => apply(view, lines('tasks')) },
  { label: 'Quote', detail: '>', run: (view) => apply(view, lines('quote')) },
  { label: 'Callout', detail: '> [!note]', run: (view) => apply(view, block('> [!note] ')) },
  { label: 'Code', detail: '```', run: (view) => apply(view, block('```\n\n```', 4)) },
  { label: 'Table', detail: '| |', run: (view) => apply(view, block('| Name | Value |\n| --- | --- |\n|  |  |', 6)) },
  { label: 'Divider', detail: '---', run: (view) => apply(view, block('---\n')) },
];

/** `/` at the start of a line lists the blocks. */
function blockCompletion(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/^\s*\/[\w ]*$/);
  if (!typed) return null;
  const from = typed.from + typed.text.indexOf('/');
  return {
    from, filter: false,
    options: BLOCKS.filter((entry) => entry.label.toLowerCase().includes(typed.text.trim().slice(1).toLowerCase()))
      .map((entry): Completion => ({ label: entry.label, detail: entry.detail, apply: (view, _completion, start, end) => {
        view.dispatch({ changes: { from: start, to: end } });
        entry.run(view);
      } })),
  };
}

const linkCompletion = (find: (text: string) => Promise<string[]>) => async (context: CompletionContext): Promise<CompletionResult | null> => {
  const typed = context.matchBefore(/\[\[[^\]\n|#]*$/);
  if (!typed) return null;
  const text = typed.text.slice(2);
  await new Promise((resolve) => setTimeout(resolve, 120));
  if (context.aborted) return null;
  const titles = await find(text).catch(() => [] as string[]);
  if (context.aborted || titles.length === 0) return null;
  return {
    from: typed.from + 2, filter: false,
    options: titles.map((title): Completion => ({ label: title, type: 'text', apply: (view, _completion, from, to) => {
      const closed = view.state.sliceDoc(to, to + 2) === ']]';
      view.dispatch({ changes: { from, to: closed ? to + 2 : to, insert: `${title}]]` }, selection: { anchor: from + title.length + 2 }, userEvent: 'input.complete' });
    } })),
  };
};

export interface EditorProps {
  text: string;
  onType: (text: string) => void;
  onSave: () => void;
  /** Titles to offer after `[[`. */
  findTitles: (text: string) => Promise<string[]>;
  /** Files dropped or pasted: what to write for them, or null for none. */
  onFiles: (files: File[]) => Promise<string | null>;
  onOpenLink: (title: string, inNewTab: boolean) => void;
  /** Markdown as it is in the file, without the styling. */
  plain: boolean;
  /** The live view, for a toolbar. */
  handle: RefObject<EditorView | null>;
}

const look = (plain: boolean): Extension => (plain ? EditorView.editorAttributes.of({ class: 'is-plain' }) : [syntaxHighlighting(formatted), wikilinkMarks, taskBoxes]);

/** The note's text in CodeMirror. The text prop leads: a change made elsewhere is put in where it differs. */
function linkUnder(event: MouseEvent, view: EditorView): string | null {
  const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (at === null) return null;
  const line = view.state.doc.lineAt(at);
  return wikilinkAt(line.text, at - line.from);
}

export function MarkdownEditor(props: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const looks = useRef(new Compartment());
  const { handle, plain, text } = props;

  useEffect(() => {
    const files = (view: EditorView, list: FileList | undefined, at: number): boolean => {
      if (!list || list.length === 0) return false;
      void latest.current.onFiles([...list]).then((written) => {
        if (written) { const pos = Math.min(at, view.state.doc.length); view.dispatch({ changes: { from: pos, insert: written }, selection: { anchor: pos + written.length }, userEvent: 'input.paste' }); }
      });
      return true;
    };
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.text,
        extensions: [
          history(), drawSelection(), EditorView.lineWrapping, closeBrackets(), highlightSelectionMatches(),
          markdown({ base: markdownLanguage, completeHTMLTags: false }),
          markdownLanguage.data.of({ closeBrackets: { brackets: ['(', '[', '{', '"'] } }),
          autocompletion({ override: [linkCompletion((typed) => latest.current.findTitles(typed)), blockCompletion], icons: false }),
          placeholder('Start writing. Type [[ to link a node, / for blocks.'),
          looks.current.of(look(latest.current.plain)),
          EditorView.contentAttributes.of({ 'aria-label': 'Node text', spellcheck: 'true' }),
          keymap.of([
            { key: 'Mod-s', preventDefault: true, run: () => { latest.current.onSave(); return true; } },
            { key: 'Mod-b', preventDefault: true, run: (target) => apply(target, wrap('**')) },
            { key: 'Mod-i', preventDefault: true, run: (target) => apply(target, wrap('*')) },
            ...closeBracketsKeymap, ...completionKeymap, ...markdownKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.every((transaction) => !transaction.docChanged || transaction.annotation(fromOutside))) latest.current.onType(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            mousedown: (event, target) => {
              const title = event.button === 1 || (event.button === 0 && (event.metaKey || event.ctrlKey)) ? linkUnder(event, target) : null;
              if (!title) return false;
              event.preventDefault();
              if (event.button === 0) latest.current.onOpenLink(title, false);
              return true;
            },
            // On release, and prevented: Linux pastes on a middle click, and would do so in the note that comes up.
            mouseup: (event, target) => {
              const title = event.button === 1 ? linkUnder(event, target) : null;
              if (!title) return false;
              event.preventDefault();
              latest.current.onOpenLink(title, true);
              return true;
            },
            paste: (event, target) => {
              if (!files(target, event.clipboardData?.files, target.state.selection.main.head)) return false;
              event.preventDefault();
              return true;
            },
            drop: (event, target) => {
              if (!files(target, event.dataTransfer?.files, target.posAtCoords({ x: event.clientX, y: event.clientY }) ?? target.state.selection.main.head)) return false;
              event.preventDefault();
              return true;
            },
          }),
        ],
      }),
    });
    handle.current = view;
    return () => { handle.current = null; view.destroy(); };
  }, [handle]);

  useEffect(() => { handle.current?.dispatch({ effects: looks.current.reconfigure(look(plain)) }); }, [handle, plain]);
  useEffect(() => {
    const view = handle.current;
    const change = view && difference(view.state.doc.toString(), text);
    if (change) view.dispatch({ changes: change, annotations: fromOutside.of(true) });
  }, [handle, text]);

  return <div className="wa-editor" ref={host} />;
}

/** Puts a line at the top of the view, as for the outline. */
export function showLine(view: EditorView | null, line: number): void {
  if (!view || line < 1 || line > view.state.doc.lines) return;
  const { from } = view.state.doc.line(line);
  view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'start', yMargin: 12 }) });
  view.focus();
}
