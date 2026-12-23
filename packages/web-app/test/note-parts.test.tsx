import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorState } from '@codemirror/state';
import { difference, lines, wrap } from '../src/note/commands.js';
import { wikilinkAt } from '../src/note/editor.js';
import { linkNames } from '../src/note/find.js';
import { outlineOf, wordCount } from '../src/note/outline.js';
import { imagePaths } from '../src/note/read.js';
import { NotePicker } from '../src/ui/note-picker.js';
import { engine, ToolError } from '../src/lib/server.js';
import { createNamed } from '../src/note/create.js';
import { folderTree } from '../src/note/tree.js';
import { marked } from '../src/pages/search.js';

afterEach(cleanup);

const run = (doc: string, edit: ReturnType<typeof wrap>, anchor = 0, head = anchor): { doc: string; at: number } => {
  const state = EditorState.create({ doc, selection: { anchor, head } });
  const next = state.update(edit(state)).state;
  return { doc: next.doc.toString(), at: next.selection.main.head };
};

describe('formatting', () => {
  it('puts marks around the selection, and takes them away again', () => {
    expect(run('a word here', wrap('**'), 2, 6).doc).toBe('a **word** here');
    expect(run('a **word** here', wrap('**'), 4, 8).doc).toBe('a word here');
    expect(run('a word here', wrap('*'), 4).doc).toBe('a *word* here');
  });

  it('turns lines into one kind of list and back, keeping their indent', () => {
    expect(run('one\n  two\n\nthree', lines('bullets'), 0, 16).doc).toBe('- one\n  - two\n\n- three');
    expect(run('- one\n- two', lines('numbers'), 0, 11).doc).toBe('1. one\n2. two');
    expect(run('- [x] one\n- [ ] two', lines('tasks'), 0, 19).doc).toBe('one\ntwo');
    expect(run('## Plan', lines('heading1'), 3).doc).toBe('# Plan');
  });

  it('leaves the cursor after the mark on an empty line', () => {
    expect(run('', lines('tasks'))).toEqual({ doc: '- [ ] ', at: 6 });
  });

  it('finds the one stretch that differs', () => {
    expect(difference('same', 'same')).toBeNull();
    expect(difference('one two three', 'one 2 three')).toEqual({ from: 4, to: 7, insert: '2' });
    expect(difference('aa', 'aaa')).toEqual({ from: 2, to: 2, insert: 'a' });
  });
});

it('knows which note a click in a line is on', () => {
  const line = 'See [[Acme|the buyer]] and [[Plan#Risks]].';
  expect(wikilinkAt(line, 8)).toBe('Acme');
  expect(wikilinkAt(line, 30)).toBe('Plan');
  expect(wikilinkAt(line, 1)).toBeNull();
});

it('outlines headings, not comments in code', () => {
  expect(outlineOf('# One\ntext\n```sh\n# not this\n```\n## Two **bold** [[Acme|buyer]] ##\n#tag\n')).toEqual([
    { level: 1, text: 'One', line: 1 }, { level: 2, text: 'Two bold buyer', line: 6 },
  ]);
  expect(wordCount('Two words, [[and links]] too: it’s 6')).toBe(7);
});

it('builds the tree with the folders between, and totals', () => {
  const root = folderTree([{ path: '', notes: 2 }, { path: 'Work/Acme/Plans', notes: 3 }, { path: 'Work', notes: 1 }]);
  expect(root).toMatchObject({ own: 2, notes: 6, folders: [{ name: 'Work', own: 1, notes: 4, folders: [{ name: 'Acme', own: 0, notes: 3, folders: [{ name: 'Plans', notes: 3 }] }] }] });
});

it('links by title, or by path when two notes share one', () => {
  expect(linkNames([
    { id: '1', title: 'Plan', file_path: 'A/Plan.md', types: [] }, { id: '2', title: 'Plan', file_path: 'B/Plan.md', types: [] }, { id: '3', title: 'Acme', file_path: 'Acme.md', types: [] },
  ])).toEqual(['A/Plan', 'B/Plan', 'Acme']);
});

it('marks what matched, and shows any other markup as text', () => {
  const { container } = render(<p>{marked('the <mark>freeze</mark> <img src=x onerror=alert(1)>')}</p>);
  expect(container.querySelector('mark')?.textContent).toBe('freeze');
  expect(container.querySelector('img')).toBeNull();
});

it('finds a Markdown image from the top of the vault, then from the note', () => {
  expect(imagePaths('Attachments/my%20plan.png', 'Projects/Acme/Plan.md')).toEqual(['Attachments/my plan.png', 'Projects/Acme/Attachments/my plan.png']);
  expect(imagePaths('../shared/a.png', 'Projects/Acme/Plan.md')).toEqual(['Projects/shared/a.png']);
  expect(imagePaths('a.png#right', 'Plan.md')).toEqual(['a.png']);
  expect(imagePaths('https://example.com/a.png', 'Plan.md')).toBeNull();
  expect(imagePaths('//example.com/a.png', 'Plan.md')).toBeNull();
});

it('takes on Enter only a note found for what is typed', async () => {
  const found = (title: string) => ({ data: { nodes: [{ id: title, title, file_path: `${title}.md`, types: [] }], total: 1 } as never, warnings: [] });
  let answer: (() => void) | null = null;
  vi.spyOn(engine, 'run').mockImplementation(async (_tool: string, args: object = {}) => {
    const wanted = (args as { title_contains?: string }).title_contains;
    if (wanted === undefined) return found('Lately');
    await new Promise<void>((resolve) => { answer = resolve; });
    return found(wanted);
  });
  const onPick = vi.fn();
  render(<NotePicker title="Find" placeholder="" onPick={onPick} onClose={() => {}} />);
  await screen.findByText('Lately');
  const box = screen.getByRole('combobox', { hidden: true });
  fireEvent.change(box, { target: { value: 'Acme' } });
  await waitFor(() => expect(answer).not.toBeNull());
  fireEvent.submit(box);
  expect(onPick).not.toHaveBeenCalled();
  answer!();
  await waitFor(() => expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ title: 'Acme' })));
  vi.restoreAllMocks();
});

it('gives a note the next free name, and passes on any other refusal', async () => {
  const run = vi.spyOn(engine, 'run').mockImplementation(async (_tool: string, args: object = {}) => {
    const { title } = args as { title: string };
    if (title !== 'Plan 3') throw new ToolError('INVALID_PARAMS', `File path "${title}.md" already exists (node: ${title})`);
    return { data: { node_id: 'n3' } as never, warnings: [] };
  });
  expect(await createNamed('Plan', 'text')).toEqual({ node_id: 'n3', title: 'Plan 3' });
  run.mockRejectedValueOnce(new ToolError('VALIDATION_FAILED', 'No'));
  await expect(createNamed('Plan', 'text')).rejects.toThrow('No');
  vi.restoreAllMocks();
});
