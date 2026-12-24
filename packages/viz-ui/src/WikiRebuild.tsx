import { useEffect, useRef, useState } from 'react';
import type { WikiRebuildRun } from '@vault/query-core';
import { useWikiRebuild, type WikiRebuildProps } from './use-wiki-rebuild.js';
import { BUILD_TIME, costLine, failedBuild, laneBusyWith, notStartedYet, shortDay, startsAfter, usd, waitingInLane, whileItRuns, type FailedBuild } from './wiki-build-text.js';
import { BuildSent } from './BuildSent.js';
import { FailureDetails } from './FailureDetails.js';
import { Icon } from './icon.js';

function outcome(run: WikiRebuildRun | null): FailedBuild {
  const said = (text: string): FailedBuild => ({ text, raw: null });
  if (!run) return said('It ended, but no build is on record.');
  switch (run.outcome) {
    case 'written': return said(`The wiki was rebuilt.${costLine(run.cost_usd)}`);
    case 'skipped_budget': return said('Today\'s Curator budget ran out, so it wasn\'t rebuilt. Try again tomorrow, or raise the daily limit.');
    case 'error': { const failed = failedBuild(run); return { ...failed, text: `The rebuild failed. ${failed.text}` }; }
    default: return said(`It wasn't rebuilt (${run.outcome.replaceAll('_', ' ')}).`);
  }
}

const REBUILD = 'Rebuild wiki';

/** Rebuild a whole wiki: a free check, then a paid confirm. The host shows it in a dialog (#545);
 *  closing it doesn't stop a rebuild that has already started. "Try again" starts over at the check. */
export function WikiRebuild(props: WikiRebuildProps) {
  const [turn, setTurn] = useState(0);
  return <Rebuild key={turn} {...props} onAgain={() => setTurn(n => n + 1)} />;
}

function Rebuild(props: WikiRebuildProps & { onAgain: () => void }) {
  const state = useWikiRebuild(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { phase, status, check, run, blocked, error } = state;
  const rebuilt = phase === 'finished' && run?.outcome === 'written';
  const ended = phase === 'finished' ? outcome(run) : null;
  /** A topic wiki (#425): rebuilt only whole, and with web research when its source includes the web. */
  const topic = status?.kind === 'topic';
  const web = topic && status?.source === 'vault+web';
  const cap = status?.daily_budget.cap_usd ?? null;
  const left = status?.daily_budget.remaining_usd ?? null;
  const started = phase === 'starting' || phase === 'running' || phase === 'unconfirmed' || phase === 'finished';
  // Another wiki's build in the lane: this one would wait its turn (#774).
  const busy = phase === 'ready' ? laneBusyWith(status, props.project) : null;
  const ahead = phase === 'running' && status?.queue?.running && waitingInLane(status, props.project)
    ? startsAfter(status, props.project) : null;
  return <section className="vp-dialog" aria-label="Rebuild the whole wiki">
    <h2 ref={heading} tabIndex={-1}>Rebuild the whole {props.project} wiki?</h2>
    {!started && <>
      <p className="vp-lede">
        Curator plans the wiki’s pages again, then rewrites the home page and any others that need it.
        It may add, merge or retire pages. Text you wrote stays as it is.
      </p>
      {topic && <p className="vp-hint">The pages of a topic wiki can’t be rebuilt one at a time.{web
        ? ' The build searches the web too.' : ''}</p>}
    </>}
    {phase === 'checking' && <p role="status" className="vp-hint">Checking…</p>}
    {error && <p role="alert">{error}</p>}
    {phase === 'blocked' && blocked && <p role="alert">{blocked}</p>}
    {phase === 'ready' && status && <>
      {status.paused && <div className="vp-callout">
        <p>This wiki is paused. It is rebuilt this once and stays paused.</p>
      </div>}
      {check?.evidence_unchanged && <p className="vp-hint">{web
        ? 'None of its sources in your notes have changed since the last build. There may be something new on the web.'
        : 'Nothing has changed since the last build, so a rebuild may not change much.'}</p>}
      <div className="vp-cost">
        <dl>
          <dt>Cost</dt>
          <dd>1 planning call (<code>{status.models.planning}</code>), 1 per page it changes (<code>{status.models.page}</code>) and 1 for the home (<code>{status.models.home}</code>)</dd>
          <dt>Last full build</dt>
          <dd>{status.last_written
            ? status.last_written.cost_usd === null
              ? `${shortDay(status.last_written.ts)}, cost unknown`
              : `${shortDay(status.last_written.ts)}, ${usd(status.last_written.cost_usd)}`
            : 'None yet'}</dd>
          {cap !== null && left !== null && <><dt>Curator budget today</dt><dd>{usd(left)} of {usd(cap)} left</dd></>}
        </dl>
      </div>
      {busy && <p className="vp-hint">It starts after {busy}.</p>}
      <p className="vp-free"><Icon name="b-circle-check" />{notStartedYet(REBUILD)}</p>
    </>}
    {phase === 'starting' && <p role="status">Starting…</p>}
    {phase === 'running' && <BuildSent queued={ahead !== null}>{ahead ?? `Rebuilding. ${BUILD_TIME.wiki}`}</BuildSent>}
    {phase === 'finished' && <div role="status">
      <p>{ended?.text}</p>
      <FailureDetails raw={ended?.raw} />
    </div>}
    {phase === 'running' && <p className="vp-hint">{whileItRuns('wiki')}</p>}
    <div className="vp-dialog-buttons">
      {(phase === 'unconfirmed' || (phase === 'running' && error)) && <button onClick={() => void state.retryStatus()}>Check status now</button>}
      {rebuilt && <button className="mod-cta" onClick={props.onShowLatest}>Show the new build</button>}
      <button onClick={props.onClose}>{phase === 'ready' || phase === 'checking' ? 'Cancel' : 'Close'}</button>
      {phase === 'finished' && run?.outcome === 'error' && <button className="mod-cta" onClick={props.onAgain}>Try again…</button>}
      {phase === 'ready' && status && <button className="mod-cta" onClick={() => void state.confirm()}>
        <Icon name="b-coins" />{REBUILD}
      </button>}
    </div>
  </section>;
}
