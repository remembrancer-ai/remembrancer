import { act } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import type { EngineConnection } from '../../src/engine/transport.js';
import VaultEnginePlugin from '../../src/main.js';
import { VaultMapIndex } from '../../src/engine/vault-map.js';
import { MergeModal, MergeTargetModal } from '../../src/merge/merge-modal.js';
import { LastMarkdownTarget } from '../../src/provenance/note-target.js';
import { DEFAULT_VIEW_VOCABULARY } from '@vault/viz-ui';

vi.mock('../../src/view/engine-view.js', () => ({ EngineView: class {}, VIEW_TYPE_ENGINE: 'engine' }));
vi.mock('../../src/chat/chat-view.js', () => ({ ChatView: class {}, VIEW_TYPE_CHAT: 'chat' }));
vi.mock('../../src/boards/board-view.js', () => ({ BoardView: class {}, VIEW_TYPE_BOARD: 'board' }));
vi.mock('../../src/settings-tab.js', () => ({ VaultSettingTab: class {} }));
vi.mock('../../src/models/discover-modal.js', () => ({ DiscoverModelsModal: class {} }));
vi.mock('obsidian', async importOriginal => ({ ...(await importOriginal<object>()), Plugin: class {} }));

const note = (path: string, extension = 'md') => Object.assign(new TFile(), {
  path, extension, basename: path.replace(/^.*\//, '').replace(/\.\w+$/, ''), parent: { path: path.includes('/') ? path.replace(/\/[^/]*$/, '') : '/' },
});
const files = [note('Projects/Alpha.md'), note('Projects/Beta.md'), note('People/Ann.md'), note('Wikis/Alpha Wiki.md')];
const types: Record<string, string[]> = { 'Projects/Alpha.md': ['project'], 'Projects/Beta.md': ['project'], 'People/Ann.md': ['person'], 'Wikis/Alpha Wiki.md': ['wiki'] };
const app = {
  vault: { getMarkdownFiles: () => files, read: vi.fn(async () => 'x') },
  metadataCache: {
    getFileCache: (file: TFile) => ({ frontmatter: { types: types[file.path] } }),
    fileToLinktext: (file: TFile) => file.basename,
    getFirstLinkpathDest: (name: string) => files.find(file => file.basename === name) ?? null,
  },
};
const deps = { typeKey: () => 'types', vocabulary: () => DEFAULT_VIEW_VOCABULARY, wikiType: () => 'wiki' };

it('offers notes of the same type before anything is typed, then any note but itself and wiki pages', () => {
  const picked: TFile[] = [];
  const modal = new MergeTargetModal(app as never, files[1]!, deps, file => picked.push(file));
  expect(modal.getSuggestions('').map(target => target.label)).toEqual(['Alpha']);
  expect(modal.getSuggestions('a').map(target => target.label)).toEqual(['Alpha', 'Ann']);
  expect(modal.getSuggestions('beta')).toEqual([]);
  modal.onChooseSuggestion(modal.getSuggestions('')[0]!);
  expect(picked).toEqual([files[0]]);
});

it('closes its connection with the dialog, and stays open while a merge is on its way', async () => {
  let answer: (value: unknown) => void = () => {};
  const reply = (body: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] });
  const preview = { fields: { carried: [], combined: [], conflicts: [] }, types_added: [], aliases_added: [], body: { joined: [], same_text: [] },
    links: { notes: 0, examples: [], fields_left_alone: [] }, wiki: { removed: [], moved: [], links_left: 0 },
    moved: { memories: 0, board_links: 0, conversation_links: 0, transcripts: 0 } };
  const close = vi.fn(async () => {});
  const call = vi.fn(async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
    if (name === 'get-node') return reply({ ok: true, data: { id: String(args['file_path']), version: 1, types: [], metadata: {} } });
    if (args['dry_run']) return reply({ ok: true, data: preview });
    return new Promise(resolve => { answer = () => resolve(reply({ ok: true, data: { ...preview, operation_id: 'op' } })); });
  });
  const modal = new MergeModal(app as never, { gone: files[1]!, kept: files[0]!, project: true,
    connect: async () => ({ call, close, listTools: async () => [] }) as unknown as EngineConnection });
  document.body.append(modal.contentEl);
  await act(async () => { modal.open(); });
  const button = (name: string) => [...modal.contentEl.querySelectorAll('button')].find(el => el.textContent === name)!;
  await act(async () => { button('Merge nodes').click(); });
  modal.close();
  expect(modal.contentEl.textContent).toContain('Merging…');
  expect(close).not.toHaveBeenCalled();
  await act(async () => { answer(null); });
  expect(modal.contentEl.textContent).toContain('“Beta” is now part of “Alpha”');
  await act(async () => { modal.close(); });
  expect(close).toHaveBeenCalled();
  modal.contentEl.remove();
});

async function command(active: TFile | null, engineUrl = 'http://fixture/mcp') {
  const addCommand = vi.fn();
  const handlers: Array<[string, (...args: unknown[]) => void]> = [];
  const plugin = Object.assign(Object.create(VaultEnginePlugin.prototype), {
    app: { ...app, workspace: { activeLeaf: null, on: (name: string, handler: (...args: unknown[]) => void) => { handlers.push([name, handler]); return {}; },
      getActiveFile: () => active, getLeavesOfType: () => [] } },
    settings: { engineUrl, token: '', curatorUrl: '', curatorToken: '' },
    inspectionConnection: { url: '', token: '' }, inspectionTarget: new LastMarkdownTarget(),
    loadSettings: async () => {}, registerTaskChips: vi.fn(), registerTasks: vi.fn(), registerTypeMenu: vi.fn(), registerEvent: vi.fn(), register: vi.fn(), registerView: vi.fn(),
    registerMarkdownPostProcessor: vi.fn(), addCommand, addRibbonIcon: vi.fn(), addSettingTab: vi.fn(),
    projectWikis: { offers: () => false }, vaultMap: new VaultMapIndex(async () => { throw new Error('offline'); }), typeKey: { current: () => 'types' },
  });
  await plugin.onload();
  return { merge: addCommand.mock.calls.map(([c]) => c).find(c => c.id === 'merge-note'), handlers };
}

it('is offered on any Markdown note but a wiki page, from the palette and the file menu', async () => {
  const { merge, handlers } = await command(files[1]!);
  expect(merge).toMatchObject({ name: 'Merge this note into…' });
  expect(merge.checkCallback(true)).toBe(true);
  const titles = (file: TFile): string[] => {
    const added: string[] = [];
    const item = { setTitle: (title: string) => { added.push(title); return item; }, setIcon: () => item, onClick: () => item };
    for (const [name, handler] of handlers) if (name === 'file-menu') handler({ addItem: (build: (i: unknown) => void) => build(item) }, file);
    return added;
  };
  expect(titles(files[2]!)).toContain('Merge this note into…');
  expect(titles(files[3]!)).not.toContain('Merge this note into…');
  for (const off of [await command(files[3]!), await command(note('Plan.canvas', 'canvas')), await command(null), await command(files[1]!, ' ')]) {
    expect(off.merge.checkCallback(true)).toBe(false);
  }
});
