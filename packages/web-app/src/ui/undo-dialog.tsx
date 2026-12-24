import { useState } from 'react';
import { noteTitle } from '../lib/format.js';
import { useUndoQuestion, type UndoConflict, type UndoQuestion } from '../lib/undo.js';
import { Button, Dialog } from './parts.js';

const REASONS: Record<UndoConflict['reason'], string> = {
  modified_after_operation: 'Changed since. Undoing replaces the newer version.',
  superseded_by_later_op: 'Changed again since. Undoing replaces the later change too.',
  path_occupied: 'Another node is now in its place. Move or rename that one first.',
};

function Question({ question }: { question: UndoQuestion }) {
  const { notes, hasMore, warning, answer } = question;
  const [putBack, setPutBack] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string): void => setPutBack((was) => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  return (
    <Dialog title={warning ? 'Undo this change?' : notes.length === 1 ? 'This node has changed since' : 'Some nodes have changed since'} onClose={() => answer(null)}>
      <div className="wa-form">
        {warning && <p>{warning}</p>}
        {notes.length > 0 && <p>{hasMore ? 'The rest will be undone. ' : ''}{notes.length === 1 ? 'Select it to undo it anyway.' : 'Select the ones to undo anyway.'}</p>}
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
