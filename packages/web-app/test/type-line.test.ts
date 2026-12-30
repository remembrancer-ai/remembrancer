import { CompletionContext, type Completion, type CompletionResult } from '@codemirror/autocomplete';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { DEFAULT_VAULT_MAP } from '@vault/client-core';
import type { TypedLine } from '@vault/client-core/lines';
import { describe, expect, it, vi } from 'vitest';
import { dropTyped, nodeOf, openTypes, putBack, putLink, typeCompletion, typedLine } from '../src/note/type-line.js';

const TYPES = [{ name: 'task', label: 'Task' }, { name: 'meeting', label: 'Meeting' }, { name: 'daily-note', label: 'Daily Note' }, { name: 'team', label: 'Team' }, { name: 'subtask', label: 'Subtask' }];
const NO_FIELDS = { fields: [] };
const SOURCE = { name: 'Plan', path: 'Notes/Work/Plan.md' };

/** An editor without a page; `|` is the cursor. */
function editor(marked: string): EditorView {
  const at = marked.indexOf('|');
  let state = EditorState.create({ doc: marked.replace('|', ''), selection: { anchor: Math.max(at, 0) }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 1000);
  return { get state() { return state; }, focus: () => {}, dispatch: (spec: TransactionSpec | Transaction) => { state = spec instanceof Transaction ? spec.state : state.update(spec).state; } } as unknown as EditorView;
}
const offers = (marked: string, onPick = vi.fn()): CompletionResult | null => {
  const { state } = editor(marked);
  return typeCompletion(() => TYPES, onPick)(new CompletionContext(state, state.selection.main.head, false));
};
const labels = (marked: string): string[] | null => offers(marked)?.options.map(({ label }) => label) ?? null;

/** The line with a `#name` before the cursor, as a node of a type. */
function typed(marked: string): { view: EditorView; line: TypedLine } {
  const view = editor(marked), to = view.state.selection.main.head, from = view.state.sliceDoc(0, to).lastIndexOf('#');
  return { view, line: typedLine(view.state, { from, to }, 'meeting') };
}
const node = (marked: string) => { const { prefix, title, text } = nodeOf(typed(marked).line, NO_FIELDS, null, SOURCE); return { prefix, title, text }; };

describe('the menu after # (#1030)', () => {
  it('offers the types, those that start with what is typed first', () => {
    expect(labels('Kickoff #|')).toEqual(['Task', 'Meeting', 'Daily Note', 'Team', 'Subtask']);
    expect(labels('#|')).toHaveLength(5);
    expect(labels('- Kickoff #ta|')).toEqual(['Task', 'Create type “ta”…']);
    expect(labels('Kickoff #note|')).toEqual(['Daily Note', 'Create type “note”…']);
    expect(labels('Kickoff #daily-n|')).toEqual(['Daily Note', 'Create type “daily-n”…']);
    expect(labels('Kickoff #TASK|')).toEqual(['Task']);
  });

  it('leaves a word that is no type a tag first, and a new type last', () => {
    expect(labels('Kickoff #recipe|')).toEqual(['#recipe', 'Create type “recipe”…']);
    expect(labels('Kickoff #ask|')).toEqual(['#ask', 'Create type “ask”…']);
  });

  it('follows a link with no space between', () => {
    expect(labels('- [[Acme]]#mee|')).toEqual(['Meeting', 'Create type “mee”…']);
    expect(labels('a[0]#mee|')).toBeNull();
  });

  it('stays away from headings, numbers, words, links, code and tables', () => {
    for (const text of ['##|', '# |', 'see #12|', 'C#|', 'a#ta|', '[[Plan #ta|', '`#ta|`', '```\n#ta|\n```', 'https://example.com/ab#ta|', '<!-- #ta| -->', '| a | b |\n|---|---|\n| #ta| | |']) expect(labels(text), text).toBeNull();
  });

  it('gives the picked type with the line', () => {
    const onPick = vi.fn(), view = editor('- Kickoff #mee|\n  - Agenda'), found = typeCompletion(() => TYPES, onPick)(new CompletionContext(view.state, view.state.selection.main.head, false))!;
    (found.options[0]!.apply as (view: EditorView, option: Completion, from: number, to: number) => void)(view, found.options[0]!, found.from, view.state.selection.main.head);
    expect(onPick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'meeting', typed: 'mee', from: 0, was: '- Kickoff #mee\n  - Agenda', first: '- Kickoff', rest: ['- Agenda'] }));
    expect(view.state.doc.toString()).toBe('- Kickoff #mee\n  - Agenda');
  });
});

