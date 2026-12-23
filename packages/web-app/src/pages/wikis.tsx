import { useMemo, useState, type ReactNode } from 'react';
import { allNodes, dataChanged, useRead, useTool } from '../lib/data.js';
import { ago, dayText, money, timeText } from '../lib/format.js';
import { go, href, usePlace } from '../lib/router.js';
import { curator } from '../lib/server.js';
import { say, sayTrouble } from '../lib/toasts.js';
import type { CuratorStatus, NodeRow } from '../lib/types.js';
import { noteHref, openNote, useVault } from '../lib/vault.js';
import { useNote, type FullNote } from '../note/note.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Loading, Menu, Pill, Quiet, Row, Section, Shown, Trouble, type Tone } from '../ui/parts.js';
import { AddCorrection, NewTopicWiki, PickThen, RequestPage, StopKeeping } from '../wiki/dialogs.js';
import { WikiPanel } from '../wiki/panel.js';
import { built, runsOf, runText, shownStatus } from '../wiki/runs.js';

/** What a home's `wiki_status` says, in words. */
export function stateOf(status: string | null | undefined, building: boolean): { text: string; tone: Tone } {
  if (building || status === 'building') return { text: 'Building now', tone: 'progress' };
  switch (status) {
    case 'current': return { text: 'Up to date', tone: 'done' };
    case 'behind': return { text: 'Behind', tone: 'progress' };
    case 'paused': return { text: 'Paused', tone: 'todo' };
    case 'paused-behind': return { text: 'Paused, and behind', tone: 'todo' };
    case 'failed': return { text: 'Last build failed', tone: 'blocked' };
    default: return { text: 'Not built yet', tone: 'todo' };
  }
}

export interface WikiRow {
  /** The project, topic, person or company note. */
  rootId: string | null;
  name: string;
  kind: 'Project' | 'Topic' | 'Dossier' | 'No longer kept';
  detail: string;
  homeId: string | null;
  status: string | null;
  paused: boolean;
}

const one = (value: unknown): string => String(Array.isArray(value) ? value[0] ?? '' : value ?? '');
/** A `wiki_for` value as the name of the note it points to: a path or a [[link]]. */
export const rootName = (value: unknown): string => one(value).replace(/^\[\[|\]\]$/g, '').split('|')[0]!.split('/').pop()!.replace(/\.md$/, '');

/** What the Curator calls the page of a dossier, and by which it knows one it has no record of. */
const DOSSIER = / Dossier$/;

/** Registered wikis with their home pages, then the homes no wiki is registered for: dossiers, and what is left of wikis no longer kept. */
export function wikiRows(status: Pick<CuratorStatus, 'project_wikis' | 'topics' | 'control'>, pages: ReadonlyArray<Pick<NodeRow, 'id' | 'title' | 'fields'>>): WikiRow[] {
  const homes = pages.filter((page) => one(page.fields?.['wiki_parent']) === '' && one(page.fields?.['wiki_for']) !== '');
  const left = new Set(homes);
  const homeOf = (name: string) => { const home = homes.find((page) => left.has(page) && rootName(page.fields?.['wiki_for']) === name); if (home) left.delete(home); return home; };
  const paused = new Set(status.control.paused.map((entry) => entry.project));
  const row = (name: string, rootId: string | null, kind: WikiRow['kind'], detail: string): WikiRow => {
    const home = homeOf(name);
    return { rootId, name, kind, detail, homeId: home?.id ?? null, status: home ? one(home.fields?.['wiki_status']) || null : null, paused: paused.has(name) };
  };
  const registered = [
    ...status.project_wikis.map((wiki) => row(wiki.project, wiki.root_node_id, 'Project', '')),
    ...status.topics.map((wiki) => row(wiki.topic, wiki.root_node_id, 'Topic', wiki.source === 'vault+web' ? `from your notes and the web${wiki.cadence ? `, every ${wiki.cadence}` : ''}` : 'from your notes')),
  ];
  return [...registered, ...[...left].map((page): WikiRow => ({ rootId: null, name: rootName(page.fields?.['wiki_for']), kind: DOSSIER.test(page.title ?? '') ? 'Dossier' : 'No longer kept', detail: '', homeId: page.id, status: one(page.fields?.['wiki_status']) || null, paused: false }))];
}

