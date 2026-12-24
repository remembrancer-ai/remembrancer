import { describe, it, expect, vi } from 'vitest';

const { runChatStream } = vi.hoisted(() => ({ runChatStream: vi.fn() }));
vi.mock('@vault/chat-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vault/chat-core')>();
  return { ...actual, runChatStream };
});

import { InProcessChatTransport } from '../../src/chat/in-process-transport.js';

const ENTRY = { title: 'Qwen 3.7 Plus', provider: 'fireworks', model: 'accounts/fireworks/models/qwen3p7-plus', enabled: true } as const;

describe('InProcessChatTransport onUsage', () => {
  it('reports each model call as it finishes, so a stopped turn keeps the ones before', async () => {
    const onUsage = vi.fn();
    const transport = new InProcessChatTransport({
      service: 'chat-plugin',
      system: 'sys',
      tiering: { forRequest: () => ({ tools: {}, prepareStep: undefined }) } as never,
      turn: async () => ({ model: {} as never, maxSteps: 4, entry: ENTRY }),
      onUsage,
    });
    let step!: (step: unknown, writer: unknown) => void;
    runChatStream.mockImplementation((input: { onStepFinish: typeof step }) => { step = input.onStepFinish; return new ReadableStream(); });
    await transport.sendMessages({ chatId: 'conv-7', messages: [], abortSignal: undefined, trigger: 'submit-message', messageId: undefined } as never);
    expect(onUsage).not.toHaveBeenCalled();

    const finished = (inputTokens: number, cost: number, id: string) => ({
      usage: { inputTokens, outputTokens: 10 }, toolResults: [], providerMetadata: { openrouter: { usage: { cost } } }, response: { id },
    });
    step(finished(100, 0.01, 'gen-a'), { write: () => {} });
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage.mock.calls[0]![0]).toMatchObject({
      usage: { inputTokens: 100 }, conversationId: 'conv-7', entry: ENTRY, billing: { providerCostUsd: 0.01, requestId: 'gen-a' }, latencyMs: expect.any(Number),
    });
    step(finished(180, 0.005, 'gen-b'), { write: () => {} });
    expect(onUsage.mock.calls[1]![0]).toMatchObject({ usage: { inputTokens: 180 }, billing: { providerCostUsd: 0.005, requestId: 'gen-b' } });
  });
});
