import { useState } from 'react';
import { FailureDetails } from '@vault/viz-ui';
import { useAction, useRead, useTool } from '../lib/data.js';
import { ago, count, counted, money, timeText } from '../lib/format.js';
import { href } from '../lib/router.js';
import { curator } from '../lib/server.js';
import { say } from '../lib/toasts.js';
import type { CuratorRun, CuratorStatus } from '../lib/types.js';
import { RunList } from '../runs/run-list.js';
import { Button, ButtonLink, Dialog, Pill, Quiet, Row, Section, Shown, Trouble } from '../ui/parts.js';
import { built, runFailure, runText } from '../wiki/runs.js';

interface SweepLook { results: Array<{ project: string; outcome: string; detail?: string | null }> }

const LOOK: Record<string, string> = { would_curate: 'Out of date', skipped_unchanged: 'Up to date', skipped_paused: 'Paused', skipped_budget: 'Daily limit reached', skipped_cadence_not_due: 'Not due yet', skipped_failure_hold: 'Failed recently, will be tried again later', skipped_mode_disabled: 'Nightly builds are off', error: 'Can’t be built' };

/** Builds every project wiki that is behind, after a free look at which those are. */
function BuildAll({ onClose }: { onClose: () => void }) {
  const look = useRead<SweepLook>('sweep-look', () => curator.run<SweepLook>('curate-project-wiki', { dry_run: true }), { quiet: true });
  const { busy, error, run } = useAction();
  const rows = look.data?.results ?? [];
  const due = rows.filter((row) => row.outcome === 'would_curate');
  const start = (): void => void run(async () => {
    await curator.run('curate-project-wiki', {});
    say('Started. Each wiki appears here when it is done.');
    onClose();
  });
  return (
    <Dialog title="Build out-of-date wikis" onClose={onClose} keep={busy}>
      <div className="wa-form">
        <Shown read={look} empty={() => rows.length === 0 && 'There is no project wiki to build.'}>{() => (
          <><p>{due.length === 0 ? (rows.every((row) => row.outcome === 'skipped_unchanged') ? 'Every project wiki is up to date.' : 'None of these can be built now.') : `${counted(due.length, 'wiki is', 'wikis are')} out of date. Building uses paid models, within the Curator’s daily limit.`}</p>
            <div className="wa-card wa-choices">{rows.map((row) => <Row key={row.project} title={row.project} note={row.outcome === 'error' && row.detail ? row.detail : LOOK[row.outcome] ?? row.outcome.replaceAll('_', ' ')} />)}</div></>
        )}</Shown>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="primary" disabled={busy || look.busy || due.length === 0} onClick={start}>{busy ? 'Starting…' : `Build ${count(due.length)}`}</Button></div>
      </div>
    </Dialog>
  );
}

function RunRow({ run }: { run: CuratorRun }) {
  const wrote = built(run);
  const failure = runFailure(run);
  return <Row title={run.project} note={<>{runText(run)} · {run.trigger === 'scheduled' ? 'nightly' : 'started by you'} · {Math.max(1, Math.round(run.duration_ms / 1000))} s{failure && <><br />{failure.text}<FailureDetails raw={failure.raw} /></>}</>}>
    <span className="wa-dim" title={timeText(run.ts)}>{ago(run.ts)}</span><span className="wa-dim">{run.cost_usd ? money(run.cost_usd) : ''}</span><Pill tone={wrote ? 'done' : run.outcome === 'error' ? 'blocked' : 'todo'}>{wrote ? 'Written' : run.outcome === 'error' ? 'Failed' : 'Nothing written'}</Pill></Row>;
}

/** What the Curator did and is doing, and what runs next. */
export function CuratorRuns() {
  const [limit, setLimit] = useState(30);
  const [building, setBuilding] = useState(false);
  const read = useTool<CuratorStatus>(curator, 'curator-status', { limit }, { pollMs: 10_000 });
  return (
    <Shown read={read}>{(status) => {
      const { cap_usd: cap, spent_usd: spent } = status.daily_budget;
      const { server } = status;
      // A free look leaves a line here too, and says nothing that happened.
      const runs = status.recent_runs.filter((run) => run.dry_run === 0);
      return (
        <div className="wa-stack">
          <section className="wa-card">
            <header className="wa-card-head"><h2>{status.queue.running ? `Working${status.queue.depth > 0 ? `, ${counted(status.queue.depth, 'job')} waiting` : ''}` : 'Idle'}</h2><ButtonLink to={href('settings', 'curator')}>Nightly settings</ButtonLink><Button look="outline" onClick={() => setBuilding(true)}>Build wikis now…</Button></header>
            <dl className="wa-pairs">
              <div className="wa-pair"><dt>Spent today</dt><dd>{cap === null ? `${money(spent)}, no daily limit` : `${money(spent)} of ${money(cap)}`}</dd></div>
              <div className="wa-pair"><dt>Next nightly run</dt><dd>{server.next_sweep_at ? timeText(server.next_sweep_at) : 'Not scheduled'}</dd></div>
              <div className="wa-pair"><dt>Last run</dt><dd>{server.last_sweep_at ? timeText(server.last_sweep_at) : 'None yet'}</dd></div>
              <div className="wa-pair"><dt>Running since</dt><dd>{timeText(server.started_at)}</dd></div>
              {status.requests && status.requests.pending > 0 && <div className="wa-pair"><dt>Requested pages</dt><dd>{count(status.requests.pending)} waiting for the next build</dd></div>}
            </dl>
          </section>
          <section className="wa-card"><RunList jobs={['type-notes', 'fill-fields', 'extract-memories', 'guess-memory-subjects']} title="Runs you started" /></section>
          <section className="wa-card"><Section title="Wiki builds">{runs.length === 0 ? <Quiet>None yet.</Quiet> : runs.map((run) => <RunRow key={run.id} run={run} />)}
            {status.recent_runs.length >= limit && limit < 200 && <div className="wa-actions is-start"><Button onClick={() => setLimit(200)}>Show older</Button></div>}</Section></section>
          {building && <BuildAll onClose={() => setBuilding(false)} />}
        </div>
      );
    }}</Shown>
  );
}
