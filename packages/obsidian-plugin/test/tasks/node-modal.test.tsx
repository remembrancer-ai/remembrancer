import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, within } from '@testing-library/react';
import type { TFile } from 'obsidian';
import { readLineIn } from '../../src/tasks/line-link.js';
import { NewTypeModal } from '../../src/tasks/new-type-modal.js';
import { NodeModal } from '../../src/tasks/node-modal.js';
import { TaskWriter } from '../../src/tasks/task-writer.js';
import type { DefinedType, FieldRule } from '../../src/engine/note-types.js';
import { fakeEditor } from './fake-editor.js';
import { fakeVault, frontmatterOf } from './fake-vault.js';
import { definedFields, TASK_SCHEMA, TYPES, VAULT } from './fixtures.js';

afterEach(() => { cleanup(); document.body.replaceChildren(); });
const TASK: DefinedType = { name: 'task', label: 'Task', icon: null, managed: false, fields: definedFields(TASK_SCHEMA.fields), newNotes: { directory: 'Tasks', filenameTemplate: null } };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

const NOTES = (): Record<string, string> => ({
  'Notes/Today.md': '',
  'People/Avery.md': '---\ntypes:\n  - person\n---\n\nText stays.\n',
  'Wikis/Home.md': '---\ntypes:\n  - wiki\n---\n',
});

