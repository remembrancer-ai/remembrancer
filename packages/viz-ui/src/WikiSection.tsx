import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { WikiBuildChanges, WikiChangeKind, WikiChangeWhat, WikiControlApi, WikiEvidenceChange, WikiRebuildStatus } from '@vault/query-core';
import type { PageWiki } from './use-provenance-inspector.js';
import { friendlyTime, plural } from './provenance-sources.js';
import { BUILD_TIME, failedBuild, notApplied, shortDay, startsAfter, usd, waitingInLane } from './wiki-build-text.js';
import { useVizClient } from './viz-client-context.js';

/** The wiki's live status from Curator, and pausing or resuming its scheduled builds (#545). Everything
 *  comes from tools an AI caller has: curator-status and set-wiki-paused on Curator. */
export type WikiLive = {
  status: WikiRebuildStatus | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  notice: string | null;
  setPaused: (paused: boolean) => Promise<void>;
};

/** How often the panel reads a wiki's build in flight again, until it ends. */
export const WIKI_POLL_MS = 5000;

/**
 * The wiki's status from Curator, read again every few seconds while a build is in flight (#85). When one
 * the panel saw running ends, `onFinished` is called, so the panel can read the pages it wrote. A scheduled
 * sweep's build shows only on the home (`wiki_status: building`): then `onChanged` is called at each turn
 * too, so the home is read again until its status moves on.
 */
export function useWikiStatus(
  api: WikiControlApi | undefined,
  wiki: PageWiki | null,
  refreshKey = 0,
  onChanged?: () => void,
  onFinished?: () => void,
): WikiLive {
  const [status, setStatus] = useState<WikiRebuildStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const epoch = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** A build was seen running, and its end not yet. */
  const running = useRef(false);
  /** The Curator has answered for this read. */
  const answered = useRef(false);
  const homeBuilding = wiki?.homeStatus === 'building';
  const name = wiki?.name ?? null;
  const host = useRef({ onChanged, onFinished, homeBuilding: false });
  host.current = { onChanged, onFinished, homeBuilding };

  /** Read again later, for as long as this read isn't replaced. */
  const later = (turn: number, ms: number): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (turn !== epoch.current) return;
      if (host.current.homeBuilding) host.current.onChanged?.();
      read(turn);
    }, ms);
  };
  const show = (turn: number, next: WikiRebuildStatus): void => {
    setStatus(next); setLoading(false); setError(null); answered.current = true;
    if (next.in_progress || host.current.homeBuilding) { running.current = true; later(turn, WIKI_POLL_MS); return; }
    if (running.current) { running.current = false; host.current.onFinished?.(); }
  };
  const read = (turn: number): void => {
    void api!.status(name!).then(next => { if (turn === epoch.current) show(turn, next); }, () => {
      if (turn !== epoch.current) return;
      setLoading(false);
      // A build in flight keeps its last status and is read again later; a first read that fails says so.
      if (running.current) { later(turn, WIKI_POLL_MS * 3); return; }
      setStatus(null);
      setError('Couldn\'t read this wiki\'s status from Curator. Check the Curator connection, token scopes and version.');
    });
  };

  useEffect(() => {
    const turn = ++epoch.current;
    running.current = false; answered.current = false;
    // A pause or resume still in flight belongs to the read this replaces: its finally won't clear busy.
    setStatus(null); setNotice(null); setError(null); setBusy(false);
    if (!api || !name) { setLoading(false); return; }
    setLoading(true);
    read(turn);
    return () => { epoch.current++; clearTimeout(timer.current); };
  }, [api, name, refreshKey]);

  // The home can say a build runs only after the Curator, asked at the same time, said that none does.
  useEffect(() => {
    if (!homeBuilding || !answered.current || running.current) return;
    running.current = true;
    later(epoch.current, WIKI_POLL_MS);
  }, [homeBuilding]);

  const setPaused = async (pause: boolean): Promise<void> => {
    if (!api || !name || !status || busy) return;
    const turn = ++epoch.current;
    clearTimeout(timer.current);
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await api.setPaused(name, pause);
      if (turn !== epoch.current) return;
      setStatus({ ...status, paused: result.paused });
      setNotice(result.paused ? 'Scheduled builds are off.' : 'Scheduled builds are on.');
      onChanged?.();
      // The rest of the status may have moved too; a failed re-read keeps the answer above.
      const next = await api.status(name).catch(() => null);
      if (turn !== epoch.current) return;
      if (next) show(turn, next);
      else if (running.current) later(turn, WIKI_POLL_MS * 3);
    } catch {
      if (turn !== epoch.current) return;
      setError(pause
        ? 'Scheduled builds couldn\'t be turned off. Check the Curator connection, and that its token has the curate:trigger scope.'
        : 'Scheduled builds couldn\'t be turned on. Check the Curator connection, and that its token has the curate:trigger scope.');
      if (running.current) later(turn, WIKI_POLL_MS);
    } finally {
      if (turn === epoch.current) setBusy(false);
    }
  };

  return { status, loading, error, busy, notice, setPaused };
}

