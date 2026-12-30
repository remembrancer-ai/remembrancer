import { useEffect, useState } from 'react';
import { dataChanged, useAction, useTool } from '../lib/data.js';
import { counted, dayText } from '../lib/format.js';
import { carryOverKept } from '../lib/kept.js';
import { engine } from '../lib/server.js';
import { noteHref, openNote, useVault } from '../lib/vault.js';
import { MergeInto } from '../note/merge.js';
import { useNote } from '../note/note.js';
import { ReadNote } from '../note/read.js';
import { Link } from '../ui/link.js';
import { Button, Dialog, Pager, Pill, Shown, Trouble } from '../ui/parts.js';

interface Copy { id: string; title: string; path: string; types: string[]; words: number; modified_at: string; inlink_count: number; outlink_count: number; body_hash: string }
interface CopyGroup { kind: 'exact' | 'near'; similarity: number; notes: Copy[] }

function Side({ id }: { id: string }) {
  const note = useNote({ node_id: id });
  return <div className="wa-side-by"><Shown read={note}>{(data) => <><strong>{data.title}</strong><ReadNote text={data.body ?? ''} path={data.file_path} onOpen={openNote} /></>}</Shown></div>;
}

function Compare({ a, b, onClose }: { a: Copy; b: Copy; onClose: () => void }) {
  return <Dialog title="Compare" wide onClose={onClose}><div className="wa-compare"><Side id={a.id} /><Side id={b.id} /></div></Dialog>;
}

function Copies({ group, marked, onMerge }: { group: CopyGroup; marked: boolean; onMerge: (gone: Copy, kept: Copy) => void }) {
  // The Engine lists the one most linked to, then the longest, first: the likeliest to keep.
  const [keep, setKeep] = useState(group.notes[0]!.id);
  const [comparing, setComparing] = useState<Copy | null>(null);
  const kept = group.notes.find((note) => note.id === keep) ?? group.notes[0]!;
  const { busy, error, run } = useAction();
  /** The Engine keeps it, so the clean-up report, chats and other browsers leave the group out too. */
  const mark = (): void => void run(async () => {
    await engine.run('mark-not-duplicates', { node_ids: group.notes.map((note) => note.id), ...(marked ? { undo: true } : {}) });
    dataChanged();
  });
  return (
    <article className="wa-card">
      <header className="wa-card-head"><Pill tone={group.kind === 'exact' ? 'blocked' : 'progress'}>{group.kind === 'exact' ? 'Same text' : `${Math.round(group.similarity * 100)}% alike`}</Pill><span className="wa-spring" /><Button disabled={busy} onClick={mark}>{marked ? 'List as duplicates again' : 'Not duplicates'}</Button></header>
      {error && <Trouble>{error}</Trouble>}
      {group.notes.map((note) => (
        <div key={note.id} className="wa-row"><input type="radio" name={`keep:${group.notes[0]!.id}`} aria-label={`Keep ${note.title}`} checked={note.id === kept.id} onChange={() => setKeep(note.id)} />
          <div className="wa-row-text"><div><Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title}</Link>{note.id === kept.id && <span className="wa-faint"> · keep this one</span>}</div><div className="wa-note">{note.types.join(', ') || 'no type'} · {counted(note.words, 'word')} · {counted(note.inlink_count, 'link')} to it · edited {dayText(note.modified_at)} · {note.path}</div></div>
          {note.id !== kept.id && <div className="wa-row-actions"><Button onClick={() => setComparing(note)}>Compare</Button><Button look="outline" icon="merge" onClick={() => onMerge(note, kept)}>Merge…</Button></div>}</div>
      ))}
      {comparing && <Compare a={kept} b={comparing} onClose={() => setComparing(null)} />}
    </article>
  );
}

const PAGE = 25;

interface Found { scope: { left_out_types: string[]; near_incomplete: boolean }; total_groups: number; marked_groups: number; groups: CopyGroup[] }

/** Notes held twice: the same text, or nearly. */
export function CopiesOfNotes() {
  const [offset, setOffset] = useState(0);
  /** The groups said not to be duplicates, instead of the ones to look at. */
  const [marked, setMarked] = useState(false);
  const read = useTool<Found>(engine, 'find-duplicate-nodes', { limit: PAGE, offset, ...(marked ? { marked } : {}) });
  const { map: { vault } } = useVault();
  // Held here, not in the group: a merge takes its group off the list, and its result has the undo.
  const [merging, setMerging] = useState<{ gone: Copy; kept: Copy } | null>(null);
  useEffect(() => { void carryOverKept(); }, []);
  // The last group of the last page was merged or marked: the page before it is the last one now.
  const total = read.data?.total_groups;
  useEffect(() => { if (total !== undefined && offset > 0 && offset >= total) setOffset(Math.max(0, Math.ceil(total / PAGE) - 1) * PAGE); }, [total, offset]);
  const show = (next: boolean): void => { setMarked(next); setOffset(0); };
  return (
    <>
    <Shown read={read}>{(data) => (
      <div className="wa-stack">
        <div className="wa-bar"><p className="wa-dim">{marked
          ? `${counted(data.total_groups, 'group')} you marked as not duplicates. A group is listed as duplicates again when another node joins it.`
          : data.total_groups === 0 ? 'No nodes with the same or nearly the same text.'
            : <>{counted(data.total_groups, 'group')} of nodes with the same or nearly the same text. Merging keeps every link and can be undone.{data.scope.near_incomplete && ' The vault is too large to find every near copy.'}</>}</p><span className="wa-spring" />
          {(marked || data.marked_groups > 0) && <Button pressed={marked} onClick={() => show(!marked)}>Marked as not duplicates: {data.marked_groups}</Button>}</div>
        {data.groups.map((group) => <Copies key={`${marked}:${group.notes.map((note) => note.id).sort().join()}`} group={group} marked={marked} onMerge={(gone, stays) => setMerging({ gone, kept: stays })} />)}
        <Pager offset={offset} page={PAGE} total={data.total_groups} onChange={setOffset} />
      </div>
    )}</Shown>
    {merging && <MergeInto gone={merging.gone} kept={merging.kept} project={vault.projectType !== null && merging.gone.types.includes(vault.projectType)} onClose={() => setMerging(null)} onOpenKept={() => openNote({ nodeId: merging.kept.id })} />}
    </>
  );
}
