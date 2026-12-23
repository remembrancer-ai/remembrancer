import { useState } from 'react';
import { useAction, useTool } from '../lib/data.js';
import { counted, factDay } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { say, wrote } from '../lib/toasts.js';
import { openNote, useVault } from '../lib/vault.js';
import { ChooseNotes, chosenQuery, EVERY_NOTE } from '../runs/scope.js';
import { RunDialog } from '../runs/run-dialog.js';
import { RunList } from '../runs/run-list.js';
import { Button, Dialog, Quiet, Row, Section, Shown, Trouble } from '../ui/parts.js';

const memories = (n: number): string => counted(n, 'memory', 'memories');

interface Sample { memory_id: number; content: string; subjects?: string[]; valid_at_before?: string | null; valid_at_after?: string; note_title?: string | null; stated?: string; invalid_at?: string }
interface Result {
  samples?: Sample[]; memories_matched?: number; redated?: number; ended?: number;
  /** Taking it back. */
  restored?: number; retired_again?: number; changed_since?: number; memories?: number; subjects?: number;
}

/** Work on the memories that needs no model: looked at first, then written, and it can be taken back. */
interface Chore { id: string; title: string; what: string; tool: string; args: object; back: object; found: (result: Result) => number; would: (n: number) => string; line: (sample: Sample) => string }
const CHORES: readonly Chore[] = [
  {
    id: 'subjects', title: 'Match memories to people and projects by name', tool: 'backfill-memory-subjects', args: {}, back: { clear: true },
    what: 'Finds the names of your people, companies and projects in memories that are about no one yet. Free.',
    found: (result) => result.memories_matched ?? 0, would: (n) => `${memories(n)} would be given who they are about.`, line: (sample) => `About ${(sample.subjects ?? []).join(', ')}`,
  },
  {
    id: 'dates', title: 'Date memories by their notes', tool: 'backfill-memory-dates', args: {}, back: { undo: true },
    what: 'A fact from an old note gets the note’s day, so it no longer lists as new. Free.',
    found: (result) => result.redated ?? 0, would: (n) => `${memories(n)} would get another date.`, line: (sample) => `${sample.valid_at_before ? `${factDay(sample.valid_at_before)} → ` : ''}${factDay(sample.valid_at_after)}${sample.note_title ? ` · ${sample.note_title}` : ''}`,
  },
  {
    id: 'stated', title: 'Date memories by what they say', tool: 'backfill-memory-dates', args: { from: 'text' }, back: { from: 'text', undo: true },
    what: '“Joined in July 2013” becomes true from July 2013. Free.',
    found: (result) => result.redated ?? 0, would: (n) => `${memories(n)} would get another date.`, line: (sample) => `“${sample.stated ?? ''}” → ${factDay(sample.valid_at_after)}`,
  },
  {
    id: 'ended', title: 'Bring back contradicted facts as past ones', tool: 'backfill-ended-facts', args: {}, back: { undo: true },
    what: 'Facts retired because something changed become readable again, as true until that day. Free.',
    found: (result) => result.ended ?? 0, would: (n) => `${memories(n)} would come back as past facts.`, line: (sample) => `Was true until ${factDay(sample.invalid_at)}`,
  },
];