describe('the line as a node', () => {
  it('takes the line, and in a list all that is under it', () => {
    expect(node('Kickoff with Acme #mee|\nAnother line')).toEqual({ prefix: '', title: 'Kickoff with Acme', text: '' });
    expect(node('- a\n  - Kickoff #mee|\n    - Agenda\n      - Terms\n    - Next\n  - b')).toEqual({ prefix: '  - ', title: 'Kickoff', text: '- Agenda\n  - Terms\n- Next' });
    expect(node('- Kickoff #mee|\n\t- Agenda\n\t\t- Terms')).toEqual({ prefix: '- ', title: 'Kickoff', text: '- Agenda\n\t- Terms' });
    expect(node('> 1. Kickoff #mee|\n>    - Agenda\n> 2. b')).toEqual({ prefix: '> 1. ', title: 'Kickoff', text: '- Agenda' });
  });

  it('knows the node of a line that is only a link by its path from the top of the vault', () => {
    const link = (marked: string) => nodeOf(typed(marked).line, NO_FIELDS, null, SOURCE).link;
    expect(link('- [[../Other]] #mee|')).toBe('Notes/Other');
    expect(link('- [[./Beside#Terms]]#mee|')).toBe('Notes/Work/Beside');
    expect(link('- [[Acme]] #mee|')).toBe('Acme');
    expect(link('- See [[Acme]] #mee|')).toBeNull();
  });

  it('leaves code that is made by its indent code', () => {
    expect(node('- Kickoff #mee|\n\n      code\n        more').text).toBe('    code\n      more');
    expect(node('- Kickoff #mee|\n\t- Agenda\n\n\t\t  deeper').text).toBe('- Agenda\n\n\t  deeper');
    expect(node('1. Kickoff #mee|\n   - Agenda\n\n       code').text).toBe('- Agenda\n\n    code');
  });

  it('finds the #name anywhere in the line', () => {
    expect(node('- #mee| Kickoff')).toMatchObject({ prefix: '- ', title: 'Kickoff' });
    expect(node('- Kickoff #mee| with Acme')).toMatchObject({ title: 'Kickoff with Acme' });
    expect(node('## Kickoff #mee|')).toMatchObject({ prefix: '## ', title: 'Kickoff' });
    expect(node('- [ ] Kickoff #mee|')).toMatchObject({ prefix: '- [ ] ', title: 'Kickoff' });
    expect(node('- #mee|')).toMatchObject({ prefix: '- ', title: '' });
  });

  it('keeps links leading where they did', () => {
    const { text } = node('- Kickoff #mee|\n  - See [[#Terms]] and [[Acme]]\n  - ![plan](../plan.png) and [a site][1]\n\n[1]: https://example.com');
    expect(text).toContain('See [[Plan#Terms]] and [[Acme]]');
    expect(text).toContain('![plan](Notes/plan.png)');
    expect(node('- Kickoff #mee|\n  - [[../Other]], [[./Beside#Terms|the terms]] and ![[../chart.png]]').text).toBe('- [[Notes/Other]], [[Notes/Work/Beside#Terms|the terms]] and ![[Notes/chart.png]]');
    expect(text).toContain('[a site](https://example.com)');
  });
});

