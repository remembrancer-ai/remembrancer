import { useEffect, useState } from 'react';
import { Icon } from '../Icon.js';

/** Minimal conversation row the switcher needs; both surfaces' summary types are structurally assignable. */
export interface ConversationRow {
  id: string;
  title?: string | null;
  archived?: number | boolean;
}

// The pane's header: the chat's title, which opens the list of the others, a New button, and a menu
// with the rest, the two follow switches included.
export function ConversationSwitcher({
  list, currentId, showArchived, followActive, archived = false,
  onSelect, onNew, onArchive, onDelete, onToggleArchived, onOpenNoteConversation, onToggleFollow,
  onUnarchive, onAttachToNote, followBoard = false, onToggleFollowBoard,
}: {
  list: ConversationRow[];
  currentId: string;
  showArchived: boolean;
  followActive: boolean;
  archived?: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onToggleArchived: () => void;
  onOpenNoteConversation: () => void;
  onToggleFollow: () => void;
  onUnarchive?: () => void;
  onAttachToNote?: () => void;
  /** The board the chat reads follows the open node; the switch shows only where there is a handler. */
  followBoard?: boolean;
  onToggleFollowBoard?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const act = (run?: () => void) => () => { setMenuOpen(false); run?.(); };
  const current = list.find((c) => c.id === currentId);

  // Close the ⋯ menu on an outside click (mirrors the board panel's menu).
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement | null)?.closest('.vc-conv-menu, .vc-conv-menu-btn')) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const check = (label: string, on: boolean, run: () => void) => (
    <button type="button" role="menuitemcheckbox" aria-checked={on} onClick={act(run)}><span>{label}</span>{on && <Icon name="check" />}</button>
  );
  return (
    <div className="vc-conv">
      <span className="vc-conv-title">
        <select className="vc-conv-switcher" aria-label="Chats" title="Other chats" value={currentId} onChange={(e) => onSelect(e.target.value)}>
          {/* A brand-new (unsaved) conversation has no row yet — keep the value selectable. */}
          {!current && <option value={currentId}>New chat</option>}
          {list.map((c) => (
            <option key={c.id} value={c.id}>{(c.title || 'New chat') + (c.archived ? ' (archived)' : '')}</option>
          ))}
        </select>
        <Icon name="down" />
      </span>
      <button type="button" className="vc-conv-btn" aria-label="New chat" title="New chat" onClick={onNew}><Icon name="plus" /></button>
      <button type="button" className="vc-conv-btn vc-conv-menu-btn" aria-label="More" title="More" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}><Icon name="more" /></button>
      {menuOpen && (
        <div className="vc-conv-menu" role="menu">
          <button type="button" role="menuitem" onClick={act(onOpenNoteConversation)}>Open the chat of this node</button>
          {archived ? (
            <>
              <button type="button" role="menuitem" onClick={act(onUnarchive)}>Unarchive</button>
              <button type="button" role="menuitem" onClick={act(onAttachToNote)}>Attach to this node</button>
            </>
          ) : (
            <button type="button" role="menuitem" onClick={act(onArchive)}>Archive and start a new chat</button>
          )}
          <button type="button" role="menuitem" onClick={act(onDelete)}>Delete</button>
          <div className="vc-conv-menu-sep" role="separator" />
          {check('Change chats with the open node', followActive, onToggleFollow)}
          {onToggleFollowBoard && check('Change boards with the open node', followBoard, onToggleFollowBoard)}
          {check('Show archived chats', showArchived, onToggleArchived)}
        </div>
      )}
    </div>
  );
}
