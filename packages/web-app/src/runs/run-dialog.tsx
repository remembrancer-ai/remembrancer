import { useEffect, useRef, useState, type ReactNode } from 'react';
import { dataChanged, useAction } from '../lib/data.js';
import { count, counted, money } from '../lib/format.js';
import { curator } from '../lib/server.js';
import { say } from '../lib/toasts.js';
import { Button, Dialog, Loading, Quiet, Trouble } from '../ui/parts.js';
import { inScope, JOBS, type JobName, type JobPreview } from './jobs.js';

/**
 * A paid run, in the order the Curator asks for: count what is in scope (free), try it on a few
 * (a paid call, a fraction of a cent), then start it with a limit in dollars. A choice changed
 * after the sample makes the sample stale, so it has to be tried again.
 */
export function RunDialog({ job, args = {}, ready = true, children, onClose }: {
  job: JobName;
  /** The job's own arguments: which notes, fields or types. */
  args?: object;
  /** False while a choice is still missing: nothing is counted yet. */
  ready?: boolean;
  /** The controls for those choices. */
  children?: ReactNode;
  onClose: () => void;
}) {
  const { title, of, what, sample } = JOBS[job];
  const chosen = JSON.stringify(args);
  const [shown, setShown] = useState<{ chosen: string; preview: JobPreview } | null>(null);
  const [limit, setLimit] = useState('');
  const look = useAction();
  const start = useAction();
  const latest = useRef(0);
  const preview = shown?.chosen === chosen ? shown.preview : null;

  const read = async (size: number): Promise<void> => {
    const mine = ++latest.current;
    const answer = await look.run(() => curator.run<JobPreview>(job, { ...(JSON.parse(chosen) as object), sample: size }));
    if (mine !== latest.current || !answer) return;
    setShown({ chosen, preview: answer.data });
    if (answer.data.next) setLimit(String(answer.data.next.arguments.limit_usd));
  };
  useEffect(() => {
    if (!ready) return undefined;
    const timer = setTimeout(() => void read(0), 300);
    return () => { clearTimeout(timer); latest.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, ready]);

  const total = preview ? inScope(preview) : 0;
  const estimate = preview?.estimated_total_usd ?? preview?.estimated_cost_usd ?? null;
  const dollars = Number(limit);
  const begin = (): void => void start.run(async () => {
    const { data } = await curator.run<{ started: boolean; detail: string | null }>(job, { action: 'start', ...(JSON.parse(chosen) as object), limit_usd: dollars });
    if (!data.started) throw new Error('Another run is still going. Only one runs at a time; it shows under Runs.');
    say('Started. It goes on in the background; follow it under Runs.');
    dataChanged();
    onClose();
  });
  const busy = look.busy || start.busy;
  return (
    <Dialog title={title} onClose={onClose} wide keep={start.busy}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); if (preview && preview.sample_asked > 0 && dollars > 0 && !busy) begin(); }}>
        <p className="wa-dim">{what}</p>
        {children}
        {look.error && <Trouble retry={() => void read(0)}>{look.error}</Trouble>}
        {!ready ? null : !preview ? (look.error ? null : <Loading>Counting…</Loading>) : (
          <>
            <p><strong>{count(total)}</strong> {total === 1 ? of : of === 'memory' ? 'memories' : 'notes'} in scope, read by {preview.model}{preview.provider && ` (${preview.provider})`}.</p>
            {[preview.scope_note, preview.invalid_values_note, preview.moves_note, preview.sample_note].map((line) => line && <p key={line} className="wa-dim">{line}</p>)}
            {preview.sample_asked > 0 && (
              <>
                <div className="wa-field"><span>What it would do with {counted(preview.sample.length, of, of === 'memory' ? 'memories' : 'notes')} (nothing was written)</span>
                  <div className="wa-card wa-choices">{preview.sample.length === 0 ? <Quiet>The model gave no answer for the sample.</Quiet> : preview.sample.map(sample)}</div></div>
                <p>{estimate === null ? 'No estimate could be made.' : <>All of them should cost about <strong>{money(estimate)}</strong>{preview.estimated_minutes !== null && ` and take ${preview.estimated_minutes < 1 ? 'under a minute' : `about ${counted(Math.round(preview.estimated_minutes), 'minute')}`}`}.</>}</p>
                <label><span>Spend at most, in dollars</span><input className="wa-input" type="number" min="0.01" max="100" step="0.01" required value={limit} onChange={(event) => setLimit(event.target.value)} /></label>
                {preview.run_ceiling_note && <p className="wa-dim">{preview.run_ceiling_note}</p>}
              </>
            )}
          </>
        )}
        {start.error && <Trouble>{start.error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button>
          <Button look={preview && preview.sample_asked > 0 ? 'ghost' : 'primary'} disabled={!preview || total === 0 || busy} title="A paid model call, usually a fraction of a cent, from today’s cap" onClick={() => void read(5)}>{look.busy && preview ? 'Trying…' : preview && preview.sample_asked > 0 ? 'Try it again' : 'Try it on 5 first'}</Button>
          {preview && preview.sample_asked > 0 && <Button submit look="primary" disabled={busy || total === 0 || !(dollars > 0)}>{start.busy ? 'Starting…' : `Run it, up to ${money(dollars || 0)}`}</Button>}</div>
      </form>
    </Dialog>
  );
}