function useWikis() {
  const { map: { vault } } = useVault();
  const status = useTool<CuratorStatus>(curator, 'curator-status', { limit: 200 }, { pollMs: 15_000 });
  const homes = { types: [vault.wikiType], fields: { wiki_for: { exists: true }, wiki_parent: { exists: false } }, include_fields: ['wiki_for', 'wiki_parent', 'wiki_status'] };
  const pages = useRead(vault.wikiType ? `wiki-homes:${vault.wikiType}` : null, () => allNodes(homes), { pollMs: 15_000 });
  const rows = useMemo(() => (status.data && pages.data ? wikiRows(status.data, pages.data.nodes) : undefined), [status.data, pages.data]);
  return { status, pages, rows };
}

function List() {
  const { status, pages, rows } = useWikis();
  const [dialog, setDialog] = useState<'project-wiki' | 'topic' | 'dossier' | null>(null);
  const having = useMemo(() => new Set((status.data?.project_wikis ?? []).flatMap((wiki) => (wiki.root_node_id ? [wiki.root_node_id] : []))), [status.data]);
  const mode = status.data?.server.wiki_reconciliation_mode;
  return (
    <div className="wa-page">
      <header className="wa-head"><h1>Wikis</h1><span className="wa-dim">Pages the Curator writes from your notes, and keeps up</span><span className="wa-spring" />
        <Button icon="plus" look="outline" onClick={() => setDialog('project-wiki')}>Project wiki…</Button><Button icon="plus" look="outline" onClick={() => setDialog('topic')}>Topic wiki…</Button><Button icon="user" look="outline" onClick={() => setDialog('dossier')}>Dossier…</Button></header>
      {mode !== undefined && <div className="wa-strip"><span className={`wa-dot is-${mode === 'live' ? 'done' : 'todo'}`} /><span>{mode === 'live' ? `Wikis are checked every night${status.data?.server.next_sweep_at ? `, next ${timeText(status.data.server.next_sweep_at)}` : ''}.` : 'Nightly wiki builds are off. A wiki is built only when you ask.'}</span><ButtonLink to={href('settings', 'curator')}>Wiki settings</ButtonLink></div>}
      {status.error && <Trouble retry={status.reload}>{status.error}</Trouble>}{pages.error && <Trouble retry={pages.reload}>{pages.error}</Trouble>}
      {!rows ? (status.error || pages.error ? null : <Loading />) : rows.length === 0 ? <Quiet>No wikis yet. A project wiki gathers what your meetings, tasks and notes say about a project; a topic wiki covers any subject; a dossier is one page about a person or a company.</Quiet> : (
        <div className="wa-scroll-x"><table className="wa-table is-rows"><thead><tr><th>Wiki</th><th>Kind</th><th>State</th><th>Last build</th><th className="is-num">Cost</th></tr></thead><tbody>
          {rows.map((row) => {
            const runs = runsOf(status.data, row.kind === 'Dossier' ? `${row.name} Dossier` : row.name);
            const last = runs.find(built);
            const left = row.kind === 'No longer kept';
            const state = left ? { text: 'Its pages are still notes', tone: 'todo' as const } : stateOf(shownStatus(row.status, runs[0]) ?? (row.paused ? 'paused' : null), false);
            const address = left ? noteHref({ nodeId: row.homeId! }) : href('wikis', row.rootId ?? row.homeId ?? '');
            return (
              <tr key={`${row.kind}:${row.name}`} onClick={() => go(address)}>
                <td><Link className="wa-link" to={address}>{row.kind === 'Dossier' ? `${row.name} Dossier` : row.name}</Link></td><td className="wa-dim">{row.kind}{row.detail && ` · ${row.detail}`}</td>
                <td><Pill tone={state.tone}>{state.text}</Pill></td><td className="wa-dim is-short">{last ? <span title={timeText(last.ts)}>{ago(last.ts)}</span> : runs[0] ? `tried ${ago(runs[0].ts)}` : '—'}</td><td className="is-num">{last ? money(last.cost_usd) : ''}</td>
              </tr>
            );
          })}
        </tbody></table></div>
      )}
      {(dialog === 'project-wiki' || dialog === 'dossier') && <PickThen kind={dialog} having={dialog === 'dossier' ? new Set() : having} onClose={() => setDialog(null)} />}
      {dialog === 'topic' && <NewTopicWiki onClose={() => setDialog(null)} />}
    </div>
  );
}