function ChoreDialog({ chore, back, onClose }: { chore: Chore; /** Taking back what it did before. */ back: boolean; onClose: () => void }) {
  const args = back ? { ...chore.args, ...chore.back } : { ...chore.args, samples: 8 };
  const look = useTool<Result>(engine, chore.tool, { ...args, dry_run: true });
  const { busy, error, run } = useAction();
  const found = (result: Result): number => (back ? result.restored ?? result.retired_again ?? result.memories ?? 0 : chore.found(result));
  const act = (): void => void run(async () => {
    const { data } = await engine.run<Result>(chore.tool, { ...args, dry_run: false });
    wrote(back ? `Taken back on ${memories(found(data))}.` : `Done: ${memories(found(data))}.`);
    onClose();
  });
  return (
    <Dialog title={back ? `Take back: ${chore.title}` : chore.title} onClose={onClose} keep={busy}>
      <div className="wa-form">
        <Shown read={look}>{(result) => (
          <>
            <p>{found(result) === 0 ? (back ? 'There is nothing to take back.' : 'Nothing to do: none of your memories need it.') : back ? `${memories(found(result))} go back to how they were.` : chore.would(found(result))}</p>
            {(result.changed_since ?? 0) > 0 && <p className="wa-dim">{memories(result.changed_since!)} changed since, and stay as they are.</p>}
            {(result.samples?.length ?? 0) > 0 && <div className="wa-card wa-choices">{result.samples!.map((sample) => <Row key={sample.memory_id} title={sample.content} note={chore.line(sample)} />)}</div>}
          </>
        )}</Shown>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="primary" disabled={busy || look.busy || !look.data || found(look.data) === 0} onClick={act}>{busy ? 'Working…' : back ? 'Take it back' : 'Do it'}</Button></div>
      </div>
    </Dialog>
  );
}

/** Everything that keeps the memories in order: paid runs by the Curator, and free ones by the Engine. */
export function Upkeep() {
  const { session, map } = useVault();
  const [chore, setChore] = useState<{ chore: Chore; back: boolean } | null>(null);
  const [run, setRun] = useState<'extract-memories' | 'guess-memory-subjects' | null>(null);
  const [chosen, setChosen] = useState(EVERY_NOTE);
  const file = useAction();
  const writeNote = (): void => void file.run(async () => {
    const { data } = await engine.run<{ file_path: string; node_id: string | null }>('refresh-memory-note', {});
    say(`${data.file_path} is up to date.`);
    openNote(data.node_id ? { nodeId: data.node_id } : { title: 'Memories' });
  });
  return (
    <div className="wa-stack">
      {session.curator && (
        <section className="wa-card">
          <Section title="With a model">
            <Row title="Collect memories from notes…" note="Read notes you choose for facts worth keeping. You see a sample and the cost first."><Button look="outline" onClick={() => setRun('extract-memories')}>Choose notes</Button></Row>
            <Row title="Name who memories are about…" note="For memories the free match below leaves without anyone."><Button look="outline" onClick={() => setRun('guess-memory-subjects')}>Look first</Button></Row>
          </Section>
          <RunList jobs={['extract-memories', 'guess-memory-subjects']} />
        </section>
      )}
      <section className="wa-card">
        <Section title="Free">
          {CHORES.map((entry) => <Row key={entry.id} title={entry.title} note={entry.what}><Button onClick={() => setChore({ chore: entry, back: true })}>Take back…</Button><Button look="outline" onClick={() => setChore({ chore: entry, back: false })}>Look first</Button></Row>)}
          <Row title="Edit them all as one note" note={`${map.settingsDir}/Memories.md lists every memory. What you change there is taken over.`}><Button look="outline" disabled={file.busy} onClick={writeNote}>{file.busy ? 'Writing…' : 'Write and open it'}</Button></Row>
          {file.error && <Trouble>{file.error}</Trouble>}
        </Section>
      </section>
      {!session.curator && <Quiet>Collecting memories from notes needs the Curator, which this app isn’t connected to.</Quiet>}
      {chore && <ChoreDialog key={`${chore.chore.id}:${chore.back}`} chore={chore.chore} back={chore.back} onClose={() => setChore(null)} />}
      {run === 'extract-memories' && <RunDialog job="extract-memories" args={chosenQuery(chosen)} onClose={() => setRun(null)}><ChooseNotes value={chosen} onChange={setChosen} /></RunDialog>}
      {run === 'guess-memory-subjects' && <RunDialog job="guess-memory-subjects" onClose={() => setRun(null)} />}
    </div>
  );
}
