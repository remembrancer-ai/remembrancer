import { useEffect, useRef, useState } from 'react';
import type { DossierPreview, WikiRebuildStatus } from '@vault/query-core';
import { costWith, useDossierBuild, type DossierBuildEnd, type DossierBuildPhase, type DossierBuildProps } from './use-dossier-build.js';
import { Icon } from './icon.js';
import { BUILD_TIME, costLine, failedBuild, notStartedYet, startsAfter, usd, waitingInLane, whileItRuns, type FailedBuild } from './wiki-build-text.js';
import { FailureDetails } from './FailureDetails.js';
import { BuildSent } from './BuildSent.js';

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A list in words: "a, b and c". */
function words(items: readonly string[]): string {
  return items.length <= 1 ? items[0] ?? '' : `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`;
}

/** What the build reads, in one sentence. */
function readsLine(p: DossierPreview, subject: string): string {
  const { memories, memories_shown: shown, past, notes, meetings, read_in_full: full } = p.reads;
  const linking = [...(notes > 0 ? [plural(notes, 'node')] : []), ...(meetings > 0 ? [plural(meetings, 'meeting')] : [])];
  const parts = [
    ...(memories !== null && memories > shown
      ? [`${shown.toLocaleString()} of the ${plural(memories, 'memory', 'memories')} (rules and preferences first, then the newest)`]
      : shown > 0 ? [plural(shown, 'memory', 'memories')] : []),
    ...(past > 0 ? [plural(past, 'past fact')] : []),
    ...(linking.length > 0 ? [`the ${words(linking)} that link to ${subject}${full > 0 ? `, the newest ${full} in full` : ''}`] : []),
  ];
  return parts.length > 0 ? `It reads ${words(parts)}.` : `Nothing links to ${subject} yet, and there are no memories to read.`;
}

function outcome(ended: DossierBuildEnd | null, title: string): string | FailedBuild {
  if (!ended) return '';
  if (ended.kind === 'answered') return ended.outcome === 'written' ? `“${title}” was written. ${ended.detail}` : ended.detail || `It wasn't written (${ended.outcome.replaceAll('_', ' ')}).`;
  const { run } = ended;
  if (!run) return 'It ended, but no build is on record.';
  switch (run.outcome) {
    case 'written': return `“${title}” was written.${costLine(run.cost_usd)}`;
    case 'skipped_budget': return 'Today\'s Curator budget is used up, so nothing was built. Try again tomorrow.';
    case 'error': return failedBuild(run);
    default: return `It wasn't written (${run.outcome.replaceAll('_', ' ')}).`;
  }
}

/** The dialog's heading: the question until the build is sent, then what is happening to it (#715: a
 *  question left over a dialog with only Close read as a second, broken confirmation). */
function headingOf(phase: DossierBuildPhase, rebuild: boolean, page: string, title: string, waiting: boolean, written: boolean,
  ended: DossierBuildEnd | null): string {
  switch (phase) {
    case 'running': return waiting ? `“${page}” is queued` : `${rebuild ? 'Rebuilding' : 'Building'} “${page}”`;
    case 'unconfirmed': return 'Did the build start?';
    case 'finished':
      if (written) return `“${page}” is ready`;
      return ended?.kind === 'run' && !ended.run ? `No new build of “${page}” is on record` : `“${page}” wasn’t ${rebuild ? 'rebuilt' : 'written'}`;
    case 'blocked': return rebuild ? `Can’t rebuild “${page}”` : `Can’t build a dossier for ${title}`;
    default: return rebuild ? `Rebuild “${page}”?` : `Build a dossier for ${title}?`;
  }
}

const BUILD = 'Build dossier', REBUILD = 'Rebuild dossier';

/** Where a build in flight stands, in a sentence. */
function runningLine(status: WikiRebuildStatus | null, page: string): string {
  return waitingInLane(status, page) ? startsAfter(status, page) : BUILD_TIME.dossier;
}

/** What a build changes on the page, from the dry run. */
function rewrites(p: DossierPreview): string[] {
  return [
    p.sections.length > 0 ? words(p.sections) : 'The dossier’s sections',
    'Last contact',
    ...(p.reads.rules > 0 ? ['Rules on what to say'] : []),
    'Its lists of tasks and related nodes',
    'One new Log entry',
  ];
}

/** What a nightly-mode choice does, said next to the box. */
function nightlyHint(p: DossierPreview, nightly: boolean, subject: string): string {
  if (nightly && p.rebuild === 'manual') return `Rebuilt at night when something about ${subject} changes, at most 5 dossiers a night. This is saved on ${subject} as dossier: on-change when the build starts.`;
  if (!nightly && p.rebuild === 'on-change') return 'Rebuilt only when you ask, from this build on.';
  return nightly
    ? `Rebuilt at night when something about ${subject} changes, at most 5 dossiers a night.`
    : 'Rebuilt only when you ask. The wiki panel shows when it is out of date.';
}

