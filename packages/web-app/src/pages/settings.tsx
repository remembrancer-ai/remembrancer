import { useMemo, useState, type ReactNode } from 'react';
import { ADVANCED_SETTING_KEYS, descriptorsFor, settingsNoteOfKey, settingsNotePath, VAULT_FIELD_KEYS, VAULT_KIND_KEYS, type FeatureRow, type FeatureSection, type SettingDescriptor, type SettingsDomain } from '@vault/settings-registry';
import { usePhone } from '../lib/phone.js';
import { href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import { openNote, useVault } from '../lib/vault.js';
import { Connection } from '../settings/connection.js';
import { Feature, SettingList } from '../settings/features.js';
import { Models, RefreshPrices } from '../settings/models.js';
import { Setting } from '../settings/setting.js';
import { keyLabel, plain, type Overview } from '../settings/settings.js';
import { Icon, type Glyph } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { Head } from '../ui/head.js';
import { Button, Loading, Quiet, Row, Trouble } from '../ui/parts.js';

const PAGES: ReadonlyArray<{ id: string; label: string; icon: Glyph; what: string; curator?: boolean }> = [
  { id: 'models', label: 'Models', icon: 'sparkles', what: 'The models you use, what they cost, and what each one does' },
  { id: 'curator', label: 'Automation', icon: 'moon', what: 'The nightly run, spending limits and wiki builds' },
  { id: 'memory', label: 'Memory', icon: 'layers', what: 'How facts are collected and kept up to date' },
  { id: 'engine', label: 'Files and backups', icon: 'archive', what: 'Attachments, links, backups, and how long records are kept' },
  { id: 'vault', label: 'Vault map', icon: 'schema', what: 'Your names for projects, tasks, dates and folders' },
  { id: 'chat', label: 'Chat', icon: 'chat', what: 'Models, limits and instructions for chat' },
  { id: 'wiki', label: 'Wiki pages', icon: 'book', what: 'Lists on wiki pages' },
  { id: 'connection', label: 'Connection', icon: 'link', what: 'Services, keys, and using Remembrancer on other devices' },
];
const MEMORY = ['memories-from-notes', 'memories-from-chats', 'settling-contradictions', 'merging-memories'];
const SECTIONS: ReadonlyArray<{ id: FeatureSection; title: string }> = [{ id: 'general', title: 'Limits and hours' }, { id: 'nightly', title: 'Overnight' }, { id: 'on-build', title: 'When a wiki is built' }, { id: 'defaults', title: 'Defaults and prompts' }];

const useDescriptors = (domain: SettingsDomain): SettingDescriptor[] => useMemo(() => descriptorsFor(domain), [domain]);

/** Whether a setting in the vault map names a type or a field, which are then chosen from the vault's own. */
const namesOf = ({ domain, key }: SettingDescriptor): 'type' | 'field' | null => (domain !== 'vault' ? null : (VAULT_KIND_KEYS as readonly string[]).includes(key) ? 'type' : (VAULT_FIELD_KEYS as readonly string[]).includes(key) ? 'field' : null);

function Group({ title, children }: { title: string; children: ReactNode }) { return <><h2 className="wa-group-title">{title}</h2>{children}</>; }

function Advanced({ domain }: { domain: 'curator' | 'engine' }) {
  const [open, setOpen] = useState(false);
  const settings = useDescriptors(domain).filter((descriptor) => ADVANCED_SETTING_KEYS[domain].includes(descriptor.key));
  return <section className="wa-card"><header className="wa-card-head"><h2>{domain === 'engine' ? 'How long records are kept, and size limits' : 'Size limits'}</h2><Button pressed={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Settings'}</Button></header>{open && <SettingList settings={settings} />}</section>;
}

/** The names the vault uses, by what they are for. */
function VaultMap() {
  const all = useDescriptors('vault');
  const pick = (test: (key: string) => boolean): SettingDescriptor[] => all.filter((descriptor) => test(descriptor.key));
  const kinds = (key: string): boolean => (VAULT_KIND_KEYS as readonly string[]).includes(key);
  const fields = (key: string): boolean => (VAULT_FIELD_KEYS as readonly string[]).includes(key);
  const statuses = (key: string): boolean => /Status(es)?$/.test(key);
  const folders = (key: string): boolean => key.endsWith('Dir');
  const card = (title: string, settings: SettingDescriptor[]) => <section className="wa-card"><header className="wa-card-head"><h2>{title}</h2></header><div className="wa-settings">{settings.map((descriptor) => <Setting key={descriptor.key} descriptor={descriptor} names={namesOf(descriptor)} />)}</div></section>;
  return <>{card('Node types', pick(kinds))}{card('Fields', pick(fields))}{card('Status meanings', pick(statuses))}{card('Memories', pick((key) => !kinds(key) && !fields(key) && !statuses(key) && !folders(key)))}{card('Folders', pick(folders))}</>;
}

/** The notes a page's settings are kept in, which can be edited just as well. */
function Notes({ settings }: { settings: SettingDescriptor[] }) {
  const { map } = useVault();
  const paths = [...new Set(settings.flatMap((descriptor) => { const note = settingsNoteOfKey(descriptor.domain, descriptor.key); return note ? [settingsNotePath(map.settingsDir, note)] : []; }))];
  const open = (path: string): void => { engine.run<{ id: string }>('get-node', { file_path: path }).then(({ data }) => openNote({ nodeId: data.id }), sayTrouble); };
  if (paths.length === 0) return null;
  return <p className="wa-dim">These settings are also in {paths.length === 1 ? 'a settings note' : 'settings notes'} you can edit: {paths.map((path, i) => <span key={path}>{i > 0 && ', '}<button type="button" className="wa-link" onClick={() => open(path)}>{path}</button></span>)}.</p>;
}

/** The sections of Settings as a list, each a screen of its own on a phone. */
function Sections({ entries, marked = [] }: { entries: typeof PAGES; /** Those with a problem. */ marked?: string[] }) {
  return <nav aria-label="Settings">{entries.map((entry) => <Row key={entry.id} icon={entry.icon} title={<>{entry.label}{marked.includes(entry.id) && <span className="wa-dot is-blocked" title="A setting here has a problem" />}</>} note={entry.what} to={href('settings', entry.id)} />)}</nav>;
}

/** The sections and settings that have every word typed: in the name, the description or the name of what a setting is for. */
function Found({ words }: { words: string[] }) {
  const { settings } = useVault();
  if (!settings.data) return settings.error ? <Trouble retry={settings.reload}>{settings.error}</Trouble> : <Loading />;
  const has = (...texts: string[]): boolean => words.every((word) => texts.join(' ').toLowerCase().includes(word));
  const nameOf = (page: string): string => PAGES.find((entry) => entry.id === page)!.label;
  const features = (settings.data as Overview).features ?? [];
  const placed = new Set(features.flatMap((feature) => feature.keys.map((key) => `${feature.domain}.${key}`)));
  const groups = [
    ...features.map((feature) => ({ title: `${nameOf(MEMORY.includes(feature.feature) ? 'memory' : feature.domain)}: ${feature.label}`, about: feature.label, settings: descriptorsFor(feature.domain).filter((descriptor) => feature.keys.includes(descriptor.key)) })),
    ...(['curator', 'engine', 'vault', 'chat', 'wiki'] as const).map((domain) => ({ title: nameOf(domain), about: '', settings: descriptorsFor(domain).filter((descriptor) => !placed.has(`${domain}.${descriptor.key}`)) })),
  ].map((group) => ({ ...group, settings: group.settings.filter((descriptor) => has(group.about, keyLabel(descriptor.key), plain(descriptor.description))) })).filter((group) => group.settings.length > 0);
  const sections = PAGES.filter((entry) => has(entry.label, entry.what));
  if (groups.length === 0 && sections.length === 0) return <Quiet>No setting has these words.</Quiet>;
  return <>{sections.length > 0 && <Sections entries={sections} />}{groups.map((group) => <section key={group.title} className="wa-card"><header className="wa-card-head"><h2>{group.title}</h2></header><div className="wa-settings">{group.settings.map((descriptor) => <Setting key={descriptor.key} descriptor={descriptor} names={namesOf(descriptor)} />)}</div></section>)}</>;
}

function Body({ page, onRefresh }: { page: string; onRefresh: () => void }) {
  const { settings, session } = useVault();
  const chat = useDescriptors('chat');
  const wiki = useDescriptors('wiki');
  const all = useDescriptors(page === 'engine' ? 'engine' : page === 'vault' ? 'vault' : 'curator');
  if (page === 'connection') return <Connection />;
  if (page === 'models') return <Models onRefresh={onRefresh} />;
  if (!settings.data) return settings.error ? <Trouble retry={settings.reload}>{settings.error}</Trouble> : <Loading />;
  const features = (settings.data as Overview).features ?? [];
  const cards = (rows: FeatureRow[]) => rows.map((feature) => <Feature key={feature.feature} feature={feature} />);
  switch (page) {
    case 'vault': return <><Notes settings={all} /><VaultMap /></>;
    case 'chat': return <><Notes settings={chat} /><section className="wa-card"><SettingList settings={chat} /></section></>;
    case 'wiki': return <><Notes settings={wiki} /><section className="wa-card"><SettingList settings={wiki} /></section></>;
    case 'engine': return <><Notes settings={all} />{cards(features.filter((feature) => feature.domain === 'engine' && !MEMORY.includes(feature.feature)))}<Advanced domain="engine" /></>;
    case 'memory': return <>{!session.curator && <Quiet>These settings are used by the Curator, which isn’t connected.</Quiet>}{cards(MEMORY.flatMap((id) => features.filter((feature) => feature.feature === id)))}</>;
    default: return <><Notes settings={all} />{SECTIONS.map((section) => <Group key={section.id} title={section.title}>{cards(features.filter((feature) => feature.domain === 'curator' && feature.section === section.id && !MEMORY.includes(feature.feature)))}</Group>)}<Advanced domain="curator" /></>;
  }
}

export default function SettingsPage() {
  const { parts } = usePlace();
  const { settings } = useVault();
  const phone = usePhone();
  const [refreshing, setRefreshing] = useState(false);
  const [sought, setSought] = useState<string | null>(null);
  const chosen = PAGES.find((entry) => entry.id === parts[1]);
  const page = chosen ?? PAGES[0]!;
  const issues = Object.entries(settings.data?.domains ?? {}).flatMap(([domain, about]) => (about?.issues ?? []).flatMap((issue) => (typeof issue === 'object' && issue.message ? [{ domain, message: issue.message }] : [])));
  const mine = issues.filter((issue) => issue.domain === (page.id === 'memory' ? 'curator' : page.id));
  const body = <div className="wa-stack">{mine.map((issue) => <Trouble key={issue.message}>{plain(issue.message)}</Trouble>)}<Body page={page.id} onRefresh={() => setRefreshing(true)} /></div>;
  const prices = refreshing && <RefreshPrices onClose={() => setRefreshing(false)} />;
  // A phone has room for the sections or for one of them, so each is a screen of its own.
  if (phone && !chosen) {
    const words = (sought ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    return (
      <div className="wa-page is-full">
        <Head title="Settings" actions={[{ label: sought === null ? 'Search settings' : 'Close search', icon: sought === null ? 'search' : 'close', keep: true, run: () => setSought(sought === null ? '' : null) }]}
          row={sought !== null && <input className="wa-input" type="search" autoFocus aria-label="Search settings" placeholder="Search settings" value={sought} onChange={(event) => setSought(event.target.value)} />} />
        {words.length > 0 ? <div className="wa-stack"><Found words={words} /></div>
          : <Sections entries={PAGES} marked={issues.map((issue) => issue.domain)} />}
      </div>
    );
  }
  if (phone) return <div className="wa-page is-full"><Head title={page.label} back={{ to: href('settings'), label: 'Settings' }} more={page.id === 'models' ? [{ label: 'Refresh prices…', icon: 'refresh', run: () => setRefreshing(true) }] : []} />{body}{prices}</div>;
  return (
    <div className="wa-page is-full">
      <Head title="Settings" note={page.what} />
      <div className="wa-split">
        <nav className="is-list wa-tree" aria-label="Settings">{PAGES.map((entry) => <Link key={entry.id} className={`wa-leaf${entry.id === page.id ? ' is-on' : ''}`} to={href('settings', entry.id)}><Icon name={entry.icon} size={15} />{entry.label}{issues.some((issue) => issue.domain === entry.id) && <span className="wa-dot is-blocked" title="A setting here has a problem" />}</Link>)}</nav>
        <div className="is-body">{body}</div>
      </div>
      {prices}
    </div>
  );
}
