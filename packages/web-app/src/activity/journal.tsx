import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { engine } from '../lib/server.js';
import type { NodeRow } from '../lib/types.js';
import { noteHref, openNote } from '../lib/vault.js';
import { useNote } from '../note/note.js';
import { ReadNote } from '../note/read.js';
import { ButtonLink, Shown } from '../ui/parts.js';

const MONTH = /^Curator Journal — (\d{4})-(\d{2})$/;
const monthText = (title: string): string => { const at = MONTH.exec(title); return at ? new Date(Number(at[1]), Number(at[2]) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : title; };

/** The Curator's own account of its nights, one note a month. */
export function Journal() {
  const read = useTool<{ nodes: NodeRow[] }>(engine, 'query-nodes', { title_contains: 'Curator Journal — ', limit: 100 });
  const months = (read.data?.nodes ?? []).filter((note) => MONTH.test(note.title ?? '')).sort((a, b) => b.title!.localeCompare(a.title!));
  const [picked, setPicked] = useState<string | null>(null);
  const id = picked ?? months[0]?.id ?? null;
  const note = useNote(id ? { node_id: id } : null);
  return (
    <Shown read={read} empty={() => months.length === 0 && 'No entry yet. After a night’s work the Curator writes down what it did, unless its journal is off.'}>{() => (
      <>
        <div className="wa-bar"><select className="wa-select" aria-label="Month" value={id ?? ''} onChange={(event) => setPicked(event.target.value)}>{months.map((month) => <option key={month.id} value={month.id}>{monthText(month.title!)}</option>)}</select><span className="wa-spring" />{id && <ButtonLink icon="file" to={noteHref({ nodeId: id })}>Open the note</ButtonLink>}</div>
        <Shown read={note}>{(data) => <div className="wa-note-in"><ReadNote text={data.body ?? ''} path={data.file_path} onOpen={openNote} /></div>}</Shown>
      </>
    )}</Shown>
  );
}
