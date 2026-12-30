import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, selectedCompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { forceParsing, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { ChangeSet, Compartment, EditorState, Prec, Text, Transaction, type Extension, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { TypeChoice, TypedLine } from '@vault/client-core/lines';
import { writesNow } from '../lib/cursor.js';
import { codeBlocks } from './code.js';
import { codeColors, codeLanguage } from './coloring.js';
import { apply, block, differences, lines, wrap } from './commands.js';
import { drawnParts, inTable } from './drawn.js';
import { isChip, linkChips } from './editor-chips.js';
import type { LinkChoice } from './find.js';
import { folding, fromOutside, recallFolds, rememberFolds } from './folds.js';
import { listKeys } from './lists.js';
import { followed, hiddenMarks, linkGoes } from './marks.js';
import { highlighted, highlights } from './highlight.js';
import { headingLink, headingNamed, outlineOf, type Heading } from './outline.js';
import { outliner } from './outliner.js';
import { isText, pasteFormatted } from './paste.js';
import { tagKey, typeCompletion } from './type-line.js';

const formatted = HighlightStyle.define([
  { tag: tags.heading1, class: 'cm-h1' }, { tag: tags.heading2, class: 'cm-h2' }, { tag: tags.heading3, class: 'cm-h3' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: 'cm-h4' },
  { tag: tags.strong, class: 'cm-strong' }, { tag: tags.emphasis, class: 'cm-em' }, { tag: tags.strikethrough, class: 'cm-strike' }, { tag: highlighted, class: 'vm-mark' },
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

/** The wikilink around a position: the note it names and the heading in it, as written. */
export function wikilinkAt(line: string, column: number): string | null {
  for (const match of line.matchAll(WIKILINK)) {
    if (column < match.index || column > match.index + match[0].length) continue;
    return linkGoes(match[1]!);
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

/** Puts a link's name where it was typed, closed. */
const linked = (name: string) => (view: EditorView, _completion: Completion, from: number, to: number): void => {
  const closed = view.state.sliceDoc(to, to + 2) === ']]';
  view.dispatch({ changes: { from, to: closed ? to + 2 : to, insert: `${name}]]` }, selection: { anchor: from + name.length + 2 }, userEvent: 'input.complete' });
};

/** A name after `[[`, in the menu. */
const NAME = 'name';
interface NameCompletion extends Completion { to: string }

/** The link shows the name that was typed, as Obsidian writes it. One with a character that would end the link or split it is left out. */
const named = ({ to, as }: LinkChoice): NameCompletion => ({
  label: as ?? to, type: NAME, to, ...(as === undefined ? {} : { detail: `→ ${to}` }),
  apply: (view, completion, from, end) => {
    const shows = as === undefined || /[[\]|\n]/.test(as) ? '' : `${inTable(view.state, from) ? '\\|' : '|'}${as}`;
    linked(to + shows)(view, completion, from, end);
  },
});

const linkCompletion = (find: (text: string) => Promise<LinkChoice[]>) => async (context: CompletionContext): Promise<CompletionResult | null> => {
  const typed = context.matchBefore(/\[\[[^\]\n|#]*$/);
  if (!typed) return null;
  const text = typed.text.slice(2);
  await new Promise((resolve) => setTimeout(resolve, 120));
  if (context.aborted) return null;
  const found = await find(text).catch(() => [] as LinkChoice[]);
  if (context.aborted || found.length === 0) return null;
  return {
    from: typed.from + 2, filter: false,
    options: found.map(named),
  };
};

/** `#` while a name is chosen in the menu takes that name, and goes on to its headings. As text, not as a key: a phone sends none. */
const headingsNext = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== '#' || from !== to) return false;
  const chosen = selectedCompletion(view.state), typed = /\[\[[^\]\n|#]*$/.exec(view.state.sliceDoc(view.state.doc.lineAt(from).from, from));
  // With no name typed, `[[#` is for a heading of this text.
  if (chosen?.type !== NAME || !typed || typed[0].trim() === '[[') return false;
  const start = from - typed[0].length + 2, insert = `${(chosen as NameCompletion).to}#`;
  view.dispatch({ changes: { from: start, to, insert }, selection: { anchor: start + insert.length }, userEvent: 'input.type' });
  startCompletion(view);
  return true;
});

/** `#` after a node's name in a link lists its headings; with no name before it, those of this text. */
const headingCompletion = (find: (link: string) => Promise<readonly Heading[]>) => {
  /** Read once for all that is typed after it. */
  let last: { name: string; at: number; found: Promise<readonly Heading[]> } | null = null;
  const headingsOf = (name: string): Promise<readonly Heading[]> => {
    if (last?.name !== name || Date.now() - last.at > 15_000) last = { name, at: Date.now(), found: find(name).catch(() => []) };
    return last.found;
  };
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const typed = context.matchBefore(/\[\[[^\]\n|#]*#[^\]\n|]*$/);
    if (!typed) return null;
    const hash = typed.text.indexOf('#'), name = typed.text.slice(2, hash).trim(), words = typed.text.slice(hash + 1).toLowerCase().split(/\s+/);
    const headings = name === '' ? outlineOf(context.state.doc.toString()) : await headingsOf(name);
    if (context.aborted) return null;
    // Of two with one name a link leads to the first.
    const options = headings.filter((heading, i) => headingNamed(headings, headingLink(heading.written)) === i && words.every((word) => heading.text.toLowerCase().includes(word)))
      .map(({ level, text, written }): Completion => ({ label: text, detail: `H${level}`, apply: linked(headingLink(written)) }));
    return options.length === 0 ? null : { from: typed.from + hash + 1, filter: false, options };
  };
};

export interface EditorProps {
  /** The node the text is of: what was folded in it is folded again when it comes back. */
  id: string;
  /** Its file, for the images in it. */
  path: string;
  text: string;
  onType: (text: string) => void;
  onSave: () => void;
  /** Nodes to offer after `[[`. */
  findLinks: (text: string) => Promise<LinkChoice[]>;
  /** The headings of the node a link names, to offer after `[[Node#`. */
  findHeadings: (link: string) => Promise<readonly Heading[]>;
  /** Types to offer after `#`, and what to do with the line one is picked for. Without them `#` is only text. */
  types?: { offered: readonly TypeChoice[]; onPick: (line: TypedLine) => void };
  /** Files dropped or pasted: what to write for them, or null for none. */
  onFiles: (files: File[]) => Promise<string | null>;
  /** `link` as written: a node, with the heading in it after a `#`, or a heading of this text alone. Without `inNewTab` the click now being handled says it. */
  onOpenLink: (link: string, inNewTab?: boolean) => void;
  /** Markdown as it is in the file, without the styling. */
  plain: boolean;
  /** The live view, for a toolbar. */
  handle: RefObject<EditorView | null>;
}

const marks = hiddenMarks({ isChip });
// The outline before the folds: what comes last goes over the cursor first, so it is off the bullet it was put at to pass a fold.
const look = (plain: boolean, drawn: Extension): Extension => (plain ? EditorView.editorAttributes.of({ class: 'is-plain' }) : [syntaxHighlighting(formatted), syntaxHighlighting(codeColors), wikilinkMarks, marks, codeBlocks, drawn, outliner, folding]);

/** The editors on screen, by node. */
const open = new Map<string, EditorView>();
export const editorOf = (id: string): EditorView | null => open.get(id) ?? null;

/** Where the cursor was in each node when its text was last on screen, for as long as the page is open. */
const places = new Map<string, { text: string; at: SelectionRange }>();

/** The same place again, also where the text has changed since. */
function placeIn(id: string, text: string): { anchor: number; head: number } {
  const was = places.get(id);
  if (!was) return { anchor: 0, head: 0 };
  const { anchor, head } = was.at.map(ChangeSet.of(differences(was.text, text), was.text.length));
  return { anchor, head };
}

function linkUnder(event: MouseEvent, view: EditorView): string | null {
  const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (at === null) return null;
  const line = view.state.doc.lineAt(at);
  return wikilinkAt(line.text, at - line.from);
}

/** The note's text in CodeMirror. The text prop leads: a change made elsewhere is put in where it differs. */
export function MarkdownEditor(props: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const looks = useRef(new Compartment());
  /** React is in the middle of its own work: what is drawn in the text has to wait for it. */
  const within = useRef(false), withoutFormatting = useRef(false);
  const drawn = useMemo(() => {
    const page = { open: (link: string, inNewTab?: boolean) => latest.current.onOpenLink(link, inNewTab), waits: () => within.current, path: () => latest.current.path };
    return [linkChips(page), drawnParts(page)];
  }, []);
  const { handle, id, plain, text } = props;

  useEffect(() => {
    const files = (view: EditorView, list: FileList | undefined, at: number): boolean => {
      if (!list || list.length === 0) return false;
      void latest.current.onFiles([...list]).then((written) => {
        if (written) { const pos = Math.min(at, view.state.doc.length); view.dispatch({ changes: { from: pos, insert: written }, selection: { anchor: pos + written.length }, userEvent: 'input.paste' }); }
      });
      return true;
    };
    within.current = true;
    const doc = Text.of(latest.current.text.split(/\r\n?|\n/));
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc,
        selection: placeIn(id, doc.toString()),
        extensions: [
          history(), drawSelection(), EditorView.lineWrapping, closeBrackets(), highlightSelectionMatches(),
          markdown({ pasteURLAsLink: false, base: markdownLanguage, completeHTMLTags: false, extensions: highlights, codeLanguages: codeLanguage }),
          markdownLanguage.data.of({ closeBrackets: { brackets: ['(', '[', '{', '"'] } }),
          // Before the completions, so that a word which is no type doesn't take Enter.
          Prec.highest(keymap.of([tagKey])),
          autocompletion({ override: [linkCompletion((typed) => latest.current.findLinks(typed)), headingCompletion((link) => latest.current.findHeadings(link)), blockCompletion, typeCompletion(() => latest.current.types?.offered, (line) => latest.current.types?.onPick(line))], icons: false }),
          headingsNext,
          // After the completions, which take Enter while they show, and before what Markdown does with it.
          looks.current.of(look(latest.current.plain, drawn)),
          Prec.highest(keymap.of(listKeys)),
          placeholder('Start writing. Type [[ to link a node, # to give a line a type, / for blocks.'),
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
              const drawn = followed(event), withKey = event.metaKey || event.ctrlKey;
              const title = drawn ? 'node' in drawn && drawn.node : event.button === 1 || (event.button === 0 && withKey) ? linkUnder(event, target) : null;
              if (event.button > 1 || (!title && !drawn)) return false;
              // A link without its marks is one to follow, as in Obsidian: the cursor stays where it was.
              event.preventDefault();
              if (event.button === 0 && title) latest.current.onOpenLink(title, false);
              if (event.button === 0 && drawn && 'address' in drawn) window.open(drawn.address, '_blank', 'noreferrer');
              return true;
            },
            // On release, and prevented: Linux pastes on a middle click, and would do so in the note that comes up.
            mouseup: (event, target) => {
              if (event.button !== 1) return false;
              const drawn = followed(event), title = drawn && 'node' in drawn ? drawn.node : linkUnder(event, target);
              if (!title && !drawn) return false;
              event.preventDefault();
              if (title) latest.current.onOpenLink(title, true); else if (drawn && 'address' in drawn) window.open(drawn.address, '_blank', 'noreferrer');
              return true;
            },
            // Ctrl+Shift+V: the browser leaves out the formatting, and an address over words is then only that.
            keydown: (event) => { withoutFormatting.current = event.key.toLowerCase() === 'v' && event.shiftKey && (event.ctrlKey || event.metaKey); return false; },
            paste: (event, target) => {
              const { clipboardData } = event;
              const asText = latest.current.plain || withoutFormatting.current;
              withoutFormatting.current = false;
              const pasted = (!isText(clipboardData) && files(target, clipboardData?.files, target.state.selection.main.head)) || (!asText && pasteFormatted(target, clipboardData));
              if (pasted) event.preventDefault();
              return pasted;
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
    within.current = false;
    handle.current = view;
    open.set(id, view);
    if (writesNow()) {
      view.focus();
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main, { yMargin: 80 }) });
    }
    return () => {
      rememberFolds(id, view.state);
      places.set(id, { text: view.state.doc.toString(), at: view.state.selection.main });
      handle.current = null;
      if (open.get(id) === view) open.delete(id);
      view.destroy();
    };
  }, [handle, id]);

  const put = useCallback((change: TransactionSpec): void => {
    within.current = true;
    try { handle.current?.dispatch(change); } finally { within.current = false; }
  }, [handle]);
  // The plain text folds nothing, and what was folded comes back with the formatted one.
  useEffect(() => {
    const view = handle.current;
    if (view && plain) rememberFolds(id, view.state);
    put({ effects: looks.current.reconfigure(look(plain, drawn)) });
    const folds = view && !plain && recallFolds(id, view.state);
    if (folds) put({ effects: folds });
  }, [put, handle, id, plain, drawn]);
  useEffect(() => {
    const view = handle.current;
    const changes = view ? differences(view.state.doc.toString(), text) : [];
    // Not for undo here to take back: that is for what was typed here.
    if (changes.length > 0) put({ changes, annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)] });
  }, [handle, put, text]);

  return <div className="wa-editor" ref={host} />;
}

/** Puts a line at the top of the view, as for the outline. With `write` the cursor goes there to write. */
export function showLine(view: EditorView | null, line: number, write = true): void {
  if (!view || line < 1 || line > view.state.doc.lines) return;
  const { from } = view.state.doc.line(line);
  // A long text is read in steps: a table above that is only found later would push the line down.
  forceParsing(view, from, 300);
  // The margin holds a line of large letters: while the `##` before them is hidden, its place is measured at their foot.
  view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'start', yMargin: 36 }) });
  if (write) view.focus();
}
