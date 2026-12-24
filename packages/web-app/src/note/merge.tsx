import { useMemo, useState } from 'react';
import { mergeClient, MergeNotes } from '@vault/client-core/merge';
import { dataChanged } from '../lib/data.js';
import { engine } from '../lib/server.js';
import type { NodeRow } from '../lib/types.js';
import { useVault } from '../lib/vault.js';
import { NotePicker } from '../ui/note-picker.js';
import { Dialog } from '../ui/parts.js';
import type { NoteRef } from './dialogs.js';

/** The merge itself: what would happen, a choice for each field that differs, and its undo. */
export function MergeInto({ gone, kept, project, onClose, onOpenKept }: { gone: NoteRef; kept: NoteRef; project: boolean; onClose: () => void; onOpenKept: () => void }) {
  const [busy, setBusy] = useState(false);
  // Every note is read from the Engine, so nothing shown here can be ahead of what it holds.
  const api = useMemo(() => mergeClient({
    gone: { title: gone.title ?? 'Untitled', id: async () => gone.id }, kept: { title: kept.title ?? 'Untitled', id: async () => kept.id },
    connect: async () => ({ call: engine.call, close: async () => {} }),
  }), [gone.id, gone.title, kept.id, kept.title]);
  return (
    <Dialog title="Merge nodes" onClose={onClose} keep={busy}>
      <div className="wa-form"><MergeNotes api={api} gone={gone.title ?? 'Untitled'} kept={kept.title ?? 'Untitled'} project={project} undoLater="After you close this, you can still undo it from Recent changes on Home, for one day unless you changed how long undo records are kept." onClose={onClose} onOpenKept={onOpenKept}
        onBusy={(now) => { setBusy(now); if (!now) dataChanged(); }} /></div>
    </Dialog>
  );
}

/** "Merge into…": pick the note to keep, then the merge. */
export function MergeNote({ note, onClose, onMerged }: { note: NoteRef & { types: string[] }; onClose: () => void; onMerged: (kept: NoteRef) => void }) {
  const { map: { vault } } = useVault();
  const [kept, setKept] = useState<NodeRow | null>(null);
  if (kept) return <MergeInto gone={note} kept={kept} project={vault.projectType !== null && note.types.includes(vault.projectType)} onClose={onClose} onOpenKept={() => onMerged(kept)} />;
  return <NotePicker title={`Merge “${note.title}” into…`} placeholder="The node to keep" leaveOut={(other) => other.id === note.id || (vault.wikiType !== null && other.types.includes(vault.wikiType))} onPick={setKept} onClose={onClose} />;
}
