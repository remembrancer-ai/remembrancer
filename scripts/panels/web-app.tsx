// The web app's sidebars, with its own style sheets in the order its first file loads them.
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import '@vault/viz-ui/tokens.css';
import '@vault/viz-ui/styles.css';
import '@vault/chat-ui/styles.css';
import '@vault/client-core/boards.css';
import '@vault/client-core/merge.css';
import '@vault/client-core/form.css';
import '@vault/client-core/chat.css';
import '../../packages/web-app/src/styles/obsidian-names.css';
import '../../packages/web-app/src/styles/app.css';
import { curator, engine } from '../../packages/web-app/src/lib/server.js';
import { applyTheme } from '../../packages/web-app/src/lib/theme.js';
import { VaultProvider } from '../../packages/web-app/src/lib/vault.js';
import type { FullNote } from '../../packages/web-app/src/note/note.js';
import { NotePreview } from '../../packages/web-app/src/note/preview.js';
import { NoteRail } from '../../packages/web-app/src/note/rail.js';
import { call, fullNode, LONG, WORD, wikiApi } from './made-up.js';

Object.assign(engine, { call });
Object.assign(curator, { call: async (request: { name: string }) => ({ content: [{ type: 'text', text: JSON.stringify(request.name === 'curator-status' ? await wikiApi.status() : {}) }] }), listTools: async () => ['curator-status', 'rebuild-project-wiki', 'refresh-wiki-page', 'preview-wiki-refresh', 'wiki-refresh-status'].map((name) => ({ name, inputSchema: { type: 'object' } })) });

const HEADINGS = [LONG, 'X', WORD, 'What is left'].map((text, i) => ({ text, level: i % 3 + 1, line: i }));
const rail = (id: string): ReactNode => <NoteRail note={fullNode(id) as unknown as FullNote} headings={HEADINGS as never} onShowHeading={() => {}} onOpen={() => {}} />;
const PANELS: Record<string, () => ReactNode> = {
  'rail-project': () => rail('alpha'), 'rail-wiki-page': () => rail('sub'), 'rail-wiki-home': () => rail('home'), 'rail-dossier': () => rail('dossier'), 'rail-source': () => rail('long'),
  'preview-project': () => <NotePreview target={{ nodeId: 'alpha' }} onOpen={() => {}} onClose={() => {}} />,
  'preview-task': () => <NotePreview target={{ nodeId: 'task-long' }} onOpen={() => {}} onClose={() => {}} />,
};

const query = new URLSearchParams(location.search);
applyTheme(query.get('theme') === 'dark' ? 'dark' : 'light');
const content = PANELS[query.get('panel') ?? ''];
if (!content) document.body.textContent = Object.keys(PANELS).join('\n');
else {
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = `#panel > .is-side { position: static !important; flex: none !important; width: ${query.get('width')}px !important; }`;
  document.body.innerHTML = '<div class="wa-split" id="panel"></div>';
  createRoot(document.getElementById('panel')!).render(<VaultProvider session={{ signedIn: true, curator: true, providers: [] }}>{content()}</VaultProvider>);
}
