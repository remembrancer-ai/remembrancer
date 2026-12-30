import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, fireEvent, screen, cleanup } from '@testing-library/react';
import { ConversationSwitcher } from '../src/conversation/ConversationSwitcher.js';
import { choose, optionsOf } from './choose.js';

const LIST = [
  { id: 'c1', title: 'First chat', archived: 0 },
  { id: 'c2', title: '', archived: 1 },
];

function setup(over: Record<string, unknown> = {}) {
  const props = {
    list: LIST, currentId: 'c1', showArchived: false, followActive: true, archived: false,
    onSelect: vi.fn(), onNew: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(),
    onToggleArchived: vi.fn(), onOpenNoteConversation: vi.fn(), onToggleFollow: vi.fn(),
    onUnarchive: vi.fn(), onAttachToNote: vi.fn(),
    ...over,
  };
  render(<ConversationSwitcher {...(props as never)} />);
  return props;
}

describe('ConversationSwitcher', () => {
  afterEach(() => cleanup());

  it('lists conversations; blank titles render as "New chat"; archived rows are marked', () => {
    setup();
    expect(optionsOf(screen.getByLabelText('Chats')).map((o) => o.text)).toEqual(['First chat', 'New chat (archived)']);
  });

  it('unknown currentId keeps a selectable "New chat" option', () => {
    setup({ currentId: 'fresh-uuid' });
    expect((screen.getByLabelText('Chats') as HTMLButtonElement).value).toBe('fresh-uuid');
  });

  it('selecting fires onSelect(id)', () => {
    const p = setup();
    choose(screen.getByLabelText('Chats'), 'c2');
    expect(p.onSelect).toHaveBeenCalledWith('c2');
  });

  it('a chat in use can be put in the archive, not brought back from it', () => {
    setup();
    fireEvent.click(screen.getByLabelText('More'));
    expect(screen.getByText(/Archive and start a new chat/)).toBeTruthy();
    expect(screen.queryByText(/Unarchive/)).toBeNull();
  });

  it('active conversation archived → Unarchive + Attach shown, Archive hidden', () => {
    const p = setup({ archived: true });
    fireEvent.click(screen.getByLabelText('More'));
    expect(screen.queryByText(/Archive and start a new chat/)).toBeNull();
    fireEvent.click(screen.getByText(/Unarchive/));
    expect(p.onUnarchive).toHaveBeenCalled();
  });

  it('Attach to this node fires onAttachToNote when archived', () => {
    const p = setup({ archived: true });
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText(/Attach to this node/));
    expect(p.onAttachToNote).toHaveBeenCalled();
  });

  it('Archive and start a new chat fires onArchive when not archived', () => {
    const p = setup();
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText(/Archive and start a new chat/));
    expect(p.onArchive).toHaveBeenCalled();
  });

  it('Open the chat of this node fires onOpenNoteConversation', () => {
    const p = setup();
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText(/Open the chat of this node/));
    expect(p.onOpenNoteConversation).toHaveBeenCalled();
  });

  it('the follow switches are in the menu, checked while they are on', () => {
    const p = setup({ followActive: false, followBoard: true, onToggleFollowBoard: vi.fn() });
    fireEvent.click(screen.getByLabelText('More'));
    const chats = screen.getByRole('menuitemcheckbox', { name: 'Change chats with the open node' });
    expect(chats.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('menuitemcheckbox', { name: 'Change boards with the open node' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(chats);
    expect(p.onToggleFollow).toHaveBeenCalled();
  });

  it('offers no board switch without a handler', () => {
    setup();
    fireEvent.click(screen.getByLabelText('More'));
    expect(screen.queryByRole('menuitemcheckbox', { name: /boards/ })).toBeNull();
  });

  it('new has its own button; delete and archived chats are in the menu', () => {
    const p = setup();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(p.onNew).toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText('Delete'));
    expect(p.onDelete).toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByText('Show archived chats'));
    expect(p.onToggleArchived).toHaveBeenCalled();
  });
});
