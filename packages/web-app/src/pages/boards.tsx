import { useMemo, useState } from 'react';
import { makeBoardClient } from '@vault/board-core';
import { Boards, BoardSync } from '@vault/client-core/boards';
import type { PreviewRef } from '@vault/viz-ui';
import { NotePreview } from '../note/preview.js';
import { currentNoteScope, useCurrentNote } from '../lib/current-note.js';
import { useInterpret } from '../lib/interpret.js';
import { href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import { useBoardPicker } from '../ui/board-picker.js';
import { ButtonLink } from '../ui/parts.js';

/** One per page load, so a view pinned from chat lands in the board on screen. */
export const boardSync = new BoardSync();

export default function BoardsPage() {
  const place = usePlace();
  const note = useCurrentNote();
  const ofNote = note !== null && place.query.get('of') === 'note';
  const asked = place.parts[1];
  const client = useMemo(() => makeBoardClient(engine.call), []);
  const interpret = useInterpret();
  const { choose, dialog } = useBoardPicker();
  const [preview, setPreview] = useState<PreviewRef | null>(null);
  // Asked for before the pane mounts, which is when it picks its board.
  const [shown, setShown] = useState<string | undefined>();
  if (asked !== shown) { setShown(asked); if (asked) boardSync.show(asked); }
  return (
    <div className="wa-page is-full">
      <header className="wa-head">
        <h1>Boards</h1><span className="wa-dim">{ofNote ? `Linked to ${note.title}` : 'Saved views that stay live'}</span><span className="wa-spring" />
        {note && <div className="wa-tabs" role="group" aria-label="Which boards">
          <ButtonLink to={href('boards')} look={ofNote ? 'ghost' : 'outline'}>All boards</ButtonLink>
          <ButtonLink to={href('boards', { of: 'note' })} look={ofNote ? 'outline' : 'ghost'} icon="link">On {note.title}</ButtonLink>
        </div>}
      </header>
      <div className="wa-split">
        <div className="is-body wa-boards">
          <Boards key={ofNote ? 'note' : 'all'} client={client} {...(ofNote ? { docScope: currentNoteScope } : {})} chooseBoard={choose} {...(interpret ? { interpret } : {})}
            boardSync={boardSync} onOpenPreview={setPreview} notify={sayTrouble} />
        </div>
        {preview && <NotePreview key={JSON.stringify(preview)} target={preview} onOpen={setPreview} onClose={() => setPreview(null)} />}
      </div>
      {dialog}
    </div>
  );
}