/** The form for a line whose `#name` was just picked. */
async function opened(text: string, type = 'meeting', notes: Record<string, string> = {}) {
  const vault = fakeVault({ ...NOTES(), ...notes }, ['Meetings']);
  const notify = vi.fn(), shows = vi.fn(() => true);
  const editor = Object.assign(fakeEditor(text, { line: 0, ch: 0 }), { focus: vi.fn() });
  const from = text.indexOf('#mee'), line = readLineIn(text, { from, to: from + 4 }, type)!;
  const context = () => ({ vault: VAULT, timeZone: 'UTC' });
  const rule = (): FieldRule => ({ types: new Map([...TYPES, TASK].map(one => [one.name, one])), wikiType: 'wiki', typeKey: 'types' });
  const now = () => new Date('2026-12-13T09:05:07Z');
  const writer = new TaskWriter(vault.app as never, { ready: () => true, vault: context, typeKey: () => 'types', schema: () => TASK_SCHEMA, rule, now, notify });
  const file = vault.app.vault.getAbstractFileByPath('Notes/Today.md') as TFile;
  const modal = new NodeModal(vault.app as never, { writer, rule, vault: context, shows, notify, now }, { editor: editor as never, file, line }, type);
  await act(async () => { modal.open(); });
  await settle();
  document.body.appendChild(modal.containerEl);
  const ui = within(modal.contentEl);
  const save = async (name: RegExp) => { fireEvent.click(ui.getByRole('button', { name })); await settle(); };
  return { vault, notify, shows, editor, modal, ui, save, isOpen: () => modal.contentEl.querySelector('form') !== null };
}
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('a line that is given a type (#1030)', () => {
  it('becomes a node with the bullets under it as its text, and its link stays', async () => {
    const { vault, editor, modal, ui, save, isOpen } = await opened('- Kickoff with [[Avery]] #mee\n  - Agenda, see [[#Terms]]\n    - Price\n- Later');
    expect(modal.titleEl.textContent).toBe('New Meeting');
    expect((ui.getByLabelText('Title') as HTMLInputElement).value).toBe('Kickoff with Avery');
    expect(vault.app.vault.create).not.toHaveBeenCalled();
    type(ui.getByLabelText('Title'), 'Kickoff');
    await save(/Create node/);
    expect(editor.lines).toEqual(['- [[Kickoff]]', '- Later']);
    expect(editor.cursor).toEqual({ line: 0, ch: 13 });
    expect(editor.focus).toHaveBeenCalled();
    const text = vault.notes.get('Meetings/Kickoff.md')!;
    expect(frontmatterOf(text)).toEqual({ types: ['meeting'], date: '[[2026-12-13]]' });
    expect(text.endsWith('---\n\n- Agenda, see [[Today#Terms]]\n  - Price\n\nLinks: [[Avery]]\n')).toBe(true);
    expect(isOpen()).toBe(false);
  });

  it('belongs to the project its note is, or is filed under, unless the line says another (#1060)', async () => {
    const removes = (ui: Awaited<ReturnType<typeof opened>>['ui']) => ui.queryAllByRole('button', { name: /^Remove / }).map(button => button.getAttribute('aria-label'));
    const project = { 'Notes/Today.md': '---\ntypes:\n  - project\n---\n' };
    const { vault, ui, save } = await opened('- Kickoff #mee', 'meeting', project);
    expect(removes(ui)).toEqual(['Remove Today']);
    await save(/Create node/);
    expect(frontmatterOf(vault.notes.get('Meetings/Kickoff.md')!)['project']).toEqual(['[[Today]]']);
    cleanup();
    const filed = {
      'Notes/Today.md': '---\ntypes:\n  - task\nproject:\n  - "[[Kitchen remodel]]"\n---\n',
      'Projects/Kitchen remodel.md': '---\ntypes:\n  - project\n---\n',
    };
    expect(removes((await opened('- Kickoff #mee', 'meeting', filed)).ui)).toEqual(['Remove Kitchen remodel']);
  });

  it('is as it was when the form is closed, and changes in the form are not dropped without asking', async () => {
    const { vault, editor, modal, ui, isOpen } = await opened('- Kickoff #mee');
    type(ui.getByLabelText('Title'), 'Kick-off');
    act(() => { modal.close(); });
    expect(isOpen()).toBe(true);
    fireEvent.click(ui.getByRole('button', { name: 'Discard' }));
    expect(isOpen()).toBe(false);
    expect(editor.lines).toEqual(['- Kickoff #mee']);
    expect(vault.app.vault.create).not.toHaveBeenCalled();
  });

  it('is left alone when it changed, or another note was opened there, and the node is said to be made', async () => {
    for (const change of ['text', 'note'] as const) {
      const { vault, editor, shows, notify, save } = await opened('- Kickoff #mee');
      if (change === 'text') editor.lines[0] = '- Kickoff #mee at noon'; else shows.mockReturnValue(false);
      const before = [...editor.lines];
      await save(/Create node/);
      expect(vault.notes.has('Meetings/Kickoff.md')).toBe(true);
      expect(editor.lines).toEqual(before);
      expect(notify).toHaveBeenCalledWith('Made “Kickoff”. The line changed meanwhile, so it was left as it is.');
    }
  });

  it('gives the type to the note it links to, when it is that link alone, and keeps the bullets', async () => {
    const { vault, editor, modal, ui, notify, save } = await opened('- [[Avery]] #mee\n  - Call back');
    expect(modal.titleEl.textContent).toBe('Give “Avery” the type Meeting');
    expect(ui.queryByLabelText('Title')).toBeNull();
    await save(/Give the type/);
    expect(frontmatterOf(vault.notes.get('People/Avery.md')!)).toEqual({ types: ['person', 'meeting'], date: '[[2026-12-13]]' });
    expect(editor.lines).toEqual(['- [[Avery]]', '  - Call back']);
    expect(notify).toHaveBeenCalledWith('“Avery” has the type Meeting now.');
    expect(vault.app.vault.create).not.toHaveBeenCalled();
  });

  it('leaves its checkbox behind when the note becomes a task, a ticked one as a done task', async () => {
    const { vault, editor, save } = await opened('- [x] [[Avery]] #mee\n  - Call back', 'task');
    await save(/Give the type/);
    expect(editor.lines).toEqual(['- [[Avery]]', '  - Call back']);
    expect(frontmatterOf(vault.notes.get('People/Avery.md')!)).toMatchObject({ types: ['person', 'task'], status: 'done', completedDate: '2026-12-13' });
  });

  it('opens no form for a note that has the type already, or that Engine writes', async () => {
    const has = await opened('- [[Avery]] #mee', 'person');
    expect(has.isOpen()).toBe(false);
    expect(has.notify).toHaveBeenCalledWith('“Avery” has the type Person already.');
    expect(has.editor.lines).toEqual(['- [[Avery]]']);
    const wiki = await opened('- [[Home]] #mee');
    expect(wiki.isOpen()).toBe(false);
    expect(wiki.notify).toHaveBeenCalledWith("Remembrancer writes the page “Home” itself, so its type can't be changed.");
    expect(wiki.editor.lines).toEqual(['- [[Home]] #mee']);
  });

  it('makes the node a link names when there is none yet', async () => {
    const { vault, editor, ui, save } = await opened('- [[Work/Kickoff]] #mee\n  - Agenda');
    expect((ui.getByLabelText('Title') as HTMLInputElement).value).toBe('Kickoff');
    await save(/Create node/);
    expect(vault.notes.get('Meetings/Kickoff.md')!.endsWith('---\n\n- Agenda\n')).toBe(true);
    expect(editor.lines).toEqual(['- [[Kickoff]]']);
  });
});

describe('a new type (#1030)', () => {
  it('is made first, then its form opens; a refusal is said in the dialog', async () => {
    const create = vi.fn(async () => {}).mockRejectedValueOnce(new Error('there is a type “recipe” already')), then = vi.fn();
    const modal = new NewTypeModal({} as never, 'recipe', create, then);
    act(() => { modal.open(); });
    document.body.appendChild(modal.containerEl);
    const ui = within(modal.contentEl), save = async () => { fireEvent.click(ui.getByRole('button', { name: 'Create type' })); await settle(); };
    expect((ui.getByLabelText('Name') as HTMLInputElement).value).toBe('recipe');
    await save();
    expect(ui.getByRole('alert').textContent).toBe('Not created: there is a type “recipe” already');
    expect(then).not.toHaveBeenCalled();
    type(ui.getByLabelText('Folder'), '/Recipes/');
    await save();
    expect(create).toHaveBeenLastCalledWith({ name: 'recipe', directory: 'Recipes' });
    expect(then).toHaveBeenCalledExactlyOnceWith('recipe');
    expect(modal.contentEl.querySelector('form')).toBeNull();
  });
});
