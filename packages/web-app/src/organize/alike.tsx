import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { counted, dayText } from '../lib/format.js';
import { useKept } from '../lib/kept.js';
import { engine } from '../lib/server.js';
import { noteHref, openNote, useVault } from '../lib/vault.js';
import { MergeInto } from '../note/merge.js';
import { useNote } from '../note/note.js';
import { ReadNote } from '../note/read.js';
import { Link } from '../ui/link.js';
import { Button, Dialog, Pager, Pill, Quiet, Shown } from '../ui/parts.js';

interface Copy { id: string; title: string; path: string; types: string[]; words: number; modified_at: string; inlink_count: number; outlink_count: number; body_hash: string }
interface CopyGroup { kind: 'exact' | 'near'; similarity: number; notes: Copy[] }

function Side({ id }: { id: string }) {
  const note = useNote({ node_id: id });
  return <div className="wa-side-by"><Shown read={note}>{(data) => <><strong>{data.title}</strong><ReadNote text={data.body ?? ''} path={data.file_path} onOpen={openNote} /></>}</Shown></div>;
}

function Compare({ a, b, onClose }: { a: Copy; b: Copy; onClose: () => void }) {
  return <Dialog title="Side by side" wide onClose={onClose}><div className="wa-compare"><Side id={a.id} /><Side id={b.id} /></div></Dialog>;
}

function Copies({ group, onKeep, onMerge }: { group: CopyGroup; onKeep: () => void; onMerge: (gone: Copy, kept: Copy) => void }) {
  // The Engine lists the one most linked to, then the longest, first: the likeliest to keep.
  const [keep, setKeep] = useState(group.notes[0]!.id);
  const [comparing, setComparing] = useState<Copy | null>(null);
  const kept = group.notes.find((note) => note.id === keep) ?? group.notes[0]!;
  return (
    <article className="wa-card">
      <header className="wa-card-head"><Pill tone={group.kind === 'exact' ? 'blocked' : 'progress'}>{group.kind === 'exact' ? 'Same text' : `${Math.round(group.similarity * 100)}% alike`}</Pill><span className="wa-spring" /><Button onClick={onKeep}>Not the same</Button></header>
      {group.notes.map((note) => (
        <div key={note.id} className="wa-row"><input type="radio" name={`keep:${group.notes[0]!.id}`} aria-label={`Keep ${note.title}`} checked={note.id === kept.id} onChange={() => setKeep(note.id)} />
          <div className="wa-row-text"><div><Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title}</Link>{note.id === kept.id && <span className="wa-faint"> · keep this one</span>}</div><div className="wa-note">{note.types.join(', ') || 'no type'} · {counted(note.words, 'word')} · {counted(note.inlink_count, 'link')} to it · edited {dayText(note.modified_at)} · {note.path}</div></div>
          {note.id !== kept.id && <div className="wa-row-actions"><Button onClick={() => setComparing(note)}>Compare</Button><Button look="outline" icon="merge" onClick={() => onMerge(note, kept)}>Fold in…</Button></div>}</div>
      ))}
      {comparing && <Compare a={kept} b={comparing} onClose={() => setComparing(null)} />}
    </article>
  );
}

const PAGE = 25;

/** Notes held twice: the same text, or nearly. */
export function CopiesOfNotes() {
  const [offset, setOffset] = useState(0);
  const read = useTool<{ scope: { left_out_types: string[]; near_incomplete: boolean }; total_groups: number; groups: CopyGroup[] }>(engine, 'find-duplicate-nodes', { limit: PAGE, offset });
  const { map: { vault } } = useVault();
  const kept = useKept('notes-kept-apart');
  // Held here, not in the group: a merge takes its group off the list, and its result has the undo.
  const [merging, setMerging] = useState<{ gone: Copy; kept: Copy } | null>(null);
  const keyOf = (group: CopyGroup): string => group.notes.map((note) => note.id).sort().join('-');
  return (
    <>
    <Shown read={read} empty={(data) => data.total_groups === 0 && 'No two notes hold the same text, or nearly the same.'}>{(data) => {
      const groups = data.groups.filter((group) => !kept.has(keyOf(group)));
      return (
        <div className="wa-stack">
          <p className="wa-dim">{counted(data.total_groups, 'group')} of notes hold the same or nearly the same text. Folding one into another keeps every link; one undo brings both back.{data.scope.near_incomplete && ' The vault is too large to find every near copy.'}</p>
          {groups.length === 0 && <Quiet>You have been through all of these.</Quiet>}
          {groups.map((group) => <Copies key={keyOf(group)} group={group} onKeep={() => kept.keep(keyOf(group))} onMerge={(gone, stays) => setMerging({ gone, kept: stays })} />)}
          <Pager offset={offset} page={PAGE} total={data.total_groups} onChange={setOffset} />
        </div>
      );
    }}</Shown>
    {merging && <MergeInto gone={merging.gone} kept={merging.kept} project={vault.projectType !== null && merging.gone.types.includes(vault.projectType)} onClose={() => setMerging(null)} onOpenKept={() => openNote({ nodeId: merging.kept.id })} />}
    </>
  );
}