const KINDS: Record<string, string> = { workstream: 'Workstream', 'decision-log': 'Decision log', 'risk-register': 'Risk register', timeline: 'Timeline', 'stakeholder-map': 'Stakeholder map', freeform: 'Page' };

/** Every page of a wiki: those that name its root, the home first. */
function Pages({ root, homeId, current, onShow, actions }: { root: FullNote; homeId: string | null; current: string | null; onShow: (id: string) => void; actions: ReactNode }) {
  const ids = [...new Set((root.relationships.incoming['wiki_for'] ?? []).flatMap((link) => (link.source_id ? [link.source_id] : [])))];
  const read = useRead(ids.length > 0 ? `wiki-pages:${ids.join()}` : null, () => allNodes({ node_ids: ids, include_fields: ['wiki_kind', 'wiki_pinned', 'wiki_origin', 'wiki_state', 'wiki_curated_at', 'wiki_status'] }));
  return (
    <Section title="Pages" actions={actions}>
      {ids.length === 0 ? <Quiet>No pages yet.</Quiet> : (
        <Shown read={read}>{(data) => (
          <div className="wa-scroll-x"><table className="wa-table is-rows"><thead><tr><th>Page</th><th>Kind</th><th>Written</th></tr></thead><tbody>
            {[...data.nodes].sort((a, b) => Number(b.id === homeId) - Number(a.id === homeId) || (a.title ?? '').localeCompare(b.title ?? '')).map((page) => {
              const kind = one(page.fields?.['wiki_kind']);
              return (
                <tr key={page.id} className={page.id === current ? 'is-on' : ''} onClick={() => onShow(page.id)}>
                  <td><button type="button" className="wa-link" onClick={() => onShow(page.id)}>{page.title}</button></td>
                  <td className="wa-dim">{page.id === homeId ? 'Home' : KINDS[kind] ?? (kind || 'Page')}{page.fields?.['wiki_pinned'] === true && ' · kept'}{one(page.fields?.['wiki_origin']) === 'requested' && ' · requested'}{one(page.fields?.['wiki_state']) === 'retired' && ' · retired'}</td>
                  <td className="wa-dim is-short">{page.fields?.['wiki_curated_at'] ? dayText(one(page.fields['wiki_curated_at'])) : '—'}</td>
                </tr>
              );
            })}
          </tbody></table></div>
        )}</Shown>
      )}
    </Section>
  );
}

