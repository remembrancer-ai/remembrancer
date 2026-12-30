import { closeCompletion, selectedCompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { EditorView, KeyBinding } from '@codemirror/view';
import { rewriteLinks, type NodeLine } from '@vault/client-core/form';
import { canStartType, linesAt, linkLine, placeOf, readNode, readTyped, typeMenu, type TypeChoice, type TypedLine } from '@vault/client-core/lines';
import { finished, isLink } from './marks.js';
import { Lists } from './lists.js';
import { imagePaths } from './read.js';

/**
 * `#` gives a line a type and makes it a node (#1030): a menu of the vault's types,
 * then a form (give-type.tsx), then a link where the text was. The bullets under a line are part of it, so they
 * move into the new node's text. Nothing in the text changes before the node is there.
 */

const TYPED = /#[\p{L}\p{N}_/-]*$/u;

/** Whether a `#` here can start a type: at the start of a word or right after a link, and not in code, an address, a table or a link still being written. */
function mayType(state: EditorState, at: number): boolean {
  const line = state.doc.lineAt(at), before = line.text.slice(0, at - line.from);
  if (!canStartType(before) || !isLink(state, at)) return false;
  for (let node: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) if (node.name === 'Table') return false;
  return true;
}

/** The menu's choice that changes nothing: no type has the name, so it is a tag. */
const TAG = 'tag';

export const typeCompletion = (types: () => readonly TypeChoice[] | undefined, onPick: (line: TypedLine) => void) => (context: CompletionContext): CompletionResult | null => {
  const found = context.matchBefore(TYPED);
  const offered = types();
  if (!found || !offered || !mayType(context.state, found.from)) return null;
  const typed = found.text.slice(1);
  const pick = (type: string | null) => (view: EditorView, _completion: Completion, from: number, to: number): void => {
    closeCompletion(view);
    onPick(typedLine(view.state, { from, to }, type));
  };
  const options = typeMenu(offered, typed).map((choice): Completion => (choice.kind === 'type' ? { label: choice.type.label, apply: pick(choice.type.name) }
    : choice.kind === 'word' ? { label: found.text, detail: 'stays a tag', type: TAG, apply: closeCompletion } : { label: `Create type “${typed}”…`, apply: pick(null) }));
  return options.length === 0 ? null : { from: found.from, filter: false, options };
};

/** Enter after a word that is no type is a new line, as it would be without the menu. */
export const tagKey: KeyBinding = { key: 'Enter', run: (view) => {
  if (selectedCompletion(view.state)?.type === TAG) closeCompletion(view);
  return false;
} };

/** Opens the menu for the line the cursor is in, for the command: as typing `#` there does, at the end of the line where the cursor is in a word. */
export function openTypes(view: EditorView | null): void {
  if (!view) return;
  const { state } = view, { head } = state.selection.main, line = state.doc.lineAt(head);
  const inWord = /\S$/.test(state.sliceDoc(line.from, head)) || /^\S/.test(state.sliceDoc(head, line.to));
  const at = inWord ? line.to : head, insert = /\S$/.test(state.sliceDoc(line.from, at)) ? ' #' : '#';
  view.focus();
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, scrollIntoView: true, userEvent: 'input.type' });
  startCompletion(view);
}

/** The line a `#name` was typed in: a list item with all that is under it, or else the one line. */
export const typedLine = (state: EditorState, name: { from: number; to: number }, type: string | null): TypedLine => readTyped(new Lists(state), name, type);

/** What a line says as a node: `schema` and `task` as `readNode` takes them, `source` the node the line is in, by the name a link to it has. */
export function nodeOf(line: TypedLine, schema: Parameters<typeof readNode>[1], task: Parameters<typeof readNode>[2], source: { name: string; path: string }): NodeLine & { text: string } {
  const read = readNode(line, schema, task);
  /** Where an address that starts from this node's folder leads, from the top of the vault. */
  const whole = (path: string): string | undefined => (/^\.\.?\//.test(path) ? imagePaths(path, source.path)?.[0] : undefined);
  // A link that is read from where it stands goes on leading where it did: to a heading here, or by a path from this folder.
  const text = rewriteLinks(read.text, ({ path, subpath, alias, embed, wiki }) => {
    const mark = embed ? '!' : '', to = (target: string): string => `${mark}[[${target}${subpath}${alias === null ? '' : `|${alias}`}]]`;
    if (path === '') return subpath === '' ? null : to(source.name);
    const found = whole(path);
    return found === undefined ? null : wiki ? to(found) : `${mark}[${alias ?? ''}](${encodeURI(found)}${subpath})`;
  });
  return { ...read, link: read.link === null ? null : whole(read.link) ?? read.link, text };
}

const put = (view: EditorView, from: number, was: string, insert: string, cursor = insert.length): void =>
  view.dispatch({ changes: { from, to: from + was.length, insert }, selection: { anchor: from + cursor }, scrollIntoView: true, userEvent: 'input.complete', effects: finished.of(null) });

/** Puts the link to its node in place of a line. False when the text changed meanwhile: then it is left alone. */
export function putLink(view: EditorView, line: TypedLine, link: string): boolean {
  const from = linesAt(view.state.doc.toString(), line.from, line.was);
  if (from === null) return false;
  put(view, from, line.was, link);
  return true;
}

/** Takes the `#name` off a line whose node got the type and stays the link it was; with `task`, its checkbox too. */
export function dropTyped(view: EditorView, line: TypedLine, task: Parameters<typeof readNode>[2]): void {
  const from = linesAt(view.state.doc.toString(), line.from, line.was);
  if (from === null) return;
  const [was = ''] = line.was.split('\n');
  put(view, from, was, linkLine(line, task));
}

/**
 * Puts a line and what was under it back where its link is, before the node is taken away again. What was written
 * after the link since stays. Answers how to take that back. Null when the link is no longer there and the text
 * isn't back already.
 */
export function putBack(view: EditorView, line: TypedLine, link: string): (() => void) | null {
  const from = placeOf(view.state.doc.toString(), line.from, link);
  if (from === null) return placeOf(view.state.doc.toString(), line.from, line.was) === null ? null : () => {};
  const { to } = view.state.doc.lineAt(from), under = line.was.split('\n').slice(1), first = line.before + line.first;
  const after = view.state.sliceDoc(from + link.length, to);
  const was = link + after, now = [first + after, ...under].join('\n');
  put(view, from, was, now, first.length + after.length);
  return () => { const at = placeOf(view.state.doc.toString(), from, now); if (at !== null) put(view, at, now, was); };
}