/** What changed in a behind project wiki since its last build (#781), from get-node `include_wiki_changes`
 *  on its home: the Engine compares the evidence the build read with the project's evidence now. */
export type WikiChanges = {
  changes: WikiBuildChanges | null;
  loading: boolean;
  error: string | null;
};

/** Reads what changed when the home says the wiki is behind (or paused and behind); nothing otherwise. */
export function useWikiChanges(wiki: PageWiki | null, refreshKey = 0): WikiChanges {
  const client = useVizClient();
  const [changes, setChanges] = useState<WikiBuildChanges | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const epoch = useRef(0);
  const behind = wiki?.homeStatus === 'behind' || wiki?.homeStatus === 'paused-behind';
  const homeId = wiki?.kind === 'project' && behind ? wiki.homeId : null;

  useEffect(() => {
    const turn = ++epoch.current;
    setChanges(null); setError(null);
    if (!homeId) { setLoading(false); return; }
    setLoading(true);
    void client.getNode({ node_id: homeId, include_embeds: false, include_wiki_changes: true }).then(env => {
      if (turn !== epoch.current) return;
      if (!env.ok) throw Error(env.error.message);
      // An Engine from before #781 leaves the field out: no comparison, as for a build it didn't keep.
      setChanges(env.data.wiki_changes ?? null); setLoading(false);
    }).catch(() => {
      if (turn !== epoch.current) return;
      setLoading(false);
      setError('The changes since the last build couldn\'t be read.');
    });
    return () => { epoch.current++; };
  }, [client, homeId, refreshKey]);

  return { changes, loading, error };
}

/** How each kind of change is counted in the wiki's row: one, and more than one. */
const CHANGE_PHRASES: Record<WikiChangeKind, Partial<Record<WikiChangeWhat, [string, string]>>> = {
  status: {},
  meeting: {
    new: ['new meeting', 'new meetings'],
    added: ['meeting added to the project', 'meetings added to the project'],
    edited: ['meeting edited', 'meetings edited'],
    removed: ['meeting removed from the project', 'meetings removed from the project'],
    deleted: ['meeting deleted', 'meetings deleted'],
  },
  note: {
    new: ['new node', 'new nodes'],
    added: ['node added to the project', 'nodes added to the project'],
    edited: ['node edited', 'nodes edited'],
    removed: ['node removed from the project', 'nodes removed from the project'],
    deleted: ['node deleted', 'nodes deleted'],
  },
  task: {
    new: ['new task', 'new tasks'],
    added: ['task reopened or added', 'tasks reopened or added'],
    done: ['task done', 'tasks done'],
    status: ['task with a new status', 'tasks with a new status'],
    due: ['due date changed', 'due dates changed'],
    removed: ['task the wiki no longer covers', 'tasks the wiki no longer covers'],
    deleted: ['task deleted', 'tasks deleted'],
  },
  contact: {
    new: ['new contact', 'new contacts'],
    added: ['contact added', 'contacts added'],
    edited: ['contact in more or fewer meetings', 'contacts in more or fewer meetings'],
    removed: ['contact removed', 'contacts removed'],
    deleted: ['contact deleted', 'contacts deleted'],
  },
  company: {
    new: ['new company', 'new companies'],
    added: ['company added', 'companies added'],
    removed: ['company removed', 'companies removed'],
    deleted: ['company deleted', 'companies deleted'],
  },
};