function Detail({ id }: { id: string }) {
  const { status, rows } = useWikis();
  const row = rows?.find((candidate) => (candidate.rootId ?? candidate.homeId) === id || candidate.homeId === id);
  // A dossier has no registration, so its page leads to its person or company.
  const opened = useNote({ node_id: id });
  const subject = opened.data?.relationships.outgoing['wiki_for']?.[0]?.target_id ?? null;
  const above = useNote(row?.rootId ? { node_id: row.rootId } : subject ? { node_id: subject } : null);
  const root = above.data ?? opened.data;
  const [page, setPage] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'correct' | 'request' | 'stop' | null>(null);
  const shownId = page ?? row?.homeId ?? root?.id ?? null;
  const shown = useNote(shownId ? { node_id: shownId } : null);
  if (!rows || !root) return <div className="wa-page">{status.error ? <Trouble retry={status.reload}>{status.error}</Trouble> : opened.error ? <Trouble retry={opened.reload}>{opened.error}</Trouble> : <Loading />}</div>;
  if (!row || row.kind === 'No longer kept') return <div className="wa-page"><Quiet>The Curator keeps no wiki for “{root.title}”.</Quiet><div className="wa-actions is-start"><ButtonLink look="outline" to={href('wikis')}>All wikis</ButtonLink></div></div>;
  const isDossier = row.kind === 'Dossier';
  const name = isDossier ? `${row.name} Dossier` : row.name;
  const corrections = (status.data?.control.corrections ?? []).filter((entry) => entry.project === row.name);
  const runs = runsOf(status.data, name).slice(0, 12);
  const state = stateOf(shownStatus(row.status, runs[0]) ?? (row.paused ? 'paused' : null), false);
  const resolve = (correction: number): void => {
    curator.run('resolve-wiki-correction', { project: row.name, correction_id: correction }).then(() => { say('Resolved. Builds no longer follow it.'); dataChanged(); }, sayTrouble);
  };
  return (
    <div className="wa-page is-full">
      <header className="wa-head"><ButtonLink to={href('wikis')} icon="book">Wikis</ButtonLink><h1>{name}</h1><Pill tone={state.tone}>{state.text}</Pill><span className="wa-dim">{row.kind}{row.detail && ` · ${row.detail}`}</span><span className="wa-spring" />
        {row.homeId && <ButtonLink look="outline" icon="file" to={noteHref({ nodeId: row.homeId })}>Read</ButtonLink>}
        <Menu label="More" icon="more" align="right" items={[
          { label: `Open “${root.title}”`, icon: 'file', run: () => openNote({ nodeId: root.id }) },
          ...(!isDossier ? [{ label: 'Request a page…', icon: 'plus' as const, run: () => setDialog('request') }, { label: 'Add a correction…', icon: 'pencil' as const, run: () => setDialog('correct') }] : []),
          { label: isDossier ? 'Remove dossier…' : 'Stop keeping this wiki…', icon: 'trash', danger: true, run: () => setDialog('stop') },
        ]} /></header>
      <div className="wa-split">
        <div className="is-body">
          <Pages root={root} homeId={row.homeId} current={shownId} onShow={setPage} actions={!isDossier && <Button icon="plus" onClick={() => setDialog('request')}>Request a page…</Button>} />
          {!isDossier && (
            <Section title="Corrections" actions={<Button icon="plus" onClick={() => setDialog('correct')}>Add…</Button>}>
              {corrections.length === 0 ? <Quiet>None. A correction is a sentence every build follows until you resolve it.</Quiet> : corrections.map((entry) => <Row key={entry.id} title={entry.note} note={`Standing since ${dayText(entry.created_at)}`}><Button onClick={() => resolve(entry.id)}>Resolve</Button></Row>)}
            </Section>
          )}
          <Section title="Builds">
            {runs.length === 0 ? <Quiet>None in the last runs.</Quiet> : runs.map((run) => {
              return <Row key={run.id} title={runText(run)} note={<>{timeText(run.ts)} · {run.trigger === 'scheduled' ? 'nightly' : 'asked for'}{run.error && <> · {run.error}</>}</>}><span className="wa-dim">{run.cost_usd ? money(run.cost_usd) : ''}</span></Row>;
            })}
          </Section>
        </div>
        <aside className="is-side wa-rail" aria-label="How this page stands">{shown.data ? <WikiPanel note={shown.data} onOpen={(ref) => openNote(ref)} /> : shown.error ? <Trouble retry={shown.reload}>{shown.error}</Trouble> : <Loading />}</aside>
      </div>
      {dialog === 'request' && <RequestPage wiki={row.name} onClose={() => setDialog(null)} />}
      {dialog === 'correct' && <AddCorrection wiki={row.name} onClose={() => setDialog(null)} />}
      {dialog === 'stop' && <StopKeeping wiki={row.name} {...(isDossier && row.homeId ? { dossierOf: subject ?? row.homeId } : {})} onClose={() => setDialog(null)} onDone={() => { setDialog(null); go(href('wikis'), { replace: true }); }} />}
    </div>
  );
}

export default function WikisPage() {
  const id = usePlace().parts[1];
  return id ? <Detail key={id} id={id} /> : <List />;
}
