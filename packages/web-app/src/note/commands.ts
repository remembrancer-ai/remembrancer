import { EditorSelection, type ChangeSpec, type EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

type Edit = (state: EditorState) => TransactionSpec;

/** Puts `mark` around each selection, or takes it away when it is there already. */
export const wrap = (mark: string): Edit => (state) => state.changeByRange((range) => {
  const size = mark.length;
  const { from, to } = range.empty ? state.wordAt(range.from) ?? range : range;
  if (state.sliceDoc(from - size, from) === mark && state.sliceDoc(to, to + size) === mark) {
    return { changes: [{ from: from - size, to: from }, { from: to, to: to + size }], range: EditorSelection.range(from - size, to - size) };
  }
  return { changes: [{ from, insert: mark }, { from: to, insert: mark }], range: EditorSelection.range(from + size, to + size) };
}) as TransactionSpec;

const LIST = /^(\s*)(?:[-*+] \[[ xX]\] |[-*+] |\d+[.)] )?/;
const PREFIXES = { heading1: '# ', heading2: '## ', heading3: '### ', quote: '> ', bullets: '- ', numbers: '1. ', tasks: '- [ ] ' } as const;
export type LineKind = keyof typeof PREFIXES;

/** Makes the selected lines one kind of line, or plain again when they all are that kind. */
export const lines = (kind: LineKind): Edit => (state) => {
  const prefix = PREFIXES[kind];
  const list = kind === 'bullets' || kind === 'numbers' || kind === 'tasks';
  const picked = new Map<number, string>();
  for (const range of state.selection.ranges) {
    for (let at = state.doc.lineAt(range.from); ; at = state.doc.line(at.number + 1)) {
      if (at.text.trim() !== '' || range.empty) picked.set(at.from, at.text);
      if (at.to >= range.to || at.number === state.doc.lines) break;
    }
  }
  /** The mark of this family a line starts with, after its indent. */
  const markOf = (text: string): { indent: string; mark: string } => {
    if (list) { const found = LIST.exec(text)!; return { indent: found[1]!, mark: found[0].slice(found[1]!.length) }; }
    const mark = (kind === 'quote' ? /^> ?/ : /^#{1,6} /).exec(text)?.[0] ?? '';
    return { indent: '', mark };
  };
  const has = (mark: string): boolean => (kind === 'numbers' ? /^\d+[.)] $/.test(mark) : kind === 'tasks' ? /^[-*+] \[[ xX]\] $/.test(mark) : kind === 'bullets' ? /^[-*+] $/.test(mark) : mark === prefix);
  const off = [...picked.values()].every((text) => has(markOf(text).mark));
  let number = 1;
  const specs: ChangeSpec[] = [...picked].map(([from, text]) => {
    const { indent, mark } = markOf(text);
    return { from: from + indent.length, to: from + indent.length + mark.length, insert: off ? '' : kind === 'numbers' ? `${number++}. ` : prefix };
  });
  // A cursor at the start of a line goes after the mark put there.
  const changes = state.changes(specs);
  return { changes, selection: state.selection.map(changes, 1), scrollIntoView: true };
};

/** Puts text in on lines of its own, with the cursor after it (or `back` characters before its end). */
export const block = (text: string, back = 0): Edit => (state) => {
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const before = line.text.slice(0, from - line.from).trim() === '' ? '' : '\n';
  const insert = `${before}${text}`;
  return { changes: { from, to, insert }, selection: { anchor: from + insert.length - back }, scrollIntoView: true };
};

/** A link: `[text](address)` with the part still to write selected. */
export const link: Edit = (state) => {
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to);
  const insert = `[${text || 'text'}](https://)`;
  return { changes: { from, to, insert }, selection: text ? { anchor: from + insert.length - 1 } : { anchor: from + 1, head: from + 5 } };
};

export const wikilink: Edit = (state) => {
  const { from, to } = state.selection.main;
  return { changes: { from, to, insert: `[[${state.sliceDoc(from, to)}]]` }, selection: { anchor: to + 2 } };
};

export function apply(view: EditorView | null, edit: Edit): boolean {
  if (!view) return false;
  view.dispatch({ ...edit(view.state), userEvent: 'input' });
  view.focus();
  return true;
}

/** The one stretch that differs, so a cursor and the undo history outside it stay put. */
export function difference(before: string, after: string): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  let from = 0;
  const shortest = Math.min(before.length, after.length);
  while (from < shortest && before[from] === after[from]) from++;
  let end = 0;
  while (end < shortest - from && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return { from, to: before.length - end, insert: after.slice(from, after.length - end) };
}

/** Texts with more to compare than this are replaced from the first difference to the last. */
const MOST = 4_000_000;

/** All that differs, line by line, so that what lies between two changes stays put too: the cursor, and what is folded. */
export function differences(before: string, after: string): Array<{ from: number; to: number; insert: string }> {
  const all = difference(before, after);
  if (!all) return [];
  const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const was = linesOf(before.slice(all.from, all.to)), now = linesOf(all.insert);
  if (was.length < 2 || now.length < 2 || was.length * now.length > MOST) return [all];
  // The longest run of lines both have, counted from the end.
  const wide = now.length + 1, same = new Uint16Array((was.length + 1) * wide);
  for (let i = was.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) same[i * wide + j] = was[i] === now[j] ? same[(i + 1) * wide + j + 1]! + 1 : Math.max(same[(i + 1) * wide + j]!, same[i * wide + j + 1]!);
  }
  const found: Array<{ from: number; to: number; insert: string }> = [];
  let at = all.from, gone = '', put = '';
  const close = (): void => {
    const one = difference(gone, put);
    if (one) found.push({ from: at + one.from, to: at + one.to, insert: one.insert });
    at += gone.length; gone = ''; put = '';
  };
  for (let i = 0, j = 0; i < was.length || j < now.length;) {
    if (i < was.length && j < now.length && was[i] === now[j]) { close(); at += was[i]!.length; i++; j++; }
    else if (j === now.length || (i < was.length && same[(i + 1) * wide + j]! >= same[i * wide + j + 1]!)) gone += was[i++]!;
    else put += now[j++]!;
  }
  close();
  return found;
}
