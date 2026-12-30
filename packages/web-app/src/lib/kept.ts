import { dataChanged } from './data.js';
import { engine, ToolError } from './server.js';

/** Where this browser kept the groups marked "Not duplicates" before the Engine did (#940). */
const OLD = 'remembrancer.notes-kept-apart';
/** An id's length: a group was kept as its ids joined by "-", which an id can hold too. */
const ID = 21;

/** Hands the groups this browser kept over to the Engine, once. One whose nodes are gone is dropped;
 *  what failed for any other reason stays for the next time. */
export async function carryOverKept(): Promise<void> {
  let kept: string[];
  try { kept = (JSON.parse(localStorage.getItem(OLD) ?? '[]') as unknown[]).map(String); } catch { return; }
  if (kept.length === 0) return;
  const left: string[] = [];
  for (const group of kept) {
    const ids = Array.from({ length: Math.ceil(group.length / (ID + 1)) }, (_, i) => group.slice(i * (ID + 1), i * (ID + 1) + ID));
    try { await engine.run('mark-not-duplicates', { node_ids: ids }); } catch (error) { if (!(error instanceof ToolError && error.code === 'NOT_FOUND')) left.push(group); }
  }
  if (left.length > 0) localStorage.setItem(OLD, JSON.stringify(left)); else localStorage.removeItem(OLD);
  if (left.length < kept.length) dataChanged();
}
