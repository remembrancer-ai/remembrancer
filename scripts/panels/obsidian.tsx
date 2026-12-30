// The Obsidian plugin's sidebar panels, each in the elements Obsidian puts around a view.
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import { ProvenanceInspector, TaskChipLinks, TaskChipProvider, VizClientProvider, type InspectorTarget } from '@vault/viz-ui';
import { ChatPane } from '@vault/client-core/chat';
import { ObsidianTaskChips } from '../../packages/obsidian-plugin/src/chips/task-chips.js';
import { NoteRelations } from '../../packages/obsidian-plugin/src/related/relations.js';
import { RelatedPanel } from '../../packages/obsidian-plugin/src/related/RelatedPanel.js';
import { fakeVault } from '../../packages/obsidian-plugin/test/tasks/fake-vault.js';
import { stringifyYaml } from '../../packages/obsidian-plugin/test/__stubs__/obsidian.js';
import { TYPES, VAULT } from '../../packages/client-core/test/form/fixtures.js';
import { chatProps } from './chat.js';
import { call, LONG, NODES, pathOf, wikiApi } from './made-up.js';

const files = Object.fromEntries(NODES.map((node) => [pathOf(node).replace(/[?:]/g, ''), `---\n${stringifyYaml({ types: node.types, ...node.fields })}---\n${node.id === 'other' ? '[[Project Alpha]] and [[Book the room]]' : ''}`]));
const vault = fakeVault(files);
const types = new Map(TYPES.map((type) => [type.name, type]));
const nothing = async (): Promise<void> => {};
const chips = new ObsidianTaskChips(vault.app as never, { vault: () => ({ vocabulary: VAULT, timeZone: 'UTC' }), typeKey: () => 'types', notify: () => {}, types: () => types, write: nothing as never });
const relations = new NoteRelations(vault.app as never, chips, () => types);
const related = (id: string): ReactNode => {
  const path = pathOf(NODES.find((node) => node.id === id)!);
  return <RelatedPanel tools chips={chips} relations={relations} note={{ path, title: path.replace(/^.*\//, '').replace(/\.md$/, '') }} onEdit={() => {}} onNew={() => {}} onOpen={() => {}} />;
};
const nightlyOff: typeof wikiApi = { ...wikiApi, status: async () => ({ ...await wikiApi.status(), wiki_reconciliation_mode: 'off' }) };
const wiki = (id: string, more: Partial<Parameters<typeof ProvenanceInspector>[0]> = {}): ReactNode => {
  const node = NODES.find((one) => one.id === id)!;
  const target: InspectorTarget = { nodeId: id, title: node.title, path: pathOf(node) };
  return (
    <VizClientProvider call={call} vocabulary={VAULT} timeZone="UTC">
      <ProvenanceInspector target={target} targetError={null} connectionKey={1} hasInspectionTool hasImpactTool onOpenNode={nothing} pinned={false} onTogglePin={() => {}} onReviewBuild={() => {}} onRefreshHome={nothing as never}
        onRebuildWiki={() => {}} onBuildDossier={() => {}} onCreateTopicWiki={() => {}} findWiki={async ({ nodeId }) => (nodeId === 'alpha' ? { name: 'Project Alpha', kind: 'project' } : null)} wikiApi={wikiApi} dossierApi={{ status: wikiApi.status } as never}
        dossierKind={(of) => (of.includes('person') ? 'person' as never : null)} {...more} />
    </VizClientProvider>
  );
};

/** By name: the type of the view, for the rules that go by it, and what is in it. */
const PANELS: Record<string, [view: string, content: () => ReactNode]> = {
  'related-project': ['vault-task-panel', () => related('alpha')],
  'related-task': ['vault-task-panel', () => related('task-long')],
  'related-short': ['vault-task-panel', () => related('task-short')],
  'wiki-page': ['vault-provenance-view', () => wiki('sub', { highlightInputIds: ['a', 'c'], backTo: LONG, wikiApi: nightlyOff, onOpenNightlySetting: () => {} })],
  'wiki-home': ['vault-provenance-view', () => wiki('home')],
  'wiki-dossier': ['vault-provenance-view', () => wiki('dossier')],
  'wiki-source': ['vault-provenance-view', () => wiki('long')],
  chat: ['vault-chat-view', () => (
    <TaskChipProvider source={chips.beside}><TaskChipLinks><VizClientProvider call={call} vocabulary={VAULT} timeZone="UTC"><ChatPane {...chatProps} /></VizClientProvider></TaskChipLinks></TaskChipProvider>
  )],
};

const query = new URLSearchParams(location.search);
const names = query.get('panel') ?? '';
document.body.className = `${query.get('theme') === 'dark' ? 'theme-dark' : 'theme-light'} mod-linux is-frameless obsidian-app show-inline-title`;
if (!PANELS[names]) document.body.textContent = Object.keys(PANELS).join('\n');
else {
  const [view, content] = PANELS[names];
  document.body.innerHTML = `<div class="app-container"><div class="horizontal-main-container"><div class="workspace is-right-sidedock-open"><div class="workspace-split mod-vertical mod-root"></div><div class="workspace-split mod-horizontal mod-sidedock mod-right-split" style="width:${query.get('width')}px;flex:none"><div class="workspace-tabs mod-top"><div class="workspace-tab-container"><div class="workspace-leaf"><div class="workspace-leaf-content" data-type="${view}"><div class="view-content${view === 'vault-task-panel' ? ' vt-panel-view' : ''}" id="panel"></div></div></div></div></div></div></div></div></div>`;
  createRoot(document.getElementById('panel')!).render(content());
}
