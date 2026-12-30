import { createRef, type RefObject } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import { engine, ToolError } from '../src/lib/server.js';
import { MarkdownEditor } from '../src/note/editor.js';
import { findByAnyName, findLinks, type LinkChoice } from '../src/note/find.js';
import { NotePicker } from '../src/ui/note-picker.js';
import { QuickOpen } from '../src/ui/quick-open.js';

Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const node = (title: string, fields: Record<string, unknown> = {}, folder = 'People') => ({ id: `${folder}/${title}`, title, file_path: `${folder}/${title}.md`, types: ['person'], fields });

/** A vault that answers as the Engine does: `contains` on a list looks through it as one text. */
function vault(nodes: Array<ReturnType<typeof node>>, fails: 'names' | 'links' | null = null) {
  const asked: Array<Record<string, unknown>> = [];
  vi.spyOn(engine, 'run').mockImplementation(async (_name, given) => {
    const args = given as { title_contains?: string; where?: { any: Array<{ fields: Record<string, { contains: string }> }> }; links?: string[] };
    asked.push(args as Record<string, unknown>);
    if ((fails === 'names' && args.where) || (fails === 'links' && args.links)) throw new ToolError('INTERNAL', 'no');
    const has = (value: unknown, text: string): boolean => JSON.stringify(value ?? '').toLowerCase().includes(text.toLowerCase());
    const found = args.links ? [] : args.where ? nodes.filter((one) => args.where!.any.some(({ fields }) => Object.entries(fields).some(([field, { contains }]) => has(one.fields[field], contains))))
      : nodes.filter((one) => args.title_contains === undefined || has(one.title, args.title_contains));
    return { data: { nodes: found, total: found.length, ...(args.links ? { link_targets: args.links.map((link) => ({ link, node_id: nodes.find((one) => one.title === link)?.id ?? null })) } : {}) } as never, warnings: [] };
  });
  return asked;
}

describe('finding nodes to link to (#989)', () => {
  it('finds a node by its other names, each one that holds the text, among the titles', async () => {
    vault([node('Dana Whitfield', { aliases: ['Dee', 'D. Whitfield', 'Boss'] }), node('Deena Moss'), node('Acme', { alias: 'Deep Water' })]);
    expect(await findLinks('dee')).toEqual([{ to: 'Dana Whitfield', as: 'Dee' }, { to: 'Deena Moss' }, { to: 'Acme', as: 'Deep Water' }]);
    expect(await findLinks('whit')).toEqual([{ to: 'Dana Whitfield', as: 'D. Whitfield' }, { to: 'Dana Whitfield' }]);
  });

  it('offers no other name that is the title again, or is there twice, or only matches across two of them', async () => {
    vault([node('Dana Whitfield', { aliases: ['dana whitfield', 'Dana', 'DANA', null, 7], alias: 'Dana' }), node('Lee', { aliases: ['One', 'Two'] })]);
    expect(await findLinks('dana')).toEqual([{ to: 'Dana Whitfield', as: 'Dana' }, { to: 'Dana Whitfield' }]);
    expect(await findLinks('","')).toEqual([]);
    expect(await findLinks('7')).toEqual([{ to: 'Dana Whitfield', as: '7' }]);
  });

  it('writes the path where the title leads to another node', async () => {
    vault([node('Acme', {}, 'Clients'), node('Acme', { aliases: ['Northwind'] }, 'Old')]);
    expect(await findLinks('north')).toEqual([{ to: 'Old/Acme', as: 'Northwind' }]);
  });

  it('looks for no other names before anything is typed', async () => {
    const asked = vault([node('Dana Whitfield', { aliases: ['Dee'] })]);
    expect(await findLinks(' ')).toEqual([{ to: 'Dana Whitfield' }]);
    expect(asked).toHaveLength(1);
  });

  it('still offers the titles when the other names can’t be read, and the path when a title can’t be checked', async () => {
    const nodes = [node('Dana Whitfield', { aliases: ['Dana'] })];
    vault(nodes, 'names');
    expect(await findLinks('dana')).toEqual([{ to: 'Dana Whitfield' }]);
    vault(nodes, 'links');
    expect(await findLinks('dana')).toEqual([{ to: 'People/Dana Whitfield', as: 'Dana' }, { to: 'Dana Whitfield' }]);
  });
});

