import { describe, expect, it, vi } from 'vitest';
import { askFirst, menuCharacter, TypeMenu, TypePicker, type PickedType } from '../../src/tasks/type-menu.js';

const TYPES = [{ name: 'task', label: 'Task', icon: null }, { name: 'meeting', label: 'Meeting', icon: '📅' }, { name: 'daily-note', label: 'Daily Note', icon: null }];
const FILE = { path: 'Notes/Today.md' };

/** The menu over one line; `|` is the cursor. */
function over(marked: string, options: { character?: string; types?: typeof TYPES; cell?: boolean; engines?: boolean } = {}) {
  const pick = vi.fn<(editor: unknown, file: unknown, picked: PickedType) => void>();
  const menu = new TypeMenu({} as never, { character: () => options.character ?? '#', types: () => options.types ?? TYPES, mayUse: () => options.engines !== true, pick });
  const ch = marked.indexOf('|'), line = marked.replace('|', '');
  const editor = { getLine: () => line, posToOffset: ({ ch: at }: { ch: number }) => at, ...(options.cell ? { inTableCell: true } : {}) };
  const found = menu.onTrigger({ line: 0, ch }, editor as never, FILE as never);
  if (found !== null) menu.context = { editor, file: FILE, ...found } as never;
  const drawn = () => found === null ? null : menu.getSuggestions(menu.context!).map((choice) => {
    const el = document.createElement('div');
    menu.renderSuggestion(choice, el);
    return el.textContent;
  });
  return { menu, pick, drawn, editor };
}

describe('the menu of types in a note (#1030)', () => {
  it('offers the types from the character on, a new type last', () => {
    expect(over('Kickoff #|').drawn()).toEqual(['Task', '📅Meeting', 'Daily Note']);
    expect(over('- Kickoff #mee|').drawn()).toEqual(['📅Meeting', 'Create type “mee”…']);
    expect(over('- [[Acme]]#mee|').drawn()).toEqual(['📅Meeting', 'Create type “mee”…']);
    expect(over('Kickoff #recipe|').drawn()).toEqual(['#recipestays a tag', 'Create type “recipe”…']);
  });

  it('leaves everything else to Obsidian: other places, a page Engine writes, no types known yet, no character chosen', () => {
    for (const text of ['##|', '# |', 'C#|', '#12|', '[[Plan #ta|', 'word|']) expect(over(text).drawn(), text).toBeNull();
    expect(over('Kickoff #mee|', { types: [] }).drawn()).toBeNull();
    expect(over('Kickoff #mee|', { character: '' }).drawn()).toBeNull();
    expect(over('Kickoff #mee|', { cell: true }).drawn()).toBeNull();
    expect(over('Kickoff #mee|', { engines: true }).drawn()).toBeNull();
  });

  it('opens at another character when one is chosen, and only there', () => {
    expect(over('Kickoff @mee|', { character: '@' }).drawn()).toEqual(['📅Meeting', 'Create type “mee”…']);
    expect(over('Kickoff @recipe|', { character: '@' }).drawn()![0]).toBe('@recipestays as it is');
    expect(over('Kickoff /mee|', { character: '/' }).drawn()).toEqual(['📅Meeting', 'Create type “mee”…']);
    expect(over('mail@mee|', { character: '@' }).drawn()).toBeNull();
    expect(over('Kickoff #mee|', { character: '@' }).drawn()).toBeNull();
  });

  it('gives what was picked and where it was typed', () => {
    const { menu, pick, editor } = over('- Kickoff #mee|');
    const [meeting, fresh] = menu.getSuggestions(menu.context!);
    const { context } = menu;
    menu.selectSuggestion(meeting!, new MouseEvent('click'));
    expect(pick).toHaveBeenLastCalledWith(editor, FILE, { type: 'meeting', typed: 'mee', from: 10, to: 14 });
    menu.context = context;
    menu.selectSuggestion(fresh!, new MouseEvent('click'));
    expect(pick).toHaveBeenLastCalledWith(editor, FILE, { type: null, typed: 'mee', from: 10, to: 14 });
  });

  it('changes nothing for a word that stays a tag', () => {
    const { menu, pick } = over('Kickoff #recipe|');
    menu.selectSuggestion(menu.getSuggestions(menu.context!)[0]!, new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(pick).not.toHaveBeenCalled();
    expect(menu.context).toBeNull();
  });

  it("is asked before Obsidian's own menus, where Obsidian keeps them as it does now", () => {
    const { menu } = over('#|'), tags = {};
    const suggests: unknown[] = [tags, menu];
    askFirst({ workspace: { editorSuggest: { suggests } } } as never, menu);
    expect(suggests).toEqual([menu, tags]);
    expect(() => askFirst({ workspace: {} } as never, menu)).not.toThrow();
  });

  it('takes one character for the setting: none that is text or starts a link', () => {
    expect(['#', '@', '#@', 'a', '7', ' ', '', '[', '#a'].map(menuCharacter)).toEqual(['#', '@', '@', '', '', '', '', '', '#']);
  });
});

it('the command lists the types to pick from, and a new one for a name that none has', () => {
  const onPick = vi.fn(), picker = new TypePicker({} as never, TYPES, onPick);
  expect(picker.getSuggestions('').map(choice => choice.kind)).toEqual(['type', 'type', 'type']);
  picker.inputEl.value = 'Recipe';
  const [fresh, ...more] = picker.getSuggestions('Recipe');
  expect(more).toEqual([]);
  picker.onChooseSuggestion(fresh!);
  expect(onPick).toHaveBeenCalledWith(null, 'Recipe');
});
