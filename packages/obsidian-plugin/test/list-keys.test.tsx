import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { App } from 'obsidian';
import { Select } from '@vault/chat-ui/select';
import { giveOpenListsTheirKeys } from '../src/list-keys.js';

it('an open list stands in front of the dialog for keys, and gives the place back', () => {
  const scopes: unknown[] = ['the dialog'];
  giveOpenListsTheirKeys({ keymap: { pushScope: (scope: unknown) => scopes.push(scope), popScope: (scope: unknown) => { scopes.splice(scopes.indexOf(scope), 1); } } } as unknown as App);
  render(<Select label="Status" value="open" options={[{ value: 'open', label: 'open' }]} onChange={vi.fn()} />);
  const box = screen.getByRole('combobox', { name: 'Status' });
  fireEvent.click(box);
  expect(scopes).toHaveLength(2);
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(scopes).toEqual(['the dialog']);
});
