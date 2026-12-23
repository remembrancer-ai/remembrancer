import { useState, type FormEvent } from 'react';
import { offersDossier } from '@vault/client-core/curator';
import { entityKinds } from '@vault/settings-registry';
import { DossierBuild, TopicWikiCreate, WikiCreate } from '@vault/viz-ui';
import { dataChanged, useAction } from '../lib/data.js';
import { curator } from '../lib/server.js';
import { say } from '../lib/toasts.js';
import type { NodeRow } from '../lib/types.js';
import { openNote, useVault } from '../lib/vault.js';
import { NotePicker } from '../ui/note-picker.js';
import { Button, Dialog, Trouble } from '../ui/parts.js';
import { wikiClient } from './curator.js';

export interface Subject { id: string; title: string }

/** Closing never stops a build: the page then shows it running. */
const closing = (onClose: () => void) => (): void => { onClose(); dataChanged(); };

export function CreateProjectWiki({ note, onClose }: { note: Subject; onClose: () => void }) {
  const close = closing(onClose);
  return <Dialog title="Create a project wiki" onClose={close}><div className="wa-form"><WikiCreate api={wikiClient.create} project={note.title} projectRef={note.id} onClose={close} onRegistered={dataChanged} onOpenWiki={() => { close(); openNote({ title: `${note.title} Wiki` }); }} /></div></Dialog>;
}

export function CreateTopicWikiFrom({ note, onClose }: { note: Subject; onClose: () => void }) {
  const close = closing(onClose);
  // One client for as long as the dialog is open: another would start it over, and drop a paid suggestion.
  const [api] = useState(() => ({ ...wikiClient.topic, note: async () => note }));
  return <Dialog title="Create a topic wiki from this note" onClose={close}><div className="wa-form"><TopicWikiCreate api={api} noteTitle={note.title} noteRef={note.id} onClose={close} onOpenWiki={(title) => { close(); openNote({ title: `${title} Wiki` }); }} /></div></Dialog>;
}

export function BuildDossier({ note, onClose }: { note: Subject; onClose: () => void }) {
  const close = closing(onClose);
  const [find] = useState(() => async () => note);
  return <Dialog title="Build a dossier" onClose={close}><div className="wa-form"><DossierBuild api={wikiClient.dossier} note={find} noteTitle={note.title} noteRef={note.id} onClose={close} onOpenPage={(title) => { close(); openNote({ title }); }} /></div></Dialog>;
}

/** Picks the project, person or company first. */
export function PickThen({ kind, having, onClose }: { kind: 'project-wiki' | 'dossier'; /** Notes that have one already. */ having: ReadonlySet<string>; onClose: () => void }) {
  const { map: { vault } } = useVault();
  const [note, setNote] = useState<Subject | null>(null);
  if (note) return kind === 'dossier' ? <BuildDossier note={note} onClose={onClose} /> : <CreateProjectWiki note={note} onClose={onClose} />;
  const kinds = kind === 'dossier' ? entityKinds(vault).filter((entity) => entity !== vault.projectType) : vault.projectType === null ? [] : [vault.projectType];
  const fits = (row: NodeRow): boolean => !having.has(row.id) && (kind !== 'dossier' || offersDossier(row.types, vault));
  if (kinds.length === 0) return <Dialog title="Nothing to pick from" onClose={onClose}><div className="wa-form"><p>Settings/Vault.md names no kind of note for this.</p></div></Dialog>;
  return <NotePicker title={kind === 'dossier' ? 'Whose dossier?' : 'Which project?'} placeholder={kind === 'dossier' ? 'A person or a company' : 'A project without a wiki'} kinds={kinds} only={fits} onPick={(row) => setNote({ id: row.id, title: row.title ?? row.file_path })} onClose={onClose} />;
}