/** Whether a detail can tell a person from someone else with their name: more than the name again, or the
 *  note's own that was not enough. The Curator checks it too. */
function tellsApart(detail: string, name: string, w: NonNullable<DossierPreview['web']>): boolean {
  if (detail === w.detail && !w.can_search) return false;
  const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const own = new Set(wordsOf(name));
  return wordsOf(detail).some(word => !own.has(word) && (word.length > 1 || /\p{Lo}/u.test(word)));
}

/** What the web box does, said next to it (#745). `detail`: what else identifies a person with no company. */
function webHint(p: DossierPreview, web: boolean, subject: string, detail: string | null): string {
  const w = p.web!;
  if (!w.can_search && !w.needs_detail) return `${w.why_not ?? 'There is nothing to search the web for.'} It is built from your notes only.`;
  if (!web) return w.on ? 'Built from your notes only, from this build on.' : 'Built from your notes only.';
  if (detail !== null && !tellsApart(detail, subject, w)) return 'Remembrancer needs one more detail, so it doesn’t find someone else with this name.';
  const search = `Searches the web once for “${detail === null ? w.query ?? subject : `${subject} ${detail}`}”, which goes to the search provider.`
    + `${detail === null ? '' : ' Only pages with the name and every word of the detail are kept.'} What it finds gets a section of its own, “From the web”.`;
  const saved = [...(w.on ? [] : ['dossier_web: true']), ...(detail === null || detail === w.detail ? [] : [`dossier_web_detail: ${detail}`])];
  return saved.length === 0 ? search : `${search} Later builds search too. This is saved on ${subject} as ${words(saved)} when the build starts.`;
}

/**
 * "Build dossier" (#715): build-dossier's free check, the paid build on confirm, then its status and the
 * page to open. The wiki panel and the Build dossier command show it in a dialog, as the page and wiki
 * rebuilds are; closing it doesn't stop a build that has already started.
 */
export function DossierBuild(props: DossierBuildProps) {
  const [turn, setTurn] = useState(0);
  return <Build key={turn} {...props} onAgain={() => setTurn(n => n + 1)} />;
}

