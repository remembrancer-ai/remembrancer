import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type Anthropic from '@anthropic-ai/sdk';
import { batchPricing, estimateCostUsdWith, type ModelPricing } from '@vault/pricing';
import { AnthropicLlmClient, buildAnthropicParams } from '../src/llm/anthropic.js';
import { StructuredCallFailure, type BatchAnswer, type BatchTicket, type LlmBatches, type LlmClient, type StructuredCallRequest } from '../src/llm/types.js';
import { BudgetExhaustedError, BudgetPricingUnknownError, DailyBudget, withDailyBudget, worstCaseCallUsd, type DailyBudgetPolicy } from '../src/budget.js';
import { UsageReporter } from '../src/usage-reporter.js';
import { budgetChargeStore } from '../src/db/budget-charges.js';
import { runMigrations } from '../src/db/migrate.js';
import { MissingProviderKeyError } from '@vault/llm';
import { buildOpenAiCompatParams } from '../src/llm/openai-compat.js';

const MODEL = 'claude-haiku-5-5';
const PRICE: ModelPricing = { input: 1, output: 10, cacheRead: 0.1, cacheWrite: 1 };
const HALF = batchPricing(PRICE);
const USAGE = { input: 1_000, output: 500, cacheRead: 0, cacheWrite: 0 };
const request = (patch: Partial<StructuredCallRequest> = {}): StructuredCallRequest => ({
  model: MODEL, maxTokens: 10_000, system: 's', user: 'u', toolName: 'record', toolDescription: 'd', schema: { type: 'object' }, effort: 'high', ...patch,
});
const two = [{ id: 'a', request: request() }, { id: 'b', request: request({ user: 'other', toolName: 'other' }) }];
const WORST = worstCaseCallUsd(two[0]!.request, HALF);
const message = (over: Record<string, unknown> = {}) => ({
  id: 'msg', model: MODEL, stop_reason: 'tool_use', usage: { input_tokens: 1_000, output_tokens: 500 },
  content: [{ type: 'thinking', thinking: '…' }, { type: 'tool_use', name: 'record', input: { ok: true } }], ...over,
});

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Anthropic batches', () => {
  function sdk(over: Record<string, unknown> = {}) {
    const batches = {
      create: vi.fn(async (_body: unknown, _options?: unknown) => ({ id: 'batch-1' })),
      retrieve: vi.fn(async () => ({ processing_status: 'ended' })),
      results: vi.fn(async () => (async function* () { /* none */ })()),
      cancel: vi.fn(async () => ({})), ...over,
    };
    return { batches, seam: new AnthropicLlmClient({ messages: { batches } } as unknown as Anthropic).batchesFor(MODEL) };
  }

  it('sends each request as the same call would have been sent', async () => {
    const { batches, seam } = sdk();
    const ticket = await seam.send(two);
    expect(batches.create.mock.calls[0]).toEqual([
      { requests: two.map(({ id, request: asked }) => ({ custom_id: id, params: buildAnthropicParams(asked) })) }, { maxRetries: 0 },
    ]);
    expect(ticket).toMatchObject({ batchId: 'batch-1', model: MODEL, requests: [{ id: 'a', toolName: 'record', maxTokens: 10_000 }, { id: 'b', toolName: 'other' }] });
    expect(JSON.parse(JSON.stringify(ticket))).toEqual(ticket);
  });

  it('sends no half of a cut emoji, which would have the whole batch refused', () => {
    const cut = 'pilot \u{1F680}'.slice(0, -1);
    const asked = { ...two[0]!.request, system: `${cut} system`, user: `${cut}, and \u{1F680} whole, and \uDE80 the other half` };
    for (const params of [buildAnthropicParams(asked), buildOpenAiCompatParams(asked)]) {
      const text = JSON.stringify(params);
      expect(text).toContain('pilot \uFFFD system');
      expect(text).toContain('pilot \uFFFD, and \u{1F680} whole, and \uFFFD the other half');
      expect(text).not.toMatch(/\\ud[89a-f]/i);
    }
  });

  it('sends again only what the provider said it did not take', async () => {
    vi.useFakeTimers();
    const busy = Object.assign(new Error('overloaded'), { status: 529 });
    const create = vi.fn().mockRejectedValueOnce(busy).mockResolvedValueOnce({ id: 'batch-2' });
    const sent = sdk({ create }).seam.send(two);
    await vi.runAllTimersAsync();
    expect((await sent).batchId).toBe('batch-2');
    for (const error of [new Error('connection lost'), Object.assign(new Error('bad request'), { status: 400 })]) {
      const once = vi.fn().mockRejectedValue(error);
      await expect(sdk({ create: once }).seam.send(two)).rejects.toBe(error);
      expect(once).toHaveBeenCalledTimes(1);
    }
  });

  it('gives one answer for each request once the batch has ended, in any order', async () => {
    const ticket: BatchTicket = {
      batchId: 'batch-1', sentAt: '2026-12-23T10:00:00.000Z', model: MODEL,
      requests: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, toolName: 'record', maxTokens: 10_000, worstUsd: 0 })),
    };
    const results = [
      { custom_id: 'f', result: { type: 'succeeded', message: message({ content: [{ type: 'text', text: 'no tool' }] }) } },
      { custom_id: 'b', result: { type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'private text' } } } },
      { custom_id: 'c', result: { type: 'expired' } },
      { custom_id: 'd', result: { type: 'succeeded', message: message({ stop_reason: 'max_tokens' }) } },
      { custom_id: 'a', result: { type: 'succeeded', message: message() } },
      { custom_id: 'stranger', result: { type: 'succeeded', message: message() } },
    ];
    const still = sdk({ retrieve: vi.fn(async () => ({ processing_status: 'in_progress' })) });
    expect(await still.seam.collect(ticket)).toBeNull();
    expect(still.batches.results).not.toHaveBeenCalled();
    const answers = new Map((await sdk({ results: vi.fn(async () => (async function* () { yield* results; })()) }).seam.collect(ticket))!.map((answer) => [answer.id, answer]));
    expect([...answers.keys()].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(answers.get('a')).toMatchObject({ result: { output: { ok: true }, usage: USAGE } });
    const failure = (id: string): StructuredCallFailure => (answers.get(id) as { failure: StructuredCallFailure }).failure;
    expect(failure('b')).toMatchObject({ reason: 'not_answered', usage: undefined, message: 'no answer: the provider refused it (invalid_request_error)' });
    expect(failure('c')).toMatchObject({ reason: 'not_answered', usage: undefined });
    expect(failure('e')).toMatchObject({ reason: 'not_answered', usage: undefined });
    expect(failure('d')).toMatchObject({ reason: 'truncated', usage: USAGE });
    expect(failure('f').usage).toEqual(USAGE);
  });
});

