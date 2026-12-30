import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { MergeNotes } from '../../src/merge/MergeNotes.js';
import { MergeUnsure, NotesChanged, type MergeApi, type MergePreview } from '../../src/merge/merge-client.js';

afterEach(cleanup);

const plain: MergePreview = {
  conflicts: [], gains: [], types: [], alias: true, text: 'added',
  links: { notes: 2, examples: [{ id: 'n', title: 'Log', path: 'Log.md' }], left: [] },
  wiki: { removed: [], moved: [], links_left: 0 }, moved: { memories: 0, board_links: 0, conversation_links: 0, transcripts: 0 },
};
const done = { operationId: 'op', notes: 2, warnings: [] };

let api: { [K in keyof MergeApi]: ReturnType<typeof vi.fn> };
const on = { close: vi.fn(), open: vi.fn(), busy: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks();
  api = { preview: vi.fn(async () => plain), merge: vi.fn(async () => done), undo: vi.fn(async () => ({ undone: true, changed: [] })), close: vi.fn(async () => {}) };
});
async function show(preview: Partial<MergePreview> = {}, project = true) {
  api.preview.mockResolvedValue({ ...plain, ...preview });
  const view = render(<MergeNotes api={api as unknown as MergeApi} gone="Beta" kept="Alpha" project={project} undoLater="Ask for an undo later."
    onClose={on.close} onOpenKept={on.open} onBusy={on.busy} />);
  await act(async () => {});
  return view;
}
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const text = () => document.body.textContent ?? '';