function Build(props: DossierBuildProps & { onAgain: () => void }) {
  const state = useDossierBuild(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { phase, title, preview, status, ended, blocked, error } = state;
  const [nightly, setNightly] = useState<boolean | null>(null);
  const [web, setWeb] = useState<boolean | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  // The boxes start at the note's own settings, once the check has read them.
  useEffect(() => { if (preview) setNightly(n => n ?? preview.rebuild === 'on-change'); }, [preview]);
  useEffect(() => { if (preview?.web) setWeb(w => w ?? preview.web!.on); }, [preview]);
  const rebuild = preview?.action === 'rebuild';
  const page = preview?.page_title ?? `${title} Dossier`;
  const written = phase === 'finished' && ((ended?.kind === 'run' && ended.run?.outcome === 'written')
    || (ended?.kind === 'answered' && ended.outcome === 'written'));
  const offer = preview && (phase === 'ready' || phase === 'starting') ? preview : null;
  const submitted = phase === 'starting' || phase === 'running' || phase === 'unconfirmed' || phase === 'finished';
  const cap = offer?.cap_usd ?? null;
  const left = offer?.remaining_usd ?? null;
  const share = cap && left !== null ? Math.max(0, Math.min(100, Math.round((left / cap) * 100))) : null;
  const on = nightly ?? preview?.rebuild === 'on-change';
  // A person whose note names no company can be searched for once something else identifies them (#991).
  const needsDetail = preview?.web?.needs_detail === true;
  const offersWeb = needsDetail || preview?.web?.can_search === true;
  // A subject that can't be searched for is never searched, whatever its note says.
  const searching = (web ?? preview?.web?.on ?? false) && offersWeb;
  const identified = needsDetail ? (detail ?? preview?.web?.detail ?? '').replace(/\s+/g, ' ').trim() : null;
  const lacksDetail = searching && identified !== null && !tellsApart(identified, title, preview!.web!);
  const priced = offer ? costWith(offer, offer.web ? searching : undefined) : null;
  const waiting = phase === 'running' && waitingInLane(status, page);
  const said = outcome(ended, page);
  const failed = phase === 'finished' && ended?.kind === 'run' && ended.run?.outcome === 'error';
  return <section className="vp-dialog" aria-label={rebuild ? 'Rebuild the dossier' : 'Build a dossier'}>
    <h2 ref={heading} tabIndex={-1}>{headingOf(phase, rebuild, page, title, waiting, written, ended)}</h2>
    {!submitted && <p className="vp-lede">
      {rebuild
        ? `Curator writes the page about ${title} again from your notes and memories. Each line says where it came from.`
        : `Curator writes one page about ${title} from your notes and memories. Each line says where it came from.`}
    </p>}
    {phase === 'checking' && <p role="status" className="vp-hint">Checking…</p>}
    {error && <p role="alert">{error}</p>}
    {phase === 'blocked' && blocked && <p role="alert">{blocked}</p>}
    {offer && <>
      <div className="vp-dialog-boxes">
        <div className="vp-dialog-box">
          <h3>{rebuild ? 'Rewrites' : 'Writes'}</h3>
          <ul>
            {!rebuild && <li>A new page, “{page}”</li>}
            {rewrites(offer).map(item => <li key={item}>{item}</li>)}
          </ul>
        </div>
        <div className="vp-dialog-box">
          <h3>Leaves alone</h3>
          <ul>
            {rebuild && <li>Your own text on this page</li>}
            <li>{title} and your other nodes</li>
            <li>The memories about {title}</li>
          </ul>
        </div>
      </div>
      <p className="vp-hint">{readsLine(offer, title)}</p>
      <div className="vp-cost">
        <dl>
          <dt>Cost</dt><dd>{offer.calls > 1 ? `${offer.calls} paid model calls` : '1 paid model call'}{searching ? ', after one web search' : ''}</dd>
          {priced!.estimated_usd !== null && <>
            <dt>Estimate</dt>
            <dd>about {usd(priced!.estimated_usd)}{priced!.worst_case_usd !== null ? `, at most ${usd(priced!.worst_case_usd)}` : ''}</dd>
          </>}
          <dt>Model</dt><dd><code>{offer.model}</code></dd>
          {cap !== null && left !== null && <><dt>Curator budget today</dt><dd>{usd(left)} of {usd(cap)} left</dd></>}
        </dl>
        {share !== null && <span
          className={`vp-meter${share < 20 ? ' vp-meter--low' : ''}`}
          role="meter"
          aria-label="Curator budget left today"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={share}
          style={{ display: 'block' }}
        ><span style={{ width: `${share}%` }} /></span>}
        {offer.calls > 1 && <p className="vp-hint">
          One writes the page, and one checks it against {title}’s {plural(offer.reads.rules, 'rule')} on what may be said.
        </p>}
      </div>
      {!priced!.fits && <p role="alert">{priced!.refusal ?? 'It costs more than is left of today\'s Curator budget.'}</p>}
      <label className="vp-check">
        <input type="checkbox" checked={on} disabled={phase !== 'ready'} onChange={e => setNightly(e.target.checked)} />
        Rebuild it at night when it is out of date
      </label>
      <p className="vp-hint">{nightlyHint(offer, on, title)}</p>
      {offer.web && <>
        <label className="vp-check">
          <input type="checkbox" checked={searching} disabled={phase !== 'ready' || !offersWeb} onChange={e => setWeb(e.target.checked)} />
          Also search the web
        </label>
        {searching && needsDetail && <label className="vp-topic-field">What else identifies them?
          <input type="text" value={detail ?? offer.web.detail ?? ''} maxLength={200} disabled={phase !== 'ready'} placeholder="A company, a job or a city"
            onChange={e => setDetail(e.target.value)} />
        </label>}
        <p className="vp-hint">{webHint(offer, searching, title, identified)}</p>
      </>}
      <p className="vp-free"><Icon name="b-circle-check" />{notStartedYet(rebuild ? REBUILD : BUILD)}</p>
    </>}
    {phase === 'starting' && <p role="status">Starting…</p>}
    {phase === 'running' && <BuildSent queued={!status?.in_progress || waitingInLane(status, page)}>{runningLine(status, page)}</BuildSent>}
    {phase === 'finished' && <div role="status"><p className="vp-lede">{typeof said === 'string' ? said : said.text}</p>{typeof said !== 'string' && <FailureDetails raw={said.raw} />}</div>}
    {phase === 'running' && <p className="vp-hint">{whileItRuns(rebuild ? 'dossier' : 'first dossier')}</p>}
    <div className="vp-dialog-buttons">
      {(phase === 'unconfirmed' || (phase === 'running' && error)) && <button onClick={() => void state.retryStatus()}>Check status now</button>}
      <button onClick={props.onClose}>{offer ? 'Cancel' : 'Close'}</button>
      {offer && <button className="mod-cta" disabled={phase !== 'ready' || !priced!.fits || lacksDetail} title="Uses the Curator's budget"
        onClick={() => void state.confirm(on, offersWeb ? searching : undefined, searching && identified !== null ? identified : undefined)}>
        <Icon name="b-coins" />{rebuild ? REBUILD : BUILD}
      </button>}
      {failed && <button className="mod-cta" onClick={props.onAgain}>Try again…</button>}
      {written && props.onOpenPage && <button className="mod-cta" onClick={() => props.onOpenPage!(page)}>Open the dossier</button>}
    </div>
  </section>;
}
