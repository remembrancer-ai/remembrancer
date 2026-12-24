import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MayDo } from '../src/chat/may-do.js';
import { currentPermissions, setPermission } from '../src/lib/chat.js';

beforeEach(() => { setPermission('changes', 'ask'); setPermission('curator', 'ask'); setPermission('web', 'on'); });
afterEach(cleanup);

const button = () => screen.getByRole('button');

it('is one button that says how things stand, and opens to change them', () => {
  const { container } = render(<MayDo curator />);
  expect(button().textContent).toBe('Asks before changing anything');
  expect(container.textContent).toContain('Asks before paid work. Can use the web. Can always read your vault.');
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.click(button());
  expect(screen.getAllByRole('combobox')).toHaveLength(3);
  fireEvent.change(screen.getByLabelText('Changing the vault'), { target: { value: 'on' } });
  fireEvent.change(screen.getByLabelText('Starting paid work'), { target: { value: 'off' } });
  expect(currentPermissions()).toEqual({ changes: 'on', curator: 'off', web: 'on' });
  expect(button().textContent).toBe('Makes changes without asking');
  expect(container.textContent).toContain('Can’t start paid work. Can use the web.');
});

it('says nothing of paid work without a Curator to do it', () => {
  const { container } = render(<MayDo curator={false} />);
  expect(container.textContent).not.toContain('paid');
  fireEvent.click(button());
  expect(screen.getAllByRole('combobox')).toHaveLength(2);
});
