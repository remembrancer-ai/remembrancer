import { useEffect, useRef, useState } from 'react';
import { dataChanged, useAction, useRead } from '../lib/data.js';
import { count, counted, money, timeText } from '../lib/format.js';
import { curator } from '../lib/server.js';
import { say } from '../lib/toasts.js';
import { Button, Dialog, Loading, Meter, Pill, Quiet, Row, Section, Shown, Trouble } from '../ui/parts.js';
import { inScope, isRunning, JOBS, statusText, undoable, type JobName, type JobRun } from './jobs.js';

interface UndoAnswer { restored: number; conflict_count: number; conflicts: Array<{ node_id: string; reason: string }>; no_longer_undoable: number }

/** Shows what undoing a run would leave, then does it. */
function UndoRun({ run, onClose }: { run: JobRun; onClose: () => void }) {
  const look = useRead<UndoAnswer>(`undo-run:${run.run_id}`, () => curator.run<UndoAnswer>(run.job, { action: 'undo', run_id: run.run_id, dry_run: true }), { quiet: true });
  const { busy, error, run: act } = useAction();
  const things = (n: number): string => (JOBS[run.job].of === 'memory' || run.job === 'extract-memories' ? counted(n, 'memory', 'memories') : counted(n, 'node'));
  const undo = (): void => void act(async () => {
    const { data } = await curator.run<UndoAnswer>(run.job, { action: 'undo', run_id: run.run_id, dry_run: false });
    say(`${things(data.restored)} put back.${data.conflict_count > 0 ? ` ${data.conflict_count} changed since and stayed as they are.` : ''}`);
    dataChanged();
    onClose();
  });
  return (
    <Dialog title={`Undo “${JOBS[run.job].title}”?`} onClose={onClose} keep={busy}>
      <div className="wa-form">
        <Shown read={look}>{(data) => (
          <>
            <p>{data.restored === 0 ? 'There is nothing left to put back.' : `${things(data.restored)} go back to how they were before this run.`}</p>
            {data.conflict_count > 0 && <p className="wa-dim">{things(data.conflict_count)} changed since the run, and stay as they are.</p>}
            {data.no_longer_undoable > 0 && <p className="wa-dim">{things(data.no_longer_undoable)} can no longer be undone: the Engine keeps undo records for a limited time.</p>}
          </>
        )}</Shown>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="primary" disabled={busy || look.busy || !look.data || look.data.restored === 0} onClick={undo}>{busy ? 'Undoing…' : 'Undo the run'}</Button></div>
      </div>
    </Dialog>
  );
}

/** The latest paid runs of these jobs, newest first, followed while one is going. */
export function RunList({ jobs, title = 'Runs', hideEmpty }: { jobs: readonly JobName[]; title?: string; /** Nothing at all before the first run. */ hideEmpty?: boolean }) {
  const [undoing, setUndoing] = useState<JobRun | null>(null);
  const [going, setGoing] = useState(false);
  const read = useRead<JobRun[]>(`runs:${jobs.join()}`, async () => {
    const answers = await Promise.all(jobs.map((job) => curator.run<{ runs: JobRun[] }>(job, { action: 'status' })));
    return { data: answers.flatMap(({ data }) => data.runs).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 20), warnings: [] };
  }, { pollMs: going ? 3_000 : 30_000 });
  const running = read.data?.some(isRunning) ?? false;
  const was = useRef(false);
  useEffect(() => {
    setGoing(running);
    if (was.current && !running) dataChanged(); // What the run wrote is there now.
    was.current = running;
  }, [running]);
  if (hideEmpty && (read.data ? read.data.length === 0 : !read.error)) return null;
  return (
    <Section title={title}>
      {!read.data ? (read.error ? <Trouble retry={read.reload}>{read.error}</Trouble> : <Loading />) : read.data.length === 0 ? <Quiet>None yet.</Quiet> : read.data.map((run) => {
        const active = isRunning(run);
        const asked = typeof run.counts['asked'] === 'number' ? run.counts['asked'] : 0;
        return (
          <Row key={run.run_id} title={JOBS[run.job].title}
            note={<>{timeText(run.created_at)} · {active ? `${count(asked)} of ${count(inScope(run))} read` : JOBS[run.job].did(run.counts)} · {money(run.spent_usd)} of {money(run.limit_usd)}{!active && run.detail && <><br />{run.detail}</>}{active && <Meter value={asked} max={inScope(run)} label="Progress" />}</>}>
            <Pill tone={run.undone_at ? 'todo' : active ? 'progress' : run.status === 'completed' ? 'done' : 'blocked'}>{statusText(run)}</Pill>
            {!active && !run.undone_at && undoable(run) > 0 && <Button icon="undo" onClick={() => setUndoing(run)}>Undo…</Button>}
          </Row>
        );
      })}
      {undoing && <UndoRun run={undoing} onClose={() => setUndoing(null)} />}
    </Section>
  );
}