/** Batches held in memory: sent whole, answered by `answer`. */
function fake(answer: (id: string) => BatchAnswer = (id) => ({ id, result: { output: {}, usage: USAGE } })) {
  const batches = {
    send: vi.fn<LlmBatches['send']>(async (requests) => ({
      batchId: 'batch-1', sentAt: new Date().toISOString(), model: MODEL,
      requests: requests.map(({ id, request: asked }) => ({ id, toolName: asked.toolName, maxTokens: asked.maxTokens, worstUsd: 0 })),
    })),
    collect: vi.fn<LlmBatches['collect']>(async (ticket) => ticket.requests.map(({ id }) => answer(id))),
    resume: vi.fn(), cancel: vi.fn(async () => undefined), drop: vi.fn(),
  };
  return { batches, llm: { structuredCall: vi.fn(), batchesFor: () => batches } as unknown as LlmClient };
}
const policy = (capUsd: number | null, pricing: ModelPricing | null = PRICE): DailyBudgetPolicy => ({ capUsd, tz: 'UTC', pricing: () => pricing });
const budget = (spent = 0, charges?: ConstructorParameters<typeof DailyBudget>[2]) => new DailyBudget(async () => spent, undefined, charges);

describe('a batch under a budget', () => {
  it('holds each request at half its worst case until the answers are in', async () => {
    const purse = budget();
    const { batches, llm } = fake();
    const seam = withDailyBudget(llm, purse, policy(1)).batchesFor!(MODEL)!;
    const ticket = await seam.send(two);
    expect(ticket.requests.map(({ worstUsd }) => worstUsd)[0]).toBeCloseTo(WORST, 10);
    expect(purse.reservedUsd).toBeCloseTo(ticket.requests.reduce((sum, { worstUsd }) => sum + worstUsd, 0), 10);
    batches.collect.mockResolvedValueOnce(null);
    expect(await seam.collect(ticket)).toBeNull();
    expect(purse.reservedUsd).toBeGreaterThan(0);
    await seam.collect(ticket);
    expect(purse.reservedUsd).toBeCloseTo(0, 10);
    expect((await purse.spent('UTC')).spentUsd).toBeCloseTo(2 * estimateCostUsdWith(HALF, USAGE), 10);
  });

  it('sends the first requests that fit, and refuses when not one does', async () => {
    const purse = budget();
    const { batches, llm } = fake();
    const seam = withDailyBudget(llm, purse, policy(WORST * 1.5)).batchesFor!(MODEL)!;
    expect((await seam.send(two)).requests.map(({ id }) => id)).toEqual(['a']);
    expect(batches.send.mock.calls[0]![0].map(({ id }) => id)).toEqual(['a']);
    await expect(seam.send(two)).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(batches.send).toHaveBeenCalledTimes(1);
    expect(purse.reservedUsd).toBeCloseTo(WORST, 10);
    await expect(withDailyBudget(llm, budget(), policy(1, null)).batchesFor!(MODEL)!.send(two)).rejects.toBeInstanceOf(BudgetPricingUnknownError);
  });

  it('passes over a request that does not fit, and sends the shorter one after it', async () => {
    const purse = budget();
    const { batches, llm } = fake();
    const seam = withDailyBudget(llm, purse, policy(WORST * 1.5)).batchesFor!(MODEL)!;
    const long = { id: 'long', request: { ...two[0]!.request, user: 'x'.repeat(4_000_000) } };
    expect((await seam.send([long, two[0]!])).requests.map(({ id }) => id)).toEqual(['a']);
    expect(purse.reservedUsd).toBeCloseTo(WORST, 10);
    await expect(seam.send([long])).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(batches.send).toHaveBeenCalledTimes(1);
    expect(purse.reservedUsd).toBeCloseTo(WORST, 10);
  });

  it('counts nothing for a call that had no key to go out with', async () => {
    const purse = budget();
    const { llm } = fake();
    llm.structuredCall = async () => { throw new MissingProviderKeyError('openrouter', MODEL); };
    await expect(withDailyBudget(llm, purse, policy(1)).structuredCall(two[0]!.request)).rejects.toThrow();
    expect(purse.reservedUsd).toBe(0);
    expect((await purse.spent('UTC')).spentUsd).toBe(0);
  });

  it('gives back what a tighter budget underneath did not send', async () => {
    const day = budget(), night = budget();
    const { llm } = fake();
    const seam = withDailyBudget(withDailyBudget(llm, day, policy(WORST * 1.5)), night, policy(1)).batchesFor!(MODEL)!;
    const ticket = await seam.send(two);
    expect(ticket.requests).toHaveLength(1);
    expect(night.reservedUsd).toBeCloseTo(WORST, 10);
    expect(day.reservedUsd).toBeCloseTo(WORST, 10);
    await expect(seam.send(two)).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(night.reservedUsd).toBeCloseTo(WORST, 10);
  });

  it('costs nothing when the provider refused it, and its worst case when it was lost on the way', async () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const charges = budgetChargeStore(db);
    const purse = budget(0, charges);
    const { batches, llm } = fake();
    const seam = withDailyBudget(llm, purse, policy(1)).batchesFor!(MODEL)!;
    batches.send.mockRejectedValueOnce(Object.assign(new Error('bad request'), { status: 400 }));
    await expect(seam.send([two[0]!])).rejects.toThrow('bad request');
    expect(purse.reservedUsd).toBeCloseTo(0, 10);
    expect((await purse.spent('UTC')).spentUsd).toBe(0);
    batches.send.mockRejectedValueOnce(new Error('connection lost'));
    await expect(seam.send([two[0]!])).rejects.toThrow('connection lost');
    expect((await purse.spent('UTC')).spentUsd).toBeCloseTo(WORST, 10);
    expect(charges.totalSince('2000-01-01')).toBeCloseTo(WORST, 10);
  });

  it('counts nothing for a request without an answer, and what a failed one used', async () => {
    const purse = budget();
    const { llm } = fake((id) => ({ id, failure: id === 'a' ? new StructuredCallFailure('none', undefined, 'not_answered') : new StructuredCallFailure('cut off', USAGE, 'truncated') }));
    const seam = withDailyBudget(llm, purse, policy(1)).batchesFor!(MODEL)!;
    await seam.collect(await seam.send(two));
    expect((await purse.spent('UTC')).spentUsd).toBeCloseTo(estimateCostUsdWith(HALF, USAGE), 10);
  });

  it('gives back exactly what it held when the cap is cleared or set while a batch is out, or the batch is taken up twice', async () => {
    const purse = budget();
    const { llm } = fake();
    const seam = (capUsd: number | null) => withDailyBudget(llm, purse, policy(capUsd)).batchesFor!(MODEL)!;
    const ticket = await seam(1).send(two);
    const held = purse.reservedUsd;
    expect(held).toBeGreaterThan(0);
    seam(null).resume(ticket);
    expect(purse.reservedUsd).toBe(held);
    await seam(null).collect(ticket);
    expect(purse.reservedUsd).toBeCloseTo(0, 10);
    const other = await seam(null).send(two);
    seam(1).resume(other);
    seam(1).drop(other);
    expect(purse.reservedUsd).toBeCloseTo(0, 10);
  });

  it('holds a batch an earlier process sent, and leaves its cost to the day it was sent', async () => {
    const { llm } = fake();
    const before = withDailyBudget(llm, budget(), policy(1)).batchesFor!(MODEL)!;
    const ticket = JSON.parse(JSON.stringify(await before.send(two))) as BatchTicket;
    for (const [sentAt, spent] of [[ticket.sentAt, 2 * estimateCostUsdWith(HALF, USAGE)], ['2026-01-01T09:00:00.000Z', 0]] as const) {
      const purse = budget();
      const seam = withDailyBudget(llm, purse, policy(1)).batchesFor!(MODEL)!;
      const kept = { ...ticket, sentAt };
      seam.resume(kept);
      expect(purse.reservedUsd).toBeGreaterThan(WORST);
      await seam.collect(kept);
      expect(purse.reservedUsd).toBeCloseTo(0, 10);
      expect((await purse.spent('UTC')).spentUsd).toBeCloseTo(spent, 10);
    }
  });
});

