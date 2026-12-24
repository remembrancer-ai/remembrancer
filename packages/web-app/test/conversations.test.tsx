import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Conversations } from '../src/pages/chat.js';

afterEach(cleanup);

it('has the switch that keeps the chat on one board while other nodes are opened', () => {
  const onToggleFollowBoard = vi.fn(), none = vi.fn();
  render(<Conversations list={[]} currentId="c1" showArchived={false} archived={false} followActive followBoard onToggleFollowBoard={onToggleFollowBoard} onToggleFollow={none}
    onSelect={none} onNew={none} onArchive={none} onUnarchive={none} onAttachToNote={none} onDelete={none} onToggleArchived={none} onOpenNoteConversation={none} />);
  fireEvent.click(screen.getByRole('button', { name: 'This conversation and the list' }));
  const item = screen.getByRole('menuitemradio', { name: 'Change boards with the open node' });
  expect(item.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(item);
  expect(onToggleFollowBoard).toHaveBeenCalledOnce();
});
