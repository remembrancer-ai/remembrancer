import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../src/db/migrate.js';
import { handOnUnsettledPairs, ledgerVerdict, pairsChecked, pairsUnchecked, unsettledPairs } from '../src/db/reconcile.js';
import type { Memory } from '../src/types.js';
import { recordVerdict } from './helpers/reconcile-ledger.js';

function db(): Database.Database {
  const d = new Database(':memory:');
  runMigrations(d);
  return d;
}

describe('the verdicts of the older nightly comparison', () => {
  it('are found whichever memory is named first', () => {
    const d = db();
    recordVerdict(d, 9, 3, 'distinct');
    expect(ledgerVerdict(d, 3, 9)).toEqual({ verdict: 'distinct', updated_at_a: 'ta', updated_at_b: 'tb' });
    expect(ledgerVerdict(d, 9, 3)).toEqual(ledgerVerdict(d, 3, 9));
    expect(ledgerVerdict(d, 7, 8)).toBeUndefined();
  });
});

describe('the pairs it left unsettled', () => {
  const memory = (id: number, extra: Partial<Memory> = {}): Memory => ({ id, source: 'curator', scope: 'vault', node_id: null,
    content: `Memory ${id}.`, category: 'fact', created_at: 't', updated_at: 't', ...extra } as Memory);
  /** Memory 4 is gone; memory 6 is over. */
  const live = [memory(1, { evidence_node_id: 'n1' } as Partial<Memory>), memory(2), memory(3), memory(5), memory(6, { invalid_at: '2026-10-01T00:00:00Z' } as Partial<Memory>)];
  const engine = () => ({
    listMemoriesWithTotal: vi.fn(async ({ ids }: { ids?: readonly number[] }) => { const memories = live.filter(({ id }) => ids!.includes(id)); return { memories, total: memories.length }; }),
    markMemoriesDue: vi.fn(async (marks: readonly unknown[]) => marks.length),
  });
  const pairs = () => {
    const d = db();
    recordVerdict(d, 1, 2, 'kept_both');
    recordVerdict(d, 3, 4, 'kept_both');
    recordVerdict(d, 5, 6, 'kept_both');
    recordVerdict(d, 1, 3, 'distinct');
    return d;
  };

  it('go in line for the memory check once, each with the note of the other', async () => {
    const d = pairs();
    const e = engine();
    expect(await handOnUnsettledPairs(d, e as never)).toBe(2);
    expect(e.markMemoriesDue.mock.calls).toEqual([[[
      { memory_id: 1, why: 'it disagrees with memory 2: "Memory 2."', other_id: 2 },
      { memory_id: 2, why: 'it disagrees with memory 1: "Memory 1."', other_id: 1, note_id: 'n1' },
    ]]]);
    expect(ledgerVerdict(d, 1, 2)!.verdict).toBe('handed_on');
    expect(ledgerVerdict(d, 1, 3)!.verdict).toBe('distinct');
    expect(await handOnUnsettledPairs(d, e as never)).toBe(0);
    expect(e.listMemoriesWithTotal).toHaveBeenCalledTimes(1);
  });

  it('stay an open conflict for wikis until the memory check has judged one of them (#474 idea 4)', async () => {
    const d = pairs();
    expect(unsettledPairs(d, [1, 2, 3, 5])).toEqual([[1, 2]]); // both members, and only pairs that disagree
    pairsChecked(d, [{ memory_id: 1, told: [2] }]); // not in line yet
    expect(unsettledPairs(d, [1, 2])).toEqual([[1, 2]]);
    await handOnUnsettledPairs(d, engine() as never);
    expect(unsettledPairs(d, [2, 1])).toEqual([[1, 2]]);
    pairsChecked(d, [{ memory_id: 1 }, { memory_id: 2, told: [3] }]); // judged without a sight of the other
    expect(unsettledPairs(d, [1, 2])).toEqual([[1, 2]]);
    pairsChecked(d, [{ memory_id: 3, told: [1] }, { memory_id: 2, told: [5, 1] }]);
    expect(unsettledPairs(d, [1, 2, 3])).toEqual([]);
    expect(ledgerVerdict(d, 1, 3)!.verdict).toBe('distinct');
    // What the check did is taken back: they disagree again.
    pairsUnchecked(d, [{ memory_id: 1 }, { memory_id: 3 }]);
    expect(unsettledPairs(d, [1, 2, 3])).toEqual([[1, 2]]);
    expect(ledgerVerdict(d, 1, 3)!.verdict).toBe('distinct');
  });

  it('stay settled when the change taken back is of a run after the one that settled them (#936)', async () => {
    const d = pairs();
    await handOnUnsettledPairs(d, engine() as never);
    pairsChecked(d, [{ memory_id: 1, told: [2] }], new Date('2026-12-02T03:00:00Z'));
    pairsUnchecked(d, [{ memory_id: 1, since: '2026-12-05T03:00:00.000Z' }]);
    expect(unsettledPairs(d, [1, 2])).toEqual([]);
    pairsUnchecked(d, [{ memory_id: 2, since: '2026-12-02T02:59:00.000Z' }]);
    expect(unsettledPairs(d, [1, 2])).toEqual([[1, 2]]);
  });

  it('wait for another night when the Engine can not be reached', async () => {
    const d = pairs();
    const e = engine();
    e.markMemoriesDue.mockRejectedValueOnce(new Error('engine down'));
    await expect(handOnUnsettledPairs(d, e as never)).rejects.toThrow('engine down');
    expect(ledgerVerdict(d, 1, 2)!.verdict).toBe('kept_both');
    expect(await handOnUnsettledPairs(d, e as never)).toBe(2);
  });
});