/** A topic wiki on a subject the vault may know nothing about yet. */
export function NewTopicWiki({ onClose }: { onClose: () => void }) {
  const [topic, setTopic] = useState('');
  const [brief, setBrief] = useState('');
  const [source, setSource] = useState<'vault' | 'vault+web'>('vault');
  const [cadence, setCadence] = useState('7d');
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const { data } = await curator.run<{ created: boolean; outcome: string; detail?: string }>('create-or-update-wiki', { topic: topic.trim(), ...(brief.trim() ? { brief: brief.trim() } : {}), source, ...(source === 'vault+web' ? { cadence } : {}) });
      say(data.created ? `Started the wiki “${topic.trim()}”. Its first build is ${data.outcome.replaceAll('_', ' ')}.` : `There is a wiki by that name already. Its settings were changed.`);
      dataChanged();
      onClose();
    });
  };
  return (
    <Dialog title="Create a topic wiki" onClose={onClose}>
      <form className="wa-form" onSubmit={submit}>
        <label><span>Topic</span><input className="wa-input" required value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="Vector databases" /></label>
        <label><span>What it should cover</span><textarea className="wa-area" rows={2} value={brief} onChange={(event) => setBrief(event.target.value)} placeholder="A sentence or two" /></label>
        <label><span>Written from</span><select className="wa-select" value={source} onChange={(event) => setSource(event.target.value as typeof source)}><option value="vault">Your notes</option><option value="vault+web">Your notes and the web</option></select></label>
        {source === 'vault+web' && <label><span>Look at the web again every</span><select className="wa-select" value={cadence} onChange={(event) => setCadence(event.target.value)}><option value="24h">Day</option><option value="7d">Week</option><option value="2w">Two weeks</option></select></label>}
        <p className="wa-dim">The first build starts at once and costs money, within the Curator’s daily cap.{source === 'vault+web' ? ' Words from the topic go to the search service.' : ''}</p>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !topic.trim()}>{busy ? 'Creating…' : 'Create and build'}</Button></div>
      </form>
    </Dialog>
  );
}

export function RequestPage({ wiki, onClose }: { wiki: string; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const { busy, error, run } = useAction();
  const send = (mode: 'immediate' | 'next-run') => void run(async () => {
    await curator.run('request-wiki-page', { project: wiki, title: title.trim(), ...(brief.trim() ? { brief: brief.trim() } : {}), mode });
    say(mode === 'immediate' ? `Building “${title.trim()}”. It shows here when it is done.` : `“${title.trim()}” is written at the next build.`);
    dataChanged();
    onClose();
  });
  return (
    <Dialog title={`Request a page in ${wiki}`} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); send('next-run'); }}>
        <label><span>Page</span><input className="wa-input" required value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Vendor options" /></label>
        <label><span>What it is for</span><textarea className="wa-area" rows={2} value={brief} onChange={(event) => setBrief(event.target.value)} /></label>
        <p className="wa-dim">A requested page is kept: a build never retires it by itself.</p>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="outline" disabled={busy || !title.trim()} onClick={() => send('immediate')}>Build now</Button><Button submit look="primary" disabled={busy || !title.trim()}>At the next build</Button></div>
      </form>
    </Dialog>
  );
}

export function AddCorrection({ wiki, onClose }: { wiki: string; onClose: () => void }) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();
  return (
    <Dialog title={`Correct ${wiki}`} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); void run(async () => { await curator.run('add-wiki-correction', { project: wiki, note: note.trim() }); say('Correction added. Every build follows it until you resolve it.'); dataChanged(); onClose(); }); }}>
        <label><span>What every build should know</span><textarea className="wa-area" rows={3} required value={note} onChange={(event) => setNote(event.target.value)} placeholder="Call it the cutover, not the migration day." /></label>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !note.trim()}>{busy ? 'Adding…' : 'Add correction'}</Button></div>
      </form>
    </Dialog>
  );
}

/** Stops keeping a wiki. Its pages stay notes; a dossier's page goes, with an undo. */
export function StopKeeping({ wiki, dossierOf, onClose, onDone }: { wiki: string; /** For a dossier: the person's or company's note, which the Curator always knows it by. */ dossierOf?: string; onClose: () => void; onDone: () => void }) {
  const { busy, error, run } = useAction();
  const stop = (): void => void run(async () => {
    if (dossierOf) {
      const { data } = await curator.run<{ ok?: boolean; error?: { message?: string } }>('remove-dossier', { node_id: dossierOf, dry_run: false });
      if (data.ok === false) throw new Error(data.error?.message ?? 'The Curator did not remove it.');
      say('Dossier removed. Undo it from What changed on Home.');
    } else {
      const { data } = await curator.run<{ ok?: boolean; error?: { message?: string } }>('remove-wiki', { topic: wiki });
      if (data.ok === false) throw new Error(data.error?.message ?? 'The Curator did not remove it.');
      say(`“${wiki}” is no longer kept. Its pages are still in the vault.`);
    }
    dataChanged();
    onDone();
  });
  return (
    <Dialog title={dossierOf ? 'Remove this dossier?' : `Stop keeping “${wiki}”?`} onClose={onClose}>
      <div className="wa-form">
        <p>{dossierOf ? 'Its page is deleted. The person’s or company’s own note and the memories stay.' : 'The Curator no longer builds it, and forgets its corrections, page requests and pause. The pages it wrote stay in the vault as notes.'}</p>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="danger" disabled={busy} onClick={stop}>{busy ? 'Removing…' : dossierOf ? 'Remove dossier' : 'Stop keeping it'}</Button></div>
      </div>
    </Dialog>
  );
}

