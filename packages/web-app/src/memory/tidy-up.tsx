import { useState } from 'react';
import { useAction, useTool } from '../lib/data.js';
import { ago, count, counted, factDay, timeText } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { useVault } from '../lib/vault.js';
import { ChooseNotes, chosenQuery, EVERY_NOTE } from '../runs/scope.js';
import { RunDialog } from '../runs/run-dialog.js';
import { RunList } from '../runs/run-list.js';
import { Button, Card, Quiet, Row, Shown, Trouble } from '../ui/parts.js';

const memories = (n: number): string => counted(n, 'memory', 'memories');

interface Sample { memory_id: number; content: string; subjects?: string[]; valid_at_before?: string | null; valid_at_after?: string; note_title?: string | null; stated?: string; invalid_at?: string }
type Group = 'subjects' | 'dates' | 'ended';
interface TidyRun { run: string; memories: number; can_undo: number; undone: number }
interface Tidy { memories_read: number; memories: number; groups: Partial<Record<Group, { memories: number; samples: Sample[] }>>; runs: TidyRun[] }

const GROUPS: ReadonlyArray<{ id: Group; title: string; what: string; becomes: (sample: Sample) => string }> = [
  {
    id: 'subjects', title: 'Add who or what the memory is about', what: 'The text names a person, company or project that isn’t linked yet.',
    becomes: ({ subjects = [] }) => `About ${subjects.join(', ')}`,
  },
  {
    id: 'dates', title: 'Correct the date', what: 'Use the date in the text, or the date of the node the memory came from.',
    becomes: (sample) => `${sample.valid_at_before ? `${factDay(sample.valid_at_before)} → ` : ''}${factDay(sample.valid_at_after)}${sample.stated ? ` · “${sample.stated}”` : sample.note_title ? ` · ${sample.note_title}` : ''}`,
  },
  {
    id: 'ended', title: 'Bring back facts that used to be true', what: 'They return marked with the day they ended.',
    becomes: (sample) => `Was true until ${factDay(sample.invalid_at)}`,
  },
];
/** How many examples a group opens with, and how many it has to show. */
const FIRST = 3, SAMPLES = 50;

function Examples({ samples, total, becomes }: { samples: Sample[]; total: number; becomes: (sample: Sample) => string }) {
  const [all, setAll] = useState(false);
  const shown = all ? samples : samples.slice(0, FIRST);
  return (
    <div className="wa-tidy-examples">
      {shown.map((sample) => <div key={sample.memory_id}><span>{sample.content}</span><span className="wa-dim">{becomes(sample)}</span></div>)}
      {!all && samples.length > shown.length && <Button onClick={() => setAll(true)}>{count(total - shown.length)} more</Button>}
      {all && total > samples.length && <p className="wa-dim">and {count(total - samples.length)} more</p>}
    </div>
  );
}