/** At most this many kinds of change are named in the row; the rest are counted together. */
const NAMED_PHRASES = 3;
/** One kind of change with at most this many items names them in the row. */
const NAMED_TITLES = 3;

function quoted(value: string | null | undefined): string {
  return value ? `“${value}”` : 'none';
}

/** The project's status change, in words. */
function statusPhrase(change: WikiEvidenceChange | undefined): string {
  if (!change) return 'the project\'s status changed';
  if (!change.from) return `the project's status was set to ${quoted(change.to)}`;
  if (!change.to) return `the project's status ${quoted(change.from)} was cleared`;
  return `the project's status changed from ${quoted(change.from)} to ${quoted(change.to)}`;
}

/**
 * What changed since the wiki's build, as the start of a sentence (#781): for example "1 new meeting"
 * or "2 notes edited and 1 task done", with the titles when one kind of change names three or fewer.
 * Null when there is nothing to name. Contacts whose meeting count moved are left out when anything
 * else changed, since a meeting change explains them.
 */
export function wikiChangesText(changes: WikiBuildChanges): { what: string; titles: string[] } | null {
  if (!changes.kept) return null;
  const others = changes.counts.filter(c => !(c.kind === 'contact' && c.change === 'edited'));
  const counts = others.length > 0 ? others : changes.counts;
  if (counts.length === 0) return null;
  const phrases = counts.map(c => {
    if (c.kind === 'status') return statusPhrase(changes.changes.find(x => x.kind === 'status'));
    const words = CHANGE_PHRASES[c.kind][c.change];
    return words ? plural(c.count, words[0], words[1]) : plural(c.count, `${c.kind} changed`, `${c.kind}s changed`);
  });
  const shown = phrases.length > NAMED_PHRASES ? phrases.slice(0, NAMED_PHRASES - 1) : phrases;
  const rest = counts.slice(shown.length).reduce((sum, c) => sum + c.count, 0);
  const parts = rest > 0 ? [...shown, plural(rest, 'other change')] : shown;
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!;
  const only = counts.length === 1 && counts[0]!.kind !== 'status' && counts[0]!.count <= NAMED_TITLES ? counts[0]! : null;
  const titles = only
    ? changes.changes.filter(c => c.kind === only.kind && c.change === only.change && c.title).map(c => c.title!)
    : [];
  return { what: `${what.charAt(0).toUpperCase()}${what.slice(1)}`, titles: titles.length === only?.count ? titles : [] };
}

/** The behind row's sentence: what changed when the Engine can say, else that notes have changed. */
function behindDetail(changes: WikiChanges | null | undefined, since: string): string {
  const compared = changes?.changes;
  if (compared?.kept) {
    const text = wikiChangesText(compared);
    if (text) return `${text.what}${since}${text.titles.length > 0 ? `: ${text.titles.join(', ')}` : ''}.`;
    if (compared.matches_build) return `Its sources changed${since}, then changed back.`;
  }
  return `Its sources have changed${since}.`;
}

export type Dot = 'ok' | 'warn' | 'error' | 'busy' | 'paused' | 'muted';
export type RowState = { dot: Dot; label: string; detail: string | null; /** The Curator's own message, for a "Details" fold. */ raw?: string | null };

/** The wiki's state in a word and a sentence, from Curator's live status and the home's `wiki_status`
 *  (#547): Curator knows about a pause, a running build and a failed run; only the home says whether a
 *  project wiki's notes have moved on since its last build. */
