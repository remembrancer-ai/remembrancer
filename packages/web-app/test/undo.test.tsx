import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { allNodes } from '../src/lib/data.js';
import { engine } from '../src/lib/server.js';
import { madeWarning, undoOperations } from '../src/lib/undo.js';
import { UndoDialog } from '../src/ui/undo-dialog.js';

type Args = Record<string, unknown>;
let sent: Args[];
let previewed: unknown[];
let live: unknown[];

const conflict = (id: string, reason = 'modified_after_operation') => ({ operation_id: 'op', node_id: id, file_path: `Notes/${id}.md`, reason });

// jsdom has the element without its methods.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };

beforeEach(() => {
  sent = []; previewed = []; live = [];
  vi.spyOn(engine, 'run').mockImplementation(async (_name: string, args: object = {}) => {
    sent.push(args as Args);
    return { data: { operations: [{ operation_id: 'op', node_count: 2, schema_count: 0, global_field_count: 0 }], conflicts: (args as Args).dry_run ? previewed : live } as never, warnings: [] };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('undoes at once when nothing is in the way', async () => {
  expect(await undoOperations(['op'])).toBe(true);
  expect(sent).toEqual([{ operation_ids: ['op'], dry_run: true }, { operation_ids: ['op'], dry_run: false }]);
});

it('asks about each note that changed since, and undoes with the answers', async () => {
  previewed = live = [conflict('Kept'), conflict('Back'), conflict('Back', 'superseded_by_later_op')];
  render(<UndoDialog />);
  const undone = undoOperations(['op']);
  fireEvent.click(await screen.findByRole('checkbox', { name: /Back/ }));
  expect(sent).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await undone).toBe(true);
  expect(sent[1]).toEqual({ operation_ids: ['op'], dry_run: false, resolve_conflicts: [{ node_id: 'Kept', action: 'skip' }, { node_id: 'Back', action: 'revert' }] });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('leaves the operation undoable when it is called off, or when nothing would be put back', async () => {
  previewed = [conflict('One'), conflict('Taken', 'path_occupied')];
  render(<UndoDialog />);
  const undone = undoOperations(['op']);
  expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: /Taken/ })).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Undo' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(await undone).toBe(false);
  expect(sent).toHaveLength(1);
});

it('asks before an undo that takes notes away, however many changes it covers', () => {
  const made = (source_tool: string, description = source_tool) => ({ source_tool, description });
  expect(madeWarning([made('update-node'), made('batch-mutate', 'batch-mutate: 3 ops (3 update)')])).toBeUndefined();
  expect(madeWarning([made('materialize-transcript')])).toMatch(/^This removes the node it made, with everything written in it since\./);
  expect(madeWarning([made('update-node'), made('materialize-transcript')])).toMatch(/^This removes the node they made/);
  expect(madeWarning([made('create-node'), made('batch-mutate', 'batch-mutate: 5 ops (2 create, 3 update)')])).toMatch(/^This removes the 3 nodes they made, with everything written in them since\./);
  expect(madeWarning([made('wiki-write')])).toMatch(/^This also removes a wiki page if the change created it/);
});

it('reads every page of a query', async () => {
  const all = Array.from({ length: 450 }, (_, i) => ({ id: `n${i}`, title: `${i}` }));
  const run = vi.spyOn(engine, 'run').mockImplementation(async (_name: string, args: object = {}) => {
    const { offset, limit } = args as { offset: number; limit: number };
    return { data: { nodes: all.slice(offset, offset + limit), total: all.length } as never, warnings: [] };
  });
  expect((await allNodes({ types: ['task'] })).data.nodes).toHaveLength(450);
  expect(run).toHaveBeenCalledTimes(3);
});
