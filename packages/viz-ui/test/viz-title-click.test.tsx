// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VizClientProvider, type TitleClick } from '../src/viz-client-context.js';
import { VizTable } from '../src/VizTable.js';
import type { VizCellEditAPI } from '../src/use-viz-cell-edit.js';

afterEach(cleanup);

const row = { id: 'n1', title: 'Plan', file_path: 'Plan.md', types: ['task'], fields: {}, version: 1 };

function table(titleClick?: TitleClick) {
  const beginEdit = vi.fn();
  const open = vi.fn();
  const edit = {
    editing: null, pending: null, busy: false, cellError: null, beginEdit, cancelEdit: vi.fn(), submitEdit: vi.fn(), confirmPending: vi.fn(),
    cellValue: () => undefined, titleValue: () => 'Plan', cellTitle: () => 'Plan', isFlashing: () => false, isStale: () => false, clearStale: vi.fn(),
  } as unknown as VizCellEditAPI;
  render(
    <VizClientProvider client={{} as never} {...(titleClick ? { titleClick } : {})}>
      <VizTable rows={[row]} displayFields={[]} edit={edit} editable onOpenPreview={open} />
    </VizClientProvider>,
  );
  return { beginEdit, open };
}

it('renames on a click by default, and opens with Ctrl', () => {
  const { beginEdit, open } = table();
  fireEvent.click(screen.getByText('Plan'));
  expect(open).not.toHaveBeenCalled();
  expect(beginEdit).toHaveBeenCalled();
  fireEvent.click(screen.getByText('Plan'), { ctrlKey: true });
  expect(open).toHaveBeenCalledWith({ nodeId: 'n1' });
});

it('opens on a click in a host that asks for it', () => {
  const { beginEdit, open } = table('open');
  fireEvent.click(screen.getByText('Plan'));
  expect(open).toHaveBeenCalledWith({ nodeId: 'n1' });
  expect(beginEdit).not.toHaveBeenCalled();
});
