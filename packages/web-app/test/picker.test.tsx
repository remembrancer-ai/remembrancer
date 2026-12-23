import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { engine } from '../src/lib/server.js';
import { NotePicker } from '../src/ui/note-picker.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('never offers what a picker without its kinds found', async () => {
  const note = { id: 'n1', title: 'Weekly sync', file_path: 'Weekly sync.md', types: ['meeting'] };
  vi.spyOn(engine, 'run').mockImplementation(async () => ({ data: { nodes: [note], total: 1 } as never, warnings: [] }));
  const first = render(<NotePicker title="Go to" placeholder="A note" onPick={() => {}} onClose={() => {}} />);
  expect(await screen.findByText('Weekly sync')).toBeTruthy();
  first.unmount();
  // The next answer never comes: what shows is only what is kept for this picker.
  vi.spyOn(engine, 'run').mockImplementation(() => new Promise(() => {}));
  render(<NotePicker title="Who?" placeholder="A person" kinds={['person']} onPick={() => {}} onClose={() => {}} />);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  expect(screen.queryByText('Weekly sync')).toBeNull();
});