/** What needs no model: checked at once when the page opens, updated with one button. */
function Check() {
  const check = useTool<Tidy>(engine, 'tidy-memories', { samples: SAMPLES });
  const [off, setOff] = useState<readonly Group[]>([]);
  const [open, setOpen] = useState<Group | null>(null);
  const { busy, error, run } = useAction();
  const found = GROUPS.filter(({ id }) => (check.data?.groups[id]?.memories ?? 0) > 0);
  const chosen = found.map(({ id }) => id).filter((id) => !off.includes(id));
  // A memory can be in two groups, so the Engine counts what part of them come to.
  const part = useTool<Tidy>(engine, 'tidy-memories', chosen.length > 0 && chosen.length < found.length ? { groups: chosen, samples: 0 } : null);
  const many = chosen.length === 0 ? 0 : chosen.length === found.length ? check.data?.memories : part.data?.memories;
  const update = (): void => void run(async () => {
    const { data } = await engine.run<Tidy>('tidy-memories', { groups: chosen, samples: 0, dry_run: false });
    wrote(`Updated ${memories(data.memories)}.`);
  });
  const undo = (tidied: TidyRun): void => void run(async () => {
    const { data } = await engine.run<{ restored: number; changed_since: number }>('tidy-memories', { undo: tidied.run, dry_run: false });
    wrote(`${memories(data.restored)} put back.${data.changed_since > 0 ? ` ${memories(data.changed_since)} changed since then and ${data.changed_since === 1 ? 'stays as it is' : 'stay as they are'}.` : ''}`);
  });
  const runs = check.data?.runs ?? [];
  return (
    <>
      <Card title="Tidy up" icon="sparkles" actions={<Button icon="refresh" disabled={check.busy || busy} onClick={check.reload}>{check.busy ? 'Checking…' : 'Check again'}</Button>}>
        <Shown read={check}>{(data) => (
          <>
            <Quiet>{data.memories_read === 0 && data.memories === 0 ? 'No memories yet.' : `Checked ${data.memories_read === 1 ? 'your one memory' : `all ${memories(data.memories_read)}`}. ${data.memories === 0 ? 'There is nothing to improve.' : `${count(data.memories)} can be improved, at no cost.`}`}</Quiet>
            {found.map(({ id, title, what, becomes }) => {
              const group = data.groups[id]!;
              return (
                <div key={id} className="wa-tidy">
                  <div className="wa-tidy-head">
                    <label><input type="checkbox" checked={!off.includes(id)} disabled={busy} onChange={(event) => setOff(event.target.checked ? off.filter((other) => other !== id) : [...off, id])} />
                      <span><strong>{title}</strong><span className="wa-note">{what}</span></span></label>
                    <span className="wa-dim">{memories(group.memories)}</span>
                    <Button aria-expanded={open === id} aria-label={`${open === id ? 'Hide' : 'Show'} examples: ${title}`} caret={open !== id} onClick={() => setOpen(open === id ? null : id)}>{open === id ? 'Hide' : 'Show'}</Button>
                  </div>
                  {open === id && <Examples samples={group.samples} total={group.memories} becomes={becomes} />}
                </div>
              );
            })}
            {found.length > 0 && <div className="wa-tidy-foot"><span className="wa-dim">You can undo this afterwards.</span>
              <Button look="primary" disabled={busy || check.busy || chosen.length === 0 || many === undefined} onClick={update}>{busy ? 'Working…' : chosen.length === 0 || many === undefined ? 'Update' : `Update ${memories(many)}`}</Button></div>}
          </>
        )}</Shown>
        {error && <Trouble>{error}</Trouble>}
      </Card>
      {runs.length > 0 && (
        <Card title="Earlier runs" icon="clock">
          {runs.map((tidied) => (
            <Row key={tidied.run} title={`Updated ${memories(tidied.memories)}`}><span className="wa-dim" title={timeText(tidied.run)}>{ago(tidied.run)}</span>
              {tidied.can_undo > 0 ? <Button icon="undo" disabled={busy} onClick={() => undo(tidied)}>Undo</Button> : <span className="wa-dim">{tidied.undone > 0 ? 'Undone' : 'Changed since'}</span>}</Row>
          ))}
        </Card>
      )}
    </>
  );
}

/** Everything that keeps the memories in order: free improvements by the Engine, then paid runs by the Curator. */
export function TidyUp() {
  const { session } = useVault();
  const [run, setRun] = useState<'extract-memories' | 'guess-memory-subjects' | null>(null);
  const [chosen, setChosen] = useState(EVERY_NOTE);
  return (
    <div className="wa-stack">
      <Check />
      {session.curator ? (
        <Card title="Use a model" icon="coins">
          <Row title="Collect memories from nodes you choose" note="You see the cost before it starts."><Button look="outline" onClick={() => setRun('extract-memories')}>Choose nodes…</Button></Row>
          <Row title="Work out who the remaining memories are about" note="For memories that don’t name anyone. You see the cost before it starts."><Button look="outline" onClick={() => setRun('guess-memory-subjects')}>Preview…</Button></Row>
          <RunList jobs={['extract-memories', 'guess-memory-subjects']} hideEmpty />
        </Card>
      ) : <Quiet>Collecting memories from nodes needs the Curator, which this app isn’t connected to.</Quiet>}
      {run === 'extract-memories' && <RunDialog job="extract-memories" args={chosenQuery(chosen)} onClose={() => setRun(null)}><ChooseNotes value={chosen} onChange={setChosen} /></RunDialog>}
      {run === 'guess-memory-subjects' && <RunDialog job="guess-memory-subjects" onClose={() => setRun(null)} />}
    </div>
  );
}
