import { useEffect, useState } from 'react';
import type { PreviewRef } from '@vault/viz-ui';
import { chips } from '../lib/chips.js';
import { setCurrentNote } from '../lib/current-note.js';
import { useTool } from '../lib/data.js';
import { href } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { noteHref } from '../lib/vault.js';
import { Icon } from '../ui/icon.js';
import { Button, ButtonLink, Loading, Section, Trouble } from '../ui/parts.js';
import { DeleteNote, RenameNote } from './dialogs.js';
import { useNote, type FullNote } from './note.js';
import { Links } from './links.js';
import { Kinds, Memories, Properties, type OpenRef } from './panels.js';

interface Validation { valid: boolean; issues?: Array<{ field?: string; code?: string; message?: string }> }

/** What the note's kinds ask for that it doesn't meet. Quiet when it passes. */
export function Validity({ note }: { note: FullNote }) {
  const check = useTool<Validation>(engine, 'validate-node', { node_id: note.id });
  const issues = check.data?.issues ?? [];
  if (!check.data || check.data.valid || issues.length === 0) return null;
  return <>{issues.slice(0, 5).map((issue, i) => (
    <div key={i} className="wa-strip"><Icon name="alert" size={14} /><span>{issue.field && <b>{issue.field}: </b>}{issue.message ?? issue.code}</span></div>
  ))}</>;
}

/** One note beside a view: its fields to change, what it is linked to, and the way to the whole note. */
export function NotePreview({ target, onOpen, onClose }: { target: PreviewRef; onOpen: OpenRef; onClose: () => void }) {
  const asked = chips.opens(target);
  const read = useNote('nodeId' in asked ? { node_id: asked.nodeId } : { title: asked.title });
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const note = read.data;
  useEffect(() => {
    if (!note) return;
    // "This note" for Boards, which can show the boards linked to it.
    setCurrentNote({ id: note.id, title: note.title ?? note.file_path, path: note.file_path });
    // Opened by its name: from here on by its id, which a rename doesn't change.
    if (!('nodeId' in target)) onOpen({ nodeId: note.id });
  }, [note, target, onOpen]);
  return (
    <aside className="is-side is-over wa-preview" aria-label="Node">
      <div className="wa-bar"><strong className="wa-spring">{note?.title ?? ('title' in target ? target.title : 'Node')}</strong><Button icon="refresh" label="Reload" onClick={read.reload} /><Button icon="close" label="Close" onClick={onClose} /></div>
      {read.error && <Trouble retry={read.reload}>{read.error}</Trouble>}
      {read.loading && <Loading />}
      {note && (
        <div className="wa-preview-body">
          <div className="wa-bar"><Kinds note={note} /><span className="wa-spring" /><span className="wa-note wa-mono">{note.file_path}</span></div>
          <Validity note={note} />
          <Section title="Fields"><Properties note={note} reload={read.reload} onOpen={onOpen} /></Section>
          <Links note={note} onOpen={onOpen} />
          <Memories note={note} />
        </div>
      )}
      {note && (
        <div className="wa-bar is-foot">
          <ButtonLink to={noteHref({ nodeId: note.id })} icon="file" look="outline">Open node</ButtonLink>
          <Button icon="pencil" onClick={() => setDialog('rename')}>Rename…</Button>
          <ButtonLink to={href('chat', { about: note.id })} icon="chat">Ask</ButtonLink>
          <span className="wa-spring" /><Button icon="trash" look="danger" onClick={() => setDialog('delete')}>Delete…</Button>
        </div>
      )}
      {note && dialog === 'rename' && <RenameNote note={note} onClose={() => setDialog(null)} />}
      {note && dialog === 'delete' && <DeleteNote note={note} onClose={() => setDialog(null)} onDeleted={onClose} />}
    </aside>
  );
}