export function wikiState(wiki: PageWiki, live: WikiLive, changes?: WikiChanges | null): RowState {
  const home = wiki.homeStatus;
  const status = live.status;
  if (status?.in_progress)
    return waitingInLane(status, wiki.name)
      ? { dot: 'busy', label: 'Queued', detail: startsAfter(status, wiki.name) }
      : { dot: 'busy', label: 'Building now', detail: `Started ${friendlyTime(status.in_progress.since)}. ${BUILD_TIME.wiki}` };
  // A scheduled sweep's build stamps the home but isn't one the Curator reports as in progress.
  if (home === 'building') return { dot: 'busy', label: 'Building now', detail: 'This is a scheduled build.' };
  const paused = status ? status.paused : home === 'paused' || home === 'paused-behind';
  const behind = home === 'behind' || home === 'paused-behind';
  const latest = status?.latest_run ?? null;
  const written = status?.last_written ?? null;
  // A request the Curator turned down on its turn (#874) says nothing about this wiki's last build.
  const failedRun = latest?.outcome === 'error' && !notApplied(latest.error) && (!written || latest.id > written.id) ? latest : null;
  const since = written ? ` since its ${shortDay(written.ts)} build` : ' since its last build';
  const off = 'Scheduled builds are off.';
  if (failedRun || (home === 'failed' && !paused)) {
    const failed = failedRun ? failedBuild(failedRun) : null;
    const why = failed && `${shortDay(failedRun!.ts)}: ${failed.text}`;
    return { dot: 'error', label: 'Last build failed', detail: [why, paused ? off : null].filter(Boolean).join(' ') || null, ...(failed?.raw ? { raw: failed.raw } : {}) };
  }
  if (status && !written && !home)
    return { dot: 'muted', label: 'Not built yet', detail: paused ? off : null };
  if (paused && behind) return { dot: 'paused', label: 'Paused, out of date', detail: `${behindDetail(changes, since)} ${off}` };
  if (paused) return { dot: 'paused', label: 'Paused', detail: 'It changes only when you rebuild it.' };
  if (behind) return { dot: 'warn', label: 'Out of date', detail: behindDetail(changes, since) };
  if (home === 'current')
    return { dot: 'ok', label: 'Up to date', detail: wiki.kind === 'project' ? `Nothing it is built from has changed${since}.` : written ? `Built ${shortDay(written.ts)}.` : null };
  if (live.loading) return { dot: 'muted', label: 'Checking…', detail: null };
  if (live.error) return { dot: 'muted', label: 'Status unavailable', detail: live.error };
  return { dot: 'muted', label: written ? `Built ${shortDay(written.ts)}` : 'No status yet', detail: null };
}

export function Setting({ name, desc, children }: { name: string; desc?: ReactNode; children?: ReactNode }) {
  return <div className="vp-setting">
    <div className="vp-setting-info">
      <div>{name}</div>
      {desc && <div className="vp-setting-desc">{desc}</div>}
    </div>
    {children}
  </div>;
}

/** Each change as the list in the Wiki section labels it. */
const CHANGE_LABELS: Record<WikiChangeWhat, string> = {
  new: 'New',
  added: 'Added',
  edited: 'Edited',
  done: 'Done',
  status: 'New status',
  due: 'New due date',
  removed: 'Removed',
  deleted: 'Deleted',
};
const KIND_LABELS: Record<WikiChangeKind, string> = {
  status: 'project', meeting: 'meeting', note: 'node', task: 'task', contact: 'contact', company: 'company',
};

function changeLabel(change: WikiEvidenceChange): string {
  const label = `${CHANGE_LABELS[change.change]} ${KIND_LABELS[change.kind]}`;
  if (change.change === 'status' || change.change === 'due') return `${label}: ${quoted(change.from)} → ${quoted(change.to)}`;
  if (change.kind === 'contact' && change.change === 'edited') return `Contact in ${change.from ?? '?'} → ${change.to ?? '?'} meetings`;
  return label;
}

