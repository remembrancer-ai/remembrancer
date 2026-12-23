import { useMemo, useState, type ReactNode } from 'react';
import { ADVANCED_SETTING_KEYS, descriptorsFor, settingsNoteOfKey, settingsNotePath, VAULT_FIELD_KEYS, VAULT_KIND_KEYS, type FeatureRow, type FeatureSection, type SettingDescriptor, type SettingsDomain } from '@vault/settings-registry';
import { href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import { openNote, useVault } from '../lib/vault.js';
import { Connection } from '../settings/connection.js';
import { Feature, SettingList } from '../settings/features.js';
import { Models } from '../settings/models.js';
import { Setting } from '../settings/setting.js';
import { keyLabel, plain, type Overview } from '../settings/settings.js';
import { Icon, type Glyph } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { Button, Loading, Quiet, Trouble } from '../ui/parts.js';

const PAGES: ReadonlyArray<{ id: string; label: string; icon: Glyph; what: string; curator?: boolean }> = [
  { id: 'models', label: 'Models', icon: 'sparkles', what: 'Which models may be used, what they cost, and what each job runs on' },
  { id: 'curator', label: 'What runs by itself', icon: 'moon', what: 'The Curator’s nights, its limits, and how it builds wikis' },
  { id: 'memory', label: 'Memory', icon: 'layers', what: 'Where facts are collected from, and how repeats are settled' },
  { id: 'engine', label: 'Files and backups', icon: 'archive', what: 'Reading files, links, backups, and how long logs are kept' },
  { id: 'vault', label: 'Vault map', icon: 'schema', what: 'What your vault calls a project, a task, a due date' },
  { id: 'chat', label: 'Chat', icon: 'chat', what: 'Its models, its limits and its instructions' },
  { id: 'wiki', label: 'Wiki pages', icon: 'book', what: 'What a wiki’s home shows' },
  { id: 'connection', label: 'Connection', icon: 'link', what: 'Services, keys, and opening this from elsewhere' },
];
const MEMORY = ['memories-from-notes', 'memories-from-chats', 'settling-contradictions', 'merging-memories'];
const SECTIONS: ReadonlyArray<{ id: FeatureSection; title: string }> = [{ id: 'general', title: 'Limits and hours' }, { id: 'nightly', title: 'Overnight' }, { id: 'on-build', title: 'When a wiki is built' }, { id: 'defaults', title: 'Defaults and prompts' }];

const useDescriptors = (domain: SettingsDomain): SettingDescriptor[] => useMemo(() => descriptorsFor(domain), [domain]);

function Group({ title, children }: { title: string; children: ReactNode }) { return <><h2 className="wa-group-title">{title}</h2>{children}</>; }

function Advanced({ domain }: { domain: 'curator' | 'engine' }) {
  const [open, setOpen] = useState(false);
  const settings = useDescriptors(domain).filter((descriptor) => ADVANCED_SETTING_KEYS[domain].includes(descriptor.key));
  return <section className="wa-card"><header className="wa-card-head"><h2>{domain === 'engine' ? 'How long things are kept, and size limits' : 'Size limits'}</h2><Button pressed={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Settings'}</Button></header>{open && <SettingList settings={settings} />}</section>;
}

/** The names the vault uses, by what they are for. */
function VaultMap() {
  const all = useDescriptors('vault');
  const pick = (test: (key: string) => boolean): SettingDescriptor[] => all.filter((descriptor) => test(descriptor.key));
  const kinds = (key: string): boolean => (VAULT_KIND_KEYS as readonly string[]).includes(key);
  const fields = (key: string): boolean => (VAULT_FIELD_KEYS as readonly string[]).includes(key);
  const statuses = (key: string): boolean => /Status(es)?$/.test(key);
  const folders = (key: string): boolean => key.endsWith('Dir');
  const card = (title: string, settings: SettingDescriptor[], names: 'type' | 'field' | null = null) => <section className="wa-card"><header className="wa-card-head"><h2>{title}</h2></header><div className="wa-settings">{settings.map((descriptor) => <Setting key={descriptor.key} descriptor={descriptor} names={names} label={keyLabel(descriptor.key).replace(/ (type|field|dir)$/, '')} />)}</div></section>;
  return <>{card('Types of note', pick(kinds), 'type')}{card('Fields', pick(fields), 'field')}{card('What each status means', pick(statuses))}{card('You, and what memories are about', pick((key) => !kinds(key) && !fields(key) && !statuses(key) && !folders(key)))}{card('Folders', pick(folders))}</>;
}

/** The notes a page's settings are kept in, which can be edited just as well. */
function Notes({ settings }: { settings: SettingDescriptor[] }) {
  const { map } = useVault();
  const paths = [...new Set(settings.flatMap((descriptor) => { const note = settingsNoteOfKey(descriptor.domain, descriptor.key); return note ? [settingsNotePath(map.settingsDir, note)] : []; }))];
  const open = (path: string): void => { engine.run<{ id: string }>('get-node', { file_path: path }).then(({ data }) => openNote({ nodeId: data.id }), sayTrouble); };
  if (paths.length === 0) return null;
  return <p className="wa-dim">Each of these is also a line in {paths.length === 1 ? 'a note' : 'your notes'} you can edit: {paths.map((path, i) => <span key={path}>{i > 0 && ', '}<button type="button" className="wa-link" onClick={() => open(path)}>{path}</button></span>)}.</p>;
}

function Body({ page }: { page: string }) {
  const { settings, session } = useVault();
  const chat = useDescriptors('chat');
  const wiki = useDescriptors('wiki');
  const all = useDescriptors(page === 'engine' ? 'engine' : page === 'vault' ? 'vault' : 'curator');
  if (page === 'connection') return <Connection />;
  if (page === 'models') return <Models />;
  if (!settings.data) return settings.error ? <Trouble retry={settings.reload}>{settings.error}</Trouble> : <Loading />;
  const features = (settings.data as Overview).features ?? [];
  const cards = (rows: FeatureRow[]) => rows.map((feature) => <Feature key={feature.feature} feature={feature} />);
  switch (page) {
    case 'vault': return <><Notes settings={all} /><VaultMap /></>;
    case 'chat': return <><Notes settings={chat} /><section className="wa-card"><SettingList settings={chat} /></section></>;
    case 'wiki': return <><Notes settings={wiki} /><section className="wa-card"><SettingList settings={wiki} /></section></>;
    case 'engine': return <><Notes settings={all} />{cards(features.filter((feature) => feature.domain === 'engine' && !MEMORY.includes(feature.feature)))}<Advanced domain="engine" /></>;
    case 'memory': return <>{!session.curator && <Quiet>The app isn’t connected to a Curator, which does the collecting. These settings are kept for it all the same.</Quiet>}{cards(MEMORY.flatMap((id) => features.filter((feature) => feature.feature === id)))}</>;
    default: return <><Notes settings={all} />{SECTIONS.map((section) => <Group key={section.id} title={section.title}>{cards(features.filter((feature) => feature.domain === 'curator' && feature.section === section.id && !MEMORY.includes(feature.feature)))}</Group>)}<Advanced domain="curator" /></>;
  }
}

export default function SettingsPage() {
  const { parts } = usePlace();
  const { settings } = useVault();
  const page = PAGES.find((entry) => entry.id === parts[1]) ?? PAGES[0]!;
  const issues = Object.entries(settings.data?.domains ?? {}).flatMap(([domain, about]) => (about?.issues ?? []).flatMap((issue) => (typeof issue === 'object' && issue.message ? [{ domain, message: issue.message }] : [])));
  const mine = issues.filter((issue) => issue.domain === (page.id === 'memory' ? 'curator' : page.id));
  return (
    <div className="wa-page is-full">
      <header className="wa-head"><h1>Settings</h1><span className="wa-dim">{page.what}</span></header>
      <div className="wa-split">
        <nav className="is-list wa-tree" aria-label="Settings">{PAGES.map((entry) => <Link key={entry.id} className={`wa-leaf${entry.id === page.id ? ' is-on' : ''}`} to={href('settings', entry.id)}><Icon name={entry.icon} size={15} />{entry.label}{issues.some((issue) => issue.domain === entry.id) && <span className="wa-dot is-blocked" title="Something here needs a look" />}</Link>)}</nav>
        <div className="is-body"><div className="wa-stack">{mine.map((issue) => <Trouble key={issue.message}>{plain(issue.message)}</Trouble>)}<Body page={page.id} /></div></div>
      </div>
    </div>
  );
}
