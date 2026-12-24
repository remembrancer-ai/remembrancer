import { useEffect, useRef } from 'react';
import type { WikiRebuildStatus } from '@vault/query-core';
import { pausedFirstBuild, useWikiCreate, type WikiCreateEnd, type WikiCreateProps } from './use-wiki-create.js';
import { BuildSent } from './BuildSent.js';
import { FailureDetails } from './FailureDetails.js';
import { Icon } from './icon.js';
import { BUILD_TIME, costLine, failedBuild, laneBusyWith, notApplied, notStartedYet, paidFrom, plainWikiDetail, startsAfter, waitingInLane, whileItRuns, type FailedBuild } from './wiki-build-text.js';

const budgetSpent = (status: WikiRebuildStatus): boolean =>
  status.daily_budget.remaining_usd !== null && status.daily_budget.remaining_usd <= 0;

/** Scheduled sweeps build wikis only while Curator's wikiReconciliationMode is live (its default is
 *  off), so the panel promises no sweep build: it points to building on request (#544). */
const FROM_HOME = 'open its home page and choose Rebuild… in the wiki panel';

const CREATE = 'Create wiki';
const MOVE = 'Move the wiki to this name';

function outcome(ended: WikiCreateEnd | null, project: string): string | FailedBuild {
  if (!ended) return '';
  if (ended.kind === 'moved')
    return `The wiki is now called “${project}” instead of “${ended.from}”.`;
  if (ended.kind === 'registered')
    return 'The wiki is back. Its pages were already there, so nothing was built.';
  if (ended.kind === 'not_started') {
    // Only from a Curator older than #874: the create asks for this build too.
    if (pausedFirstBuild(ended.outcome, ended.detail))
      return `The wiki was created, but it is paused, so nothing was built. To build it, ${FROM_HOME}.`;
    const reason = ended.detail ? plainWikiDetail(project, ended.detail) : ended.outcome;
    return `The wiki was created, but not built: ${reason.replace(/\.$/, '')}.`;
  }
  const { run } = ended;
  if (!run) return 'It ended, but no build is on record.';
  switch (run.outcome) {
    case 'written': return `The wiki was built.${costLine(run.cost_usd)}`;
    case 'skipped_budget':
      return `The wiki was created, but today's Curator budget ran out before it was built. To build it tomorrow, ${FROM_HOME}.`;
    case 'error': {
      const reason = notApplied(run.error);
      if (reason) return `The wiki wasn't created: ${reason}`;
      const failed = failedBuild(run);
      return { ...failed, text: `The wiki was created, but its first build failed. ${failed.text} To try again, open its home page and use the wiki panel.` };
    }
    default: return `The wiki was created, but not built (${run.outcome.replaceAll('_', ' ')}).${costLine(run.cost_usd)}`;
  }
}

function progress(status: WikiRebuildStatus | null, project: string): string {
  if (waitingInLane(status, project) || laneBusyWith(status, project)) return startsAfter(status, project);
  return BUILD_TIME.wiki;
}

/** The create panel: a free check, then one paid confirm. A wiki a pause from before the create holds
 *  gets its first build on the same confirm, and stays paused. */
export function WikiCreate(props: WikiCreateProps) {
  const state = useWikiCreate(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { phase, status, homeMissing, renamedFrom, ended, blocked, error } = state;
  const busy = phase === 'ready' || phase === 'starting' ? laneBusyWith(status, props.project) : null;
  const offered = phase === 'ready' && status !== null;
  const built = phase === 'finished' && ended?.kind === 'run' && ended.run?.outcome === 'written';
  const said = outcome(ended, props.project);
  return <section className="vp-dialog" aria-label="Create project wiki">
    <h2 ref={heading} tabIndex={-1}>Create a wiki for “{props.project}”?</h2>
    {phase === 'checking' && <p role="status" className="vp-hint">Checking…</p>}
    {error && <p role="alert">{error}</p>}
    {phase === 'blocked' && blocked && <p role="alert">{blocked}</p>}
    {phase === 'exists' && <p role="status">This project already has a wiki.</p>}
    {offered && renamedFrom !== null && <>
      <p>This project was renamed, and its wiki still has the old name, “{renamedFrom}”. Moving it is free and keeps
        its corrections. If it was never built, it is built now. {paidFrom(status)}</p>
      <p className="vp-free"><Icon name="b-circle-check" />{notStartedYet(MOVE)}</p>
    </>}
    {offered && renamedFrom === null && <>
      <p>Writes a few pages from this project’s notes, in a few minutes. {paidFrom(status)}</p>
      {budgetSpent(status) && <p>Today’s budget is used up. The wiki is created empty, and you can build it tomorrow.</p>}
      {status.paused && <p>This wiki is paused. It is built this once and stays paused.</p>}
      {busy && <p>It starts after {busy}.</p>}
      <p className="vp-free"><Icon name="b-circle-check" />{notStartedYet(CREATE)}</p>
    </>}
    {phase === 'starting' && <p role="status">Creating…</p>}
    {phase === 'running' && <BuildSent queued={!status?.in_progress || waitingInLane(status, props.project)}>{progress(status, props.project)}</BuildSent>}
    {phase === 'finished' && <div role="status"><p>{typeof said === 'string' ? said : said.text}</p>{typeof said !== 'string' && <FailureDetails raw={said.raw} />}</div>}
    {phase === 'running' && <p className="vp-hint">{whileItRuns('first wiki')}</p>}
    <div className="vp-dialog-buttons">
      {(phase === 'unconfirmed' || (phase === 'running' && error)) && <button onClick={() => void state.retryStatus()}>Check status now</button>}
      <button onClick={props.onClose}>{phase === 'ready' || phase === 'checking' ? 'Cancel' : 'Close'}</button>
      {offered && <button className="mod-cta" title="Uses the Curator's budget" onClick={() => void state.confirm()}>
        <Icon name="b-coins" />{renamedFrom === null ? CREATE : MOVE}
      </button>}
      {(phase === 'exists' || built) && props.onOpenWiki && <button className="mod-cta" onClick={props.onOpenWiki}>Open the wiki</button>}
    </div>
  </section>;
}
