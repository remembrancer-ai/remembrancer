import { Icon } from '../Icon.js';
import { AddContextPicker } from './AddContextPicker.js';
import type { NodeCandidate } from '../node-candidate.js';

export interface ContextChips {
  doc: boolean;
  board: boolean;
  nodes: Array<{ id: string; title: string; type: string }>;
  /** Persisted board-context choice (shared client_state): undefined = none yet, null = explicit off, string = that board. */
  activeBoardId?: string | null;
}

export interface ContextChipsBarProps {
  docPath: string | null;
  chips: ContextChips;
  /** The boards to choose from: the doc's linked boards (most-recent first), and the one the chat reads if it
   *  is another's. With none, there is nothing to choose and no dropdown. */
  boards: Array<{ id: string; name: string }>;
  /** The resolved effective board id (via pickEffectiveBoard), or undefined when off. */
  activeBoardId: string | undefined;
  adding: boolean;
  searchNodes: (query: string) => Promise<NodeCandidate[]>;
  onToggleDoc: () => void;
  /** Pick a board (id) or null for "No board". */
  onSelectBoard: (id: string | null) => void;
  onRemoveNode: (id: string) => void;
  onAddClick: () => void;
  onAddPick: (c: NodeCandidate) => void;
  onAddClose: () => void;
}

export function ContextChipsBar({ docPath, chips, boards, activeBoardId, adding, searchNodes, onToggleDoc, onSelectBoard, onRemoveNode, onAddClick, onAddPick, onAddClose }: ContextChipsBarProps) {
  // Basename without .md, so it is unambiguous which document the chat reads.
  const docName = docPath ? (docPath.split('/').pop() ?? docPath).replace(/\.md$/, '') : null;
  return (
    <div className="ctx-bar-wrap">
      <div className="ctx-bar">
        {docName !== null && (chips.doc ? (
          <span className="ctx-item ctx-doc" title={`The chat reads ${docName}`}><Icon name="doc" /><span className="ctx-name">{docName}</span>
            <button type="button" className="ctx-btn" aria-label={`Stop sharing ${docName} with the chat`} title="Stop sharing this node with the chat" onClick={onToggleDoc}><Icon name="close" /></button></span>
        ) : (
          <button type="button" className="ctx-item ctx-doc is-off" title="The chat doesn’t read this node" onClick={onToggleDoc}><Icon name="doc" /><span className="ctx-name">Share {docName}</span></button>
        ))}
        {boards.length > 0 && (
          <select className="ctx-board" aria-label="Board the chat reads" title="Board the chat reads" value={activeBoardId ?? ''} onChange={(e) => onSelectBoard(e.target.value || null)}>
            <option value="">No board</option>
            {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {chips.nodes.map((n) => (
          <span key={n.id} className="ctx-item" title={n.type || 'node'}><span className="ctx-name">{n.title}</span>
            <button type="button" className="ctx-btn" aria-label={`Take ${n.title} out of this chat`} title="Take this node out of the chat" onClick={() => onRemoveNode(n.id)}><Icon name="close" /></button></span>
        ))}
        <button type="button" className="ctx-btn ctx-add" aria-label="Add a node" title="Add a node for this chat to read" onClick={onAddClick}><Icon name="plus" />{docName === null && chips.nodes.length === 0 && <span>Add a node</span>}</button>
      </div>
      {adding && <AddContextPicker searchNodes={searchNodes} onPick={onAddPick} onClose={onAddClose} />}
    </div>
  );
}