describe('the link in its place', () => {
  const link = '- [[Kickoff]]';

  it('stands where the line and what is under it stood', () => {
    const { view, line } = typed('- a\n- Kickoff #mee|\n  - Agenda\n- b');
    expect(putLink(view, line, link)).toBe(true);
    expect(view.state.doc.toString()).toBe('- a\n- [[Kickoff]]\n- b');
  });

  it('finds the line again when it moved, and leaves a changed one alone', () => {
    const moved = typed('- Kickoff #mee|\n  - Agenda');
    moved.view.dispatch({ changes: { from: 0, insert: 'New first line\n\n' } });
    expect(putLink(moved.view, moved.line, link)).toBe(true);
    expect(moved.view.state.doc.toString()).toBe('New first line\n\n- [[Kickoff]]');
    const changed = typed('- Kickoff #mee|\n  - Agenda');
    changed.view.dispatch({ changes: { from: 17, insert: 'the ' } });
    expect(putLink(changed.view, changed.line, link)).toBe(false);
    expect(changed.view.state.doc.toString()).toContain('#mee');
    const longer = typed('- Kickoff #mee|');
    longer.view.dispatch({ changes: { from: 14, insert: ' at noon' } });
    expect(putLink(longer.view, longer.line, link)).toBe(false);
  });

  it('gives the text back on an undo, with what was written since', () => {
    const { view, line } = typed('- a\n- Kickoff #mee|\n  - Agenda\n- b');
    putLink(view, line, link);
    view.dispatch({ changes: { from: 4 + link.length, insert: ' at noon' } });
    const again = putBack(view, line, link)!;
    expect(view.state.doc.toString()).toBe('- a\n- Kickoff at noon\n  - Agenda\n- b');
    // The undo was called off: the node stays, and so does its link.
    again();
    expect(view.state.doc.toString()).toBe('- a\n- [[Kickoff]] at noon\n- b');
  });

  it('knows a text that is back already, and one that can’t be put back', () => {
    const { view, line } = typed('- Kickoff #mee|\n  - Agenda');
    expect(putBack(view, line, link)).not.toBeNull();
    expect(view.state.doc.toString()).toBe('- Kickoff #mee\n  - Agenda');
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Gone' } });
    expect(putBack(view, line, link)).toBeNull();
    expect(view.state.doc.toString()).toBe('Gone');
  });

  it('takes only the #name off a link that gets the type', () => {
    for (const before of ['- [[Acme]] #mee|\n  - Terms', '- [[Acme]]#mee|\n  - Terms']) {
      const { view, line } = typed(before);
      dropTyped(view, line, null);
      expect(view.state.doc.toString()).toBe('- [[Acme]]\n  - Terms');
    }
  });
});

it('leaves the checkbox behind when the node a line links to becomes a task, and keeps it for any other type (#1030)', () => {
  for (const [task, after] of [[DEFAULT_VAULT_MAP.vault, '> - [[Acme]]'], [null, '> - [ ] [[Acme]]']] as const) {
    const { view, line } = typed('> - [ ] [[Acme]] #mee|');
    dropTyped(view, line, task);
    expect(view.state.doc.toString()).toBe(after);
  }
});

it('opens the menu for the line from the command', () => {
  for (const [before, after] of [['- Kick|off with Acme', '- Kickoff with Acme #|'], ['- Kickoff|', '- Kickoff #|'], ['- Kickoff |', '- Kickoff #|'], ['- |', '- #|']] as const) {
    const view = editor(before);
    openTypes(view);
    const { head } = view.state.selection.main, text = view.state.doc.toString();
    expect(`${text.slice(0, head)}|${text.slice(head)}`).toBe(after);
  }
});

it('reads a ticked box as a done task', () => {
  const { line } = typed('- [x] Order paint #ta|');
  expect(nodeOf(line, NO_FIELDS, DEFAULT_VAULT_MAP.vault, SOURCE)).toMatchObject({ prefix: '- ', title: 'Order paint', done: true });
});
