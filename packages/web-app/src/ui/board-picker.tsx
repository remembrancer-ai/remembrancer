import { useCallback, useState, type ReactNode } from 'react';
import type { BoardSummary } from '@vault/board-core';
import type { BoardChoice, ChooseBoard } from '@vault/client-core/boards';
import { Icon } from './icon.js';
import { Dialog, Quiet } from './parts.js';

function BoardPicker({ boards, onPick }: { boards: BoardSummary[]; onPick: (choice: BoardChoice | null) => void }) {
  const [query, setQuery] = useState('');
  const wanted = query.trim();
  const found = boards.filter((board) => board.name.toLowerCase().includes(wanted.toLowerCase()));
  const fresh = wanted !== '' && !boards.some((board) => board.name.toLowerCase() === wanted.toLowerCase());
  const first: BoardChoice | null = found[0] ? { kind: 'existing', id: found[0].id, name: found[0].name } : fresh ? { kind: 'new', name: wanted } : null;
  return (
    <Dialog title="Choose a board" onClose={() => onPick(null)}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); if (first) onPick(first); }}>
        <input className="wa-input" autoFocus aria-label="Board name" placeholder="Find a board, or type a name for a new one" value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="wa-choices">
          {found.map((board) => <button key={board.id} type="button" className="wa-menu-item" onClick={() => onPick({ kind: 'existing', id: board.id, name: board.name })}><Icon name="boards" /><span>{board.name}</span></button>)}
          {fresh && <button type="button" className="wa-menu-item" onClick={() => onPick({ kind: 'new', name: wanted })}><Icon name="plus" /><span>Create “{wanted}”</span></button>}
          {boards.length === 0 && !fresh && <Quiet>No boards yet. Type a name to make one.</Quiet>}
        </div>
      </form>
    </Dialog>
  );
}

/** The picker as a question a component can await: `choose(boards)` resolves to the choice, and `dialog` shows it. */
export function useBoardPicker(): { choose: ChooseBoard; dialog: ReactNode } {
  const [asking, setAsking] = useState<{ boards: BoardSummary[]; answer: (choice: BoardChoice | null) => void } | null>(null);
  const choose = useCallback<ChooseBoard>(async (boards) => new Promise<BoardChoice | null>((resolve) => setAsking({ boards, answer: resolve })), []);
  return { choose, dialog: asking && <BoardPicker boards={asking.boards} onPick={(choice) => { setAsking(null); asking.answer(choice); }} /> };
}