describe('what a batch is recorded as', () => {
  it('records each answer that cost something at the batch rate, under the run that sent it and as of that time', async () => {
    const recordUsage = vi.fn(async (_event: Record<string, unknown>) => {});
    const reporter = new UsageReporter({ recordUsage }, { provider: 'anthropic', experiment: null, variant: null });
    const { batches, llm } = fake((id) => (id === 'a' ? { id, result: { output: {}, usage: USAGE } } : { id, failure: new StructuredCallFailure('none', undefined, 'not_answered') }));
    const seam = reporter.wrap(llm).batchesFor!(MODEL)!;
    const ticket = await reporter.withSweep({ ref: 'sweep-1', trigger: 'scheduled' }, () =>
      reporter.withContext({ project: 'memory-check', runRef: 'run-1', purpose: 'reconcile' }, () => seam.send(two)));
    expect(recordUsage).not.toHaveBeenCalled();
    ticket.sentAt = '2026-12-23T10:00:00.000Z';
    batches.collect.mockResolvedValueOnce(null);
    expect(await seam.collect(ticket)).toBeNull();
    await reporter.withContext({ project: 'something else', runRef: 'run-2' }, () => seam.collect(JSON.parse(JSON.stringify(ticket)) as BatchTicket));
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage.mock.calls[0]![0]).toMatchObject({
      batch: true, ts: '2026-12-23T10:00:00.000Z', model: MODEL, run_ref: 'run-1', source_ref: 'memory-check', purpose: 'reconcile',
      input_tokens: 1_000, output_tokens: 500, metadata: { curator_usage: { sweep_ref: 'sweep-1', trigger: 'scheduled' } },
    });
    expect(recordUsage.mock.calls[0]![0]).not.toHaveProperty('latency_ms');
  });
});