describe('MergeNotes', () => {
  it('says what will happen, and merges only when asked', async () => {
    await show({ gains: ['company', 'tags'], types: ['client'], moved: { memories: 4, board_links: 1, conversation_links: 0, transcripts: 0 } });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Merge “Beta” into “Alpha”?');
    for (const line of ['“Beta” is removed, and “Alpha” stays.', '2 nodes that link to it will link to “Alpha”.', 'Its text is added to “Alpha”.',
      '“Alpha” also gets its company and tags.', '“Alpha” also gets the type client.',
      '“Alpha” gets the alias “Beta”, so the old name still finds it.', '4 memories and 1 board link move to “Alpha”.', 'and 1 more']) expect(text()).toContain(line);
    expect(api.merge).not.toHaveBeenCalled();

    await press('Merge nodes');
    expect(api.merge).toHaveBeenCalledWith([]);
    expect(on.busy.mock.calls).toEqual([[true], [false]]);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('“Beta” is now part of “Alpha”');
    expect(text()).toContain('2 nodes now link to “Alpha”.');
    await press('Open “Alpha”');
    expect(on.open).toHaveBeenCalled();
  });

  it('says how much of the text is new when the kept node has the rest (#985)', async () => {
    await show({ newLines: 1 });
    expect(text()).toContain('1 line of its text is new, and is added to “Alpha”. The rest is there already.');
    cleanup();
    await show({ newLines: 2 });
    expect(text()).toContain('2 lines of its text are new, and are added to “Alpha”.');
    cleanup();
    await show({ text: 'same' });
    expect(text()).toContain('“Alpha” has all of its text already, so nothing is added.');
  });

  it('keeps the kept note\'s value unless the other is chosen', async () => {
    await show({ conflicts: [{ field: 'date', kept: '2026-02-02', gone: '2026-01-01', take: '[[2026-01-01]]' }, { field: 'stage', kept: 'one', gone: ['two', 'three'], take: ['two', 'three'] }] });
    const radios = screen.getAllByRole<HTMLInputElement>('radio');
    expect(radios.map(radio => radio.checked)).toEqual([true, false, true, false]);
    expect(screen.getByRole('radio', { name: /two, three/ })).toBe(radios[3]);
    fireEvent.click(radios[1]!);
    fireEvent.click(radios[3]!);
    fireEvent.click(radios[2]!);
    await press('Merge nodes');
    expect(api.merge).toHaveBeenCalledWith(['date']);
  });

  it('lists the wiki pages a merge deletes, and marks what no rebuild brings back', async () => {
    await show({ wiki: { links_left: 1, moved: [], removed: [
      { id: 'h', title: 'Beta Wiki', path: 'h', pinned: false, own_text: false }, { id: 't', title: 'Beta — Timeline', path: 't', pinned: true, own_text: true }] } });
    expect(text()).toContain('Wiki pages that are deleted');
    expect(text()).toContain('Rebuild it afterwards to include what “Beta” had.');
    const items = screen.getAllByRole('listitem').map(item => item.textContent);
    expect(items).toContain('Beta Wiki');
    expect(items).toContain('Beta — Timeline (pinned and has text outside the generated sections)');
    expect(text()).toContain('1 node links to one of these pages. Those links will stop working.');
  });

  it('says a project\'s wiki that moves has to be set up again, and nothing of the kind for a dossier', async () => {
    const wiki = { removed: [], links_left: 0, moved: [{ id: 'h', title: 'Beta Wiki', path: 'h' }, { id: 't', title: 'Beta — Timeline', path: 't' }] };
    const view = await show({ wiki });
    expect(text()).toContain('Its wiki (2 pages) becomes the wiki of “Alpha”. It isn\'t updated again until you run “Create project wiki” on “Alpha”.');
    view.unmount();
    await show({ wiki }, false);
    expect(text()).toContain('Its wiki (2 pages) becomes the wiki of “Alpha”.');
    expect(text()).not.toContain('Create project wiki');
  });

  it('shows a refusal in Engine\'s words and checks again on request', async () => {
    api.preview.mockRejectedValueOnce(new Error('“Beta” has a change Engine has not read yet. Try again in a moment.'));
    render(<MergeNotes api={api as unknown as MergeApi} gone="Beta" kept="Alpha" project undoLater="Ask for an undo later." onClose={on.close} onOpenKept={on.open} onBusy={on.busy} />);
    await act(async () => {});
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Can\'t merge “Beta” into “Alpha”');
    expect(screen.getByRole('alert').textContent).toContain('has a change Engine has not read yet');
    expect(screen.queryByRole('button', { name: 'Merge nodes' })).toBeNull();
    await press('Check again');
    expect(screen.getByRole('button', { name: 'Merge nodes' })).toBeTruthy();
  });

  it('checks again when a note changed under it, and keeps the form after a refusal', async () => {
    await show();
    api.merge.mockRejectedValueOnce(new NotesChanged());
    await press('Merge nodes');
    expect(api.preview).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toContain('Something changed since this was checked');
    api.merge.mockRejectedValueOnce(new Error('Validation failed.'));
    await press('Merge nodes');
    expect(screen.getByRole('alert').textContent).toBe('Validation failed.');
    expect(screen.getByRole('button', { name: 'Merge nodes' })).toBeTruthy();
  });

  it('does not claim a result when no answer came', async () => {
    await show();
    api.merge.mockRejectedValueOnce(new MergeUnsure());
    await press('Merge nodes');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Did the merge go through?');
    expect(text()).toContain('If “Beta” is gone from your vault, it did.');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Merge nodes' })).toBeNull();
  });

  it('undoes the merge, and says what stays', async () => {
    await show({ moved: { memories: 1, board_links: 0, conversation_links: 0, transcripts: 0 } });
    await press('Merge nodes');
    await press('Undo');
    expect(api.undo).toHaveBeenCalledWith('op', false);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('The merge is undone');
    expect(text()).toContain('What Engine had moved to “Alpha” (memories, boards, chats, transcripts) stays there.');
  });

  it('asks before an undo that would leave changed notes behind', async () => {
    await show();
    await press('Merge nodes');
    api.undo.mockResolvedValueOnce({ undone: false, changed: ['Projects/Alpha.md'] }).mockResolvedValueOnce({ undone: true, changed: ['Projects/Alpha.md', 'Log.md'] });
    await press('Undo');
    expect(text()).toContain('Changed since the merge: Projects/Alpha.md. Undoing now leaves that node as it is and puts everything else back. It can only be undone once.');
    await press('Undo the rest');
    expect(api.undo).toHaveBeenLastCalledWith('op', true);
    // What the undo says it left, not what the check had named.
    expect(text()).toContain('Left as they were: Projects/Alpha.md and Log.md.');
  });
});