/** The changes since the last build, each with its note, under a fold (#781). */
function WikiChangeList({ changes, onOpenNode }: { changes: WikiChanges; onOpenNode?: (nodeId: string) => void }) {
  const compared = changes.changes;
  if (changes.error) return <p className="vp-hint">{changes.error}</p>;
  if (!compared?.kept || compared.changes.length === 0) return null;
  const total = compared.changes.length + compared.omitted;
  return <details className="vp-group">
    <summary><span>Changes since the last build</span><span className="vp-count">{total}</span></summary>
    <ul className="vp-rows">
      {compared.changes.map((change, index) => (
        <li className="vp-row" key={`${change.kind}:${change.change}:${change.id}:${index}`}>
          <div className="vp-row-head">
            {change.title && onOpenNode
              ? <button className="vp-link" title="Open this node" onClick={() => onOpenNode(change.id)}>{change.title}</button>
              : <span className="vp-row-title">{change.title ?? 'A deleted node'}</span>}
          </div>
          <div className="vp-row-meta">{changeLabel(change)}</div>
        </li>
      ))}
    </ul>
    {compared.omitted > 0 && <p className="vp-hint">{plural(compared.omitted, 'more change')}.</p>}
  </details>;
}

export type WikiSectionProps = {
  wiki: PageWiki;
  live: WikiLive;
  /** What changed since the last build, when the wiki is behind (#781). */
  changes?: WikiChanges | null;
  /** Open the setting for nightly builds, which counts for every wiki. */
  onOpenNightlySetting?: () => void;
  /** Open the wiki's home page. */
  onOpenHome?: (homeId: string) => void;
  /** Open a note the list of changes names. */
  onOpenNode?: (nodeId: string) => void;
};

/** The wiki's controls, as setting rows: scheduled builds, its last full build and today's budget. */
export function WikiSection({ wiki, live, changes, onOpenNightlySetting, onOpenHome, onOpenNode }: WikiSectionProps) {
  const { status } = live;
  const nightlyOff = status?.wiki_reconciliation_mode !== undefined && status.wiki_reconciliation_mode !== 'live';
  const web = status?.kind === 'topic' && status.source === 'vault+web';
  const written = status?.last_written ?? null;
  const cap = status?.daily_budget.cap_usd ?? null;
  const left = status?.daily_budget.remaining_usd ?? null;
  const share = cap && left !== null ? Math.max(0, Math.min(100, Math.round((left / cap) * 100))) : null;
  return <div className="vp-wiki">
    {live.loading && <p className="vp-hint" role="status">Checking…</p>}
    {live.error && <p role="alert" className="vp-hint">{live.error}</p>}
    {/* This wiki's own switch does nothing while no wiki is built at night, so it isn't shown. */}
    {status && nightlyOff && <Setting
      name="Scheduled builds"
      desc={<>
        Nightly builds are off for every wiki. This one changes only when you rebuild it.
        {onOpenNightlySetting && <> <button className="vp-text-toggle" onClick={onOpenNightlySetting}>Change this for every wiki</button></>}
      </>}
    />}
    {status && !nightlyOff && <Setting
      name="Scheduled builds"
      desc={status.paused ? 'Off: this wiki changes only when you rebuild it.' : 'The Curator keeps this wiki up to date.'}
    >
      <button
        className="vp-toggle"
        role="switch"
        aria-checked={!status.paused}
        aria-label="Scheduled builds"
        disabled={live.busy}
        onClick={() => void live.setPaused(!status.paused)}
      />
    </Setting>}
    {web && <Setting name="Sources" desc="Your notes and the web" />}
    {status && <Setting name="Last full build">
      <div className="vp-setting-value">
        {written ? shortDay(written.ts) : 'None yet'}
        {written && <small>{written.cost_usd === null ? 'cost unknown' : usd(written.cost_usd)}</small>}
      </div>
    </Setting>}
    {cap !== null && left !== null && <Setting
      name="Curator budget today"
      desc={<>
        {usd(left)} of {usd(cap)} left
        <span
          className={`vp-meter${share !== null && share < 20 ? ' vp-meter--low' : ''}`}
          role="meter"
          aria-label="Curator budget left today"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={share ?? 0}
          style={{ display: 'block' }}
        ><span style={{ width: `${share ?? 0}%` }} /></span>
      </>}
    />}
    {live.notice && <p role="status" className="vp-hint">{live.notice}</p>}
    {changes && <WikiChangeList changes={changes} onOpenNode={onOpenNode} />}
    {wiki.role !== 'home' && wiki.homeId && onOpenHome && (
      <div className="vp-actions">
        <button onClick={() => onOpenHome(wiki.homeId!)}>Open wiki home</button>
      </div>
    )}
  </div>;
}
