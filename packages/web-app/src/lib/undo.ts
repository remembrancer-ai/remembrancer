import { useSyncExternalStore } from 'react';
import { dataChanged } from './data.js';
import { count } from './format.js';
import { engine } from './server.js';
import { say } from './toasts.js';
import type { UndoOperation } from './types.js';

export interface UndoConflict {
  operation_id: string; node_id: string; file_path: string;
  reason: 'modified_after_operation' | 'path_occupied' | 'superseded_by_later_op';
  modified_by?: string[];
}
interface UndoReply {
  operations: Array<{ operation_id: string; node_count: number; schema_count: number; global_field_count: number }>;
  conflicts: UndoConflict[];
}

/** What the owner is asked when a note has changed since, or its place is taken. */
export interface UndoQuestion {
  /** What the undo would take away besides putting things back. */
  warning?: string;
  /** Notes changed since, one entry each. */
  notes: UndoConflict[];
  /** Whether anything is undone when every note asked about is left as it is. */
  hasMore: boolean;
  /** The notes to put back anyway; null calls the undo off. */
  answer: (putBack: ReadonlySet<string> | null) => void;
}

let question: UndoQuestion | null = null;
const listeners = new Set<() => void>();
const pose = (next: UndoQuestion | null): void => { question = next; for (const listener of [...listeners]) listener(); };

export function useUndoQuestion(): UndoQuestion | null {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => question);
}

/**
 * Puts back what the given operations changed, and says so. The Engine marks an operation undone
 * even where it leaves a note out, and then it can't be tried again, so the undo is previewed first
 * and the owner decides about each note in the way. False when it was called off.
 */
export async function undoOperations(ids: string[], warning?: string): Promise<boolean> {
  const preview = (await engine.run<UndoReply>('undo-operations', { operation_ids: ids, dry_run: true })).data;
  const ofNote = (id: string): UndoConflict[] => preview.conflicts.filter((conflict) => conflict.node_id === id);
  const notes = [...new Set(preview.conflicts.map((conflict) => conflict.node_id))]
    .map((id) => ofNote(id).find((conflict) => conflict.reason === 'path_occupied') ?? ofNote(id)[0]!);
  let putBack: ReadonlySet<string> = new Set();
  if (notes.length > 0 || warning) {
    question?.answer(null);
    const hasMore = preview.operations.some((operation) => operation.schema_count + operation.global_field_count > 0
      || operation.node_count > new Set(preview.conflicts.filter((conflict) => conflict.operation_id === operation.operation_id).map((conflict) => conflict.node_id)).size);
    const answer = await new Promise<ReadonlySet<string> | null>((resolve) => pose({ notes, hasMore, answer: resolve, ...(warning ? { warning } : {}) }));
    pose(null);
    if (answer === null) return false;
    putBack = answer;
  }
  const asked = new Set(notes.map((conflict) => conflict.node_id));
  const done = (await engine.run<UndoReply>('undo-operations', {
    operation_ids: ids, dry_run: false,
    ...(notes.length > 0 ? { resolve_conflicts: notes.map(({ node_id }) => ({ node_id, action: putBack.has(node_id) ? 'revert' : 'skip' })) } : {}),
  })).data;
  // A note that changed between the preview and the undo was left out without being asked about.
  const late = new Set(done.conflicts.map((conflict) => conflict.node_id).filter((id) => !asked.has(id)));
  const left = notes.length - putBack.size + late.size;
  say(left === 0 ? 'Undone.' : `Undone, but ${left === 1 ? 'one node was' : `${left} nodes were`} left as ${left === 1 ? 'it is' : 'they are'}.`);
  dataChanged();
  return true;
}

/** How many notes an operation made: a batch says so in its description. */
function madeBy({ source_tool: tool, description }: Pick<UndoOperation, 'source_tool' | 'description'>): number {
  if (tool === 'create-node' || tool === 'materialize-transcript') return 1;
  return tool === 'batch-mutate' ? Number(/\b(\d+) create\b/.exec(description)?.[1] ?? 0) : 0;
}

/** What to ask before undoing past changes, if any of them made a note, or may have. */
export function madeWarning(operations: ReadonlyArray<Pick<UndoOperation, 'source_tool' | 'description'>>): string | undefined {
  const made = operations.reduce((sum, operation) => sum + madeBy(operation), 0);
  // A write to a wiki makes the page if there was none, and the history doesn't say which it was.
  const pages = operations.some(({ source_tool: tool }) => tool === 'wiki-write' || tool === 'wiki-reconcile');
  if (made === 0) return pages ? 'This also removes a wiki page if the change created it, with everything written in it since. That can’t be undone.' : undefined;
  return `This removes ${made === 1 ? 'the node' : `the ${count(made)} nodes`} ${operations.length === 1 ? 'it' : 'they'} made${pages ? ' and any new wiki page' : ''}, with everything written in ${made === 1 && !pages ? 'it' : 'them'} since. That can’t be undone.`;
}

/** Undoing what made a note removes it, with whatever was written in it since, and the Engine sees no
 *  conflict in that. A list of past changes asks first; a toast right after the change doesn't. */
export const undoPast = (operations: readonly UndoOperation[]): Promise<boolean> => undoOperations(operations.map((operation) => operation.operation_id), madeWarning(operations));