describe('finding a node to open', () => {
  const PEOPLE = [node('Dana Whitfield', { aliases: ['Dee', 'Deedee'] }), node('Deena Moss', { aliases: ['Dee Dee'] }), node('Acme', { alias: 'Deep Water' })];

  it('has each node once, by its other name only where the title doesn’t hold the text', async () => {
    vault(PEOPLE);
    expect((await findByAnyName('dee')).map(({ title, as }) => [title, as])).toEqual([['Dana Whitfield', 'Dee'], ['Deena Moss', undefined], ['Acme', 'Deep Water']]);
    expect((await findByAnyName('')).map(({ title, as }) => [title, as])).toEqual([['Dana Whitfield', undefined], ['Deena Moss', undefined], ['Acme', undefined]]);
    vault(PEOPLE, 'names');
    expect((await findByAnyName('dee')).map(({ title }) => title)).toEqual(['Deena Moss']);
  });

  it('is what “Find a node” does, and says whose name it is', async () => {
    vault(PEOPLE);
    render(<QuickOpen open onClose={() => {}} onGo={() => {}} />);
    fireEvent.change(screen.getByLabelText('Find a node', { selector: 'input' }), { target: { value: 'dee' } });
    await waitFor(() => expect(screen.getAllByRole('option', { hidden: true }).map((option) => option.querySelector('span')!.textContent)).toEqual(['Dee → Dana Whitfield', 'Deena Moss', 'Deep Water → Acme', 'Search everything for “dee”']));
  });

  it('leaves the other pickers as they were', async () => {
    const asked = vault(PEOPLE);
    render(<NotePicker title="Merge into…" placeholder="The node to keep" onPick={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Merge into…', { selector: 'input' }), { target: { value: 'dee' } });
    await waitFor(() => expect(screen.getAllByRole('option', { hidden: true }).map((option) => option.querySelector('span')!.textContent)).toEqual(['Deena Moss']));
    expect(asked.some((args) => args['where'])).toBe(false);
  });
});

describe('the menu after [[', () => {
  /** An editor with `¦` where the cursor is. */
  async function menu(marked: string, choices: LinkChoice[]) {
    const handle = createRef<EditorView>() as RefObject<EditorView | null>;
    render(<MarkdownEditor id="n1" path="Notes/One.md" text={marked.replace('¦', '')} plain={false} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => choices} findHeadings={async () => []} onFiles={async () => null} onOpenLink={() => {}} />);
    const view = handle.current!;
    act(() => { view.focus(); view.dispatch({ selection: { anchor: marked.indexOf('¦') } }); startCompletion(view); });
    await waitFor(() => expect(document.querySelector('.cm-tooltip-autocomplete li')).toBeTruthy());
    const pick = async (label: string): Promise<string> => {
      await act(async () => { fireEvent.mouseDown([...document.querySelectorAll('.cm-tooltip-autocomplete li')].find((one) => one.textContent!.startsWith(label))!); });
      const { head } = view.state.selection.main, text = view.state.doc.toString();
      return `${text.slice(0, head)}¦${text.slice(head)}`;
    };
    return { view, pick };
  }
  const DEE: LinkChoice = { to: 'Dana Whitfield', as: 'Dee' };

  it('says which node another name leads to, and shows that name in the link', async () => {
    const { view, pick } = await menu('Ask [[de¦]] first', [DEE, { to: 'Deena Moss' }]);
    expect(currentCompletions(view.state).map(({ label, detail }) => [label, detail])).toEqual([['Dee', '→ Dana Whitfield'], ['Deena Moss', undefined]]);
    expect(await pick('Dee→')).toBe('Ask [[Dana Whitfield|Dee]]¦ first');
  });

  it('keeps a table’s columns apart', async () => {
    const { pick } = await menu('| Who | What |\n| --- | --- |\n| [[de¦ | x |', [DEE]);
    expect(await pick('Dee')).toBe('| Who | What |\n| --- | --- |\n| [[Dana Whitfield\\|Dee]]¦ | x |');
  });

  it('links without a name that can’t stand in a link', async () => {
    const { pick } = await menu('[[de¦', [{ to: 'Dana Whitfield', as: 'Dee [old]' }]);
    expect(await pick('Dee')).toBe('[[Dana Whitfield]]¦');
  });

  it('goes on to the headings of the node itself with #', async () => {
    const { view } = await menu('[[de¦]]', [DEE]);
    act(() => { view.state.facet(EditorView.inputHandler).some((handle) => handle(view, 4, 4, '#', () => view.state.update({}))); });
    expect(view.state.doc.toString()).toBe('[[Dana Whitfield#]]');
  });
});
