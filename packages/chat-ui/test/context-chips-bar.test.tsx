import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, fireEvent, screen, waitFor, cleanup } from '@testing-library/react';
import { ContextChipsBar, type ContextChips } from '../src/context/ContextChipsBar.js';

const CHIPS: ContextChips = { doc: true, board: true, nodes: [{ id: 'n1', title: 'Alpha', type: 'note' }] };

function setup(over: Record<string, unknown> = {}) {
  const props = {
    docPath: 'Notes/Doc.md', chips: CHIPS, boards: [{ id: 'b1', name: 'Board 1' }],
    activeBoardId: 'b1', adding: false,
    searchNodes: vi.fn(async () => [{ id: 'n2', title: 'Beta', type: 'note' }]),
    onToggleDoc: vi.fn(), onSelectBoard: vi.fn(), onRemoveNode: vi.fn(),
    onAddClick: vi.fn(), onAddPick: vi.fn(), onAddClose: vi.fn(),
    ...over,
  };
  render(<ContextChipsBar {...(props as never)} />);
  return props;
}

describe('ContextChipsBar', () => {
  afterEach(() => cleanup());

  it('says in one line what the chat reads, each with a way out', () => {
    const p = setup();
    // The node's NAME (basename, no .md), so it is clear what joins the context.
    expect(document.querySelector('.ctx-bar')!.textContent).toBe('DocNo boardBoard 1Alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing Doc with the chat' }));
    expect(p.onToggleDoc).toHaveBeenCalled();
    expect(screen.getByLabelText('Board the chat reads')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a node' })).toBeTruthy();
  });
  it('offers to share a node it does not read', () => {
    const p = setup({ chips: { ...CHIPS, doc: false } });
    fireEvent.click(screen.getByRole('button', { name: 'Share Doc' }));
    expect(p.onToggleDoc).toHaveBeenCalled();
  });
  it('has no board list where the node has no boards', () => {
    setup({ boards: [], activeBoardId: undefined });
    expect(screen.queryByLabelText('Board the chat reads')).toBeNull();
  });
  it('names the board the chat reads when no node is open', () => {
    setup({ docPath: null });
    expect((screen.getByLabelText('Board the chat reads') as HTMLSelectElement).value).toBe('b1');
  });
  it('× removes a node chip', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Take Alpha out of this chat' }));
    expect(p.onRemoveNode).toHaveBeenCalledWith('n1');
  });
  it('empty board select value fires onSelectBoard(null)', () => {
    const p = setup();
    fireEvent.change(screen.getByLabelText('Board the chat reads'), { target: { value: '' } });
    expect(p.onSelectBoard).toHaveBeenCalledWith(null);
  });
  it('adding=true shows the picker and a pick calls onAddPick', async () => {
    const p = setup({ adding: true });
    await waitFor(() => expect(screen.getByText('Beta')).toBeTruthy());
    fireEvent.click(screen.getByText('Beta'));
    expect(p.onAddPick).toHaveBeenCalledWith({ id: 'n2', title: 'Beta', type: 'note' });
  });
  it('without a note open, shows only what was added and the add button', () => {
    setup({ docPath: null, boards: [], activeBoardId: undefined });
    expect(document.querySelector('.ctx-bar')!.textContent).toBe('Alpha');
    expect(screen.queryByLabelText('Board the chat reads')).toBeNull();
    cleanup();
    setup({ docPath: null, boards: [], activeBoardId: undefined, chips: { ...CHIPS, nodes: [] } });
    expect(document.querySelector('.ctx-bar')!.textContent).toBe('Add a node');
  });
});
