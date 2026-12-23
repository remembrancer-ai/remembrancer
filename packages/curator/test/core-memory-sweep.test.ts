import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../src/memory-sweep.js', () => ({
  runMemorySweep: vi.fn(async () => ({ ran: false })),
}));

vi.mock('../src/conversation-sweep.js', async original => ({ ...await original<object>(), runConversationSweep: vi.fn(async () => ({ ran: false })) }));
const night = { llm: { limited: true }, ask: vi.fn(async () => {}), finish: vi.fn(async () => {}) };
vi.mock('../src/memory-check/night.js', () => ({ MemoryNight: { open: vi.fn(async () => null) } }));

import { runConversationSweep } from '../src/conversation-sweep.js';
import { MemoryNight } from '../src/memory-check/night.js';
import { runMemorySweep } from '../src/memory-sweep.js';
import { runSweep, type CoreDeps } from '../src/core.js';
import { CurationQueue } from '../src/queue.js';
import type { Engine } from '../src/engine.js';
import type { Config } from '../src/config.js';
import type { LlmClient } from '../src/llm/types.js';

function makeDeps(): CoreDeps {
  const engine = {
    listActiveProjects: async () => [],           // no projects → no curations
  } as unknown as Engine;
  const llm = { structuredCall: async () => { throw new Error('unused'); } } as LlmClient;
  const config = {
    activeStatuses: ['open'],
    fieldGuessModel: 'accounts/fireworks/models/gpt-oss-120b',
    fieldGuessModelError: null, fieldGuessCap: 25, fieldGuessMaxTokens: 2000,
  } as unknown as Config;
  return { engine, llm, config, queue: new CurationQueue() };
}

describe('runSweep → memory sweep wiring (v1.6)', () => {
  beforeEach(() => vi.mocked(runMemorySweep).mockClear());

  it('runs the memory sweep as the final phase with the sweep dryRun flag under preview, and is skipped by a plain dry run', async () => {
    const deps = makeDeps();
    await runSweep(deps, { dryRun: true, preview: true, force: false, trigger: 'scheduled' });
    expect(runMemorySweep).toHaveBeenCalledTimes(1);
    expect(runMemorySweep).toHaveBeenCalledWith(deps, { dryRun: true, trigger: 'scheduled' });
    vi.mocked(runMemorySweep).mockClear();
    await runSweep(deps, { dryRun: true, force: false, trigger: 'scheduled' });
    expect(runMemorySweep).not.toHaveBeenCalled();
  });

  it('leaves the reading, the checking and the limit to the nightly check where it is on', async () => {
    vi.mocked(MemoryNight.open).mockResolvedValueOnce(night as never);
    await runSweep(makeDeps(), { dryRun: false, force: false, trigger: 'scheduled' });
    expect(runMemorySweep).not.toHaveBeenCalled();
    expect(vi.mocked(runConversationSweep).mock.lastCall![0].llm).toBe(night.llm);
    // The chats are read before the notes' questions go out.
    expect(night.ask.mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(runConversationSweep).mock.invocationCallOrder.at(-1)!);
    expect(night.finish).toHaveBeenCalledTimes(1);
  });

  it('leaves memories alone while another sweep is at them', async () => {
    vi.mocked(MemoryNight.open).mockResolvedValueOnce('under way');
    vi.mocked(runConversationSweep).mockClear();
    await runSweep(makeDeps(), { dryRun: false, force: false, trigger: 'on-demand' });
    expect(runMemorySweep).not.toHaveBeenCalled();
    expect(runConversationSweep).not.toHaveBeenCalled();
  });

  it('reads the notes one at a time where it is off, and in a preview where it is on', async () => {
    await runSweep(makeDeps(), { dryRun: false, force: false, trigger: 'scheduled' });
    expect(runMemorySweep).toHaveBeenCalledTimes(1);
    const deps = makeDeps();
    await runSweep({ ...deps, config: { ...deps.config, memoryCheckEnabled: true } }, { dryRun: true, preview: true, force: false, trigger: 'cli' });
    expect(runMemorySweep).toHaveBeenCalledTimes(2);
  });

  it('a memory-sweep rejection never fails the run', async () => {
    vi.mocked(runMemorySweep).mockRejectedValueOnce(new Error('sweep exploded'));
    const results = await runSweep(makeDeps(), { dryRun: false, force: false, trigger: 'scheduled' });
    expect(results).toEqual([]); // resolves normally
  });
});
