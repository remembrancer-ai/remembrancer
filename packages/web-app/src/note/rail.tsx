import { useEffect, useRef, useState } from 'react';
import { useTool } from '../lib/data.js';
import { ago, changeText, timeText } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import type { UndoOperation } from '../lib/types.js';
import { undoPast } from '../lib/undo.js';
import { Button, Row, Section, Shown } from '../ui/parts.js';
import type { FullNote } from './note.js';
import type { Heading } from './outline.js';
import { NewMemory } from '../memory/dialogs.js';
import { WikiPanel } from '../wiki/panel.js';
import { Links, Memories, type OpenRef } from './panels.js';

function Outline({ headings, onShow }: { headings: Heading[]; onShow: (heading: Heading, index: number) => void }) {
  if (headings.length === 0) return null;
  const top = Math.min(...headings.map((heading) => heading.level));
  return (
    <Section title="Outline">
      <div className="wa-outline">{headings.map((heading, i) => <button key={`${heading.line}`} type="button" className="wa-leaf" style={{ paddingLeft: 12 + (heading.level - top) * 14 }} onClick={() => onShow(heading, i)}>{heading.text}</button>)}</div>
    </Section>
  );
}

const SHOWN = 5;

/** What changed this note through the Engine, newest first, each with its undo. */
function History({ note }: { note: FullNote }) {
  const [all, setAll] = useState(false);
  const read = useTool<{ operations: UndoOperation[]; truncated: boolean }>(engine, 'list-undo-history', { node_id: note.id, status: 'all', limit: all ? 100 : SHOWN });
  // The text saves itself without a word to the rest of the page, so the note's version says when there is more.
  const { reload } = read;
  const seen = useRef(note.version);
  useEffect(() => { if (seen.current !== note.version) { seen.current = note.version; reload(); } }, [note.version, reload]);
  return (
    <Section title="History" actions={(all || read.data?.truncated) && <Button onClick={() => setAll(!all)}>{all ? 'Fewer' : 'All'}</Button>}>
      <Shown read={read} empty={(data) => data.operations.length === 0 && 'No changes through Remembrancer in the last day. Edits made in the file itself are not listed.'}>{(data) => (
        <>{data.operations.map((operation) => (
          <Row key={operation.operation_id} title={operation.description.startsWith('edit session') ? 'Text edited' : changeText(operation.description, operation.source_tool)}
            note={<span title={timeText(operation.timestamp)}>{ago(operation.timestamp)}{operation.node_count > 1 ? ` · with ${operation.node_count - 1} more` : ''}</span>}>
            {operation.status === 'active' ? <Button icon="undo" onClick={() => { undoPast([operation]).catch(sayTrouble); }}>Undo</Button> : <span className="wa-dim">{operation.status === 'undone' ? 'Undone' : 'Expired'}</span>}
          </Row>
        ))}</>
      )}</Shown>
    </Section>
  );
}

/** Beside the note: where it stands in the vault. */
export function NoteRail({ note, headings, onShowHeading, onOpen }: { note: FullNote; headings: Heading[]; onShowHeading: (heading: Heading, index: number) => void; onOpen: OpenRef }) {
  const [adding, setAdding] = useState(false);
  return (
    <aside className="is-side wa-rail" aria-label="About this note">
      <Outline headings={headings} onShow={onShowHeading} />
      <Links note={note} onOpen={onOpen} />
      <Memories note={note} actions={<Button icon="plus" onClick={() => setAdding(true)}>Add</Button>} />
      <WikiPanel note={note} onOpen={onOpen} />
      <History note={note} />
      {adding && <NewMemory from={note} onClose={() => setAdding(false)} />}
    </aside>
  );
}
