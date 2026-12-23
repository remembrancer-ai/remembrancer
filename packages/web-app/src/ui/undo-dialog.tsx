import { useState } from 'react';
import { noteTitle } from '../lib/format.js';
import { useUndoQuestion, type UndoConflict, type UndoQuestion } from '../lib/undo.js';
import { Button, Dialog } from './parts.js';

const REASONS: Record<UndoConflict['reason'], string> = {
  modified_after_operation: 'Changed since. Putting it back replaces what it says now.',
  superseded_by_later_op: 'Changed again since. Putting it back replaces the later change too.',
  path_occupied: 'Another note now has its place, so it can’t be put back. Move or rename that one first.',
};

function Question({ question }: { question: UndoQuestion }) {
  const { notes, hasMore, warning, answer } = question;
  const [putBack, setPutBack] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string): void => setPutBack((was) => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  return (
    <Dialog title={warning ? 'Undo this change?' : notes.length === 1 ? 'This note has changed since' : 'Some notes have changed since'} onClose={() => answer(null)}>
      <div className="wa-form">
        {warning && <p>{warning}</p>}
        {notes.length > 0 && <p>{hasMore ? 'The rest will be undone. ' : ''}{notes.length === 1 ? 'Tick it to put it back anyway.' : 'Tick the ones to put back anyway.'}</p>}
        {notes.map((note) => (
          <label key={note.node_id} className="wa-check">
            <input type="checkbox" checked={putBack.has(note.node_id)} disabled={note.reason === 'path_occupied'} onChange={() => toggle(note.node_id)} />
            <span><strong>{noteTitle(note.file_path)}</strong><small className="wa-dim">{REASONS[note.reason]}</small></span>
          </label>
        ))}
        <div className="wa-actions"><Button onClick={() => answer(null)}>Cancel</Button>
          <Button look="primary" disabled={!hasMore && putBack.size === 0} onClick={() => answer(putBack)}>Undo</Button></div>
      </div>
    </Dialog>
  );
}

/** Asks about the notes an undo can't put back without losing something. */
export function UndoDialog() {
  const question = useUndoQuestion();
  return question && <Question key={`${question.warning}${question.notes.map((note) => note.node_id).join()}`} question={question} />;
}
