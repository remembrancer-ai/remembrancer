import { createCallDiagnostics, validTokenCount, type CallDiagnosticsCollector } from './diagnostics.js';
import { countSdkAttempts, type SdkAttemptTally } from './sdk-attempts.js';
import type Anthropic from '@anthropic-ai/sdk';
import { anthropicUsage } from '@vault/llm';
import { assertProviderRequestBytes } from './request-budget.js';
import { wellFormed } from './well-formed.js';
import type { TokenUsage } from '../types.js';
import {
  capturePreparedRequest,
  immutablePreparedCapture,
  StructuredCallFailure,
  projectFailClosedFailure,
  type BatchAnswer,
  type BatchRequest,
  type BatchTicket,
  type LlmBatches,
  type LlmClient,
  type LlmConfiguration,
  type StructuredCallRequest,
  type StructuredCallResult,
} from './types.js';

/**
 * Whether the model accepts a forced `tool_choice` (`tool`). Claude Opus 5.5, Claude Sonnet 5.5
 * and Claude Fable and Mythos 5.1 and later answer one with a 400 (#371), and later models are
 * assumed to as well; the Claude 3 and 4 models, the 5 generation and Claude Haiku 5.5 accept it.
 */
export function acceptsForcedToolChoice(model: string): boolean {
  const id = model.trim().toLowerCase();
  return /^claude-(\d|instant)/.test(id)
    || /^claude-[a-z]+-4(?:\b|[-.])/.test(id)
    || /^claude-(opus|sonnet|fable|mythos)-5$/.test(id)
    || /^claude-haiku-5-5$/.test(id);
}

/**
 * Whether the model thinks before it answers without being asked to, so that `output_config.effort`
 * says how much (Anthropic's docs, 2026-12): the 5 generation and Claude Haiku 5.5; later models are
 * assumed to as well. Claude Opus 4.5 to 4.8 and Sonnet 4.6 take an effort too, but only think when
 * told to: their requests stay as they were.
 */
export function thinksByItself(model: string): boolean {
  const id = model.trim().toLowerCase();
  return /^claude-((opus|sonnet|fable|mythos)-[5-9]|haiku-5-[5-9]|haiku-[6-9])(?![0-9])/.test(id);
}

export function buildAnthropicParams(req: StructuredCallRequest): Anthropic.MessageCreateParamsNonStreaming {
  const effort = req.effort !== undefined && thinksByItself(req.model) ? req.effort : undefined;
  // A forced tool call leaves no room to think, which is what an effort is for.
  const forced = effort === undefined && acceptsForcedToolChoice(req.model);
  const oneCall = req.malformedOutputPolicy === 'fail-closed-redacted' ? { disable_parallel_tool_use: true } : {};
  const system: Anthropic.TextBlockParam[] = [{ type: 'text', text: wellFormed(req.system), cache_control: { type: 'ephemeral' } }];
  // A model that refuses a forced tool call is told to make it; the reply is checked for it
  // either way (missing_tool_use). The cached system prompt stays as it is.
  if (!forced) system.push({ type: 'text', text: `Answer only by calling the ${req.toolName} tool, once.` });
  return {
    model: req.model,
    max_tokens: req.maxTokens,
    system,
    tools: [{
      name: req.toolName,
      description: req.toolDescription,
      input_schema: req.schema as Anthropic.Tool['input_schema'],
    }],
    tool_choice: forced ? { type: 'tool', name: req.toolName, ...oneCall } : { type: 'auto', ...oneCall },
    messages: [{ role: 'user', content: wellFormed(req.user) }],
    ...(effort !== undefined ? { output_config: { effort } } : {}),
  };
}

export function anthropicProviderPayloadChars(req: StructuredCallRequest): number {
  return JSON.stringify(buildAnthropicParams(req)).length;
}

/** The tool call in a message, one call's or one of a batch, with what it cost; throws when there is none
 *  or the message was cut off. `diagnostics` is told what came back. */
function readMessage(message: Anthropic.Message, req: Pick<StructuredCallRequest, 'toolName' | 'maxTokens' | 'model'>,
  failClosed: boolean, diagnostics: CallDiagnosticsCollector): StructuredCallResult {
  let reportedUsageKnown = false;
  try {
    const u = message?.usage;
    reportedUsageKnown = !!u && validTokenCount(u.input_tokens) && validTokenCount(u.output_tokens)
      && (u.cache_read_input_tokens == null || validTokenCount(u.cache_read_input_tokens))
      && (u.cache_creation_input_tokens == null || validTokenCount(u.cache_creation_input_tokens));
  } catch { reportedUsageKnown = false; }
  diagnostics.response(() => ({ content: message?.content, finishReason: message?.stop_reason,
    reportedModel: message?.model, requestId: message?.id, usageKnown: reportedUsageKnown }));
  if (failClosed && (message === null || typeof message !== 'object' || Array.isArray(message))) {
    throw new StructuredCallFailure(
      'structured call failed (reason=invalid_content_type)', undefined, 'invalid_content_type',
    );
  }
  const usage = !reportedUsageKnown ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : anthropicUsage(message.usage);
  const failureUsage = !reportedUsageKnown ? undefined : usage;
  // An answer cut off inside the tool call reads as a complete one with less in it.
  if (message.stop_reason === 'max_tokens') {
    throw new StructuredCallFailure(
      failClosed ? 'structured call failed (reason=truncated)' : `synthesis output truncated at ${req.maxTokens} tokens (model ${req.model})`,
      failureUsage, 'truncated',
    );
  }
  if (failClosed && (!Array.isArray(message.content) || message.content.some(block =>
    block === null || typeof block !== 'object' || Array.isArray(block)))) {
    throw new StructuredCallFailure(
      'structured call failed (reason=invalid_content_type)', failureUsage, 'invalid_content_type',
    );
  }
  const toolUses = message.content.filter(
    (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use' && block.name === req.toolName,
  );
  if (failClosed && toolUses.length > 1) {
    throw new StructuredCallFailure(
      'structured call failed (reason=invalid_tool_use_count)', failureUsage, 'invalid_tool_use_count',
    );
  }
  const toolUse = toolUses[0];
  if (!toolUse) {
    if (failClosed) {
      throw new StructuredCallFailure(
        'structured call failed (reason=missing_tool_use)', failureUsage, 'missing_tool_use',
      );
    }
    throw new StructuredCallFailure(`model did not emit the ${req.toolName} tool call`, failureUsage);
  }
  if (failClosed && (toolUse.input === null || typeof toolUse.input !== 'object' || Array.isArray(toolUse.input))) {
    throw new StructuredCallFailure(
      'structured call failed (reason=invalid_content_type)', failureUsage, 'invalid_content_type',
    );
  }
  return { output: toolUse.input, usage, ...(!reportedUsageKnown ? { usageKnown: false } : {}) };
}

/** Forced named tool_choice (or, where the model refuses one, an instructed `auto`) with a
 *  cacheable system prompt. Legacy callers retain SDK retry/error behavior; fail-closed callers
 *  get one closed attempt. */
export class AnthropicLlmClient implements LlmClient {
  readonly supportsPreparedCapture = true as const;
  constructor(private readonly client: Anthropic) {}

  batchesFor(model: string): LlmBatches {
    return new AnthropicBatches(this.client, model);
  }

  configurationFor(_model: string): LlmConfiguration {
    return { provider: 'anthropic', reasoningEffort: null };
  }

  withConfiguration(configuration: LlmConfiguration): LlmClient {
    if (configuration.provider !== 'anthropic') throw new Error('REQUEST_PROVIDER_MISMATCH');
    // A forced tool call can't run with extended thinking, so a budget would be dropped.
    if (configuration.reasoningBudget !== undefined) throw new Error('REASONING_BUDGET_UNSUPPORTED: anthropic requests can\'t carry a reasoning budget');
    return this;
  }

  async previewStructuredCall(req: StructuredCallRequest) {
    return immutablePreparedCapture('anthropic', req.model, 'anthropic-v1', buildAnthropicParams(req));
  }

  async structuredCall(req: StructuredCallRequest): Promise<StructuredCallResult> {
    const sdkTally: SdkAttemptTally = { count: 0 };
    const diagnostics = createCallDiagnostics(true,
      req.onPrepared !== undefined || req.malformedOutputPolicy === 'fail-closed-redacted', sdkTally);
    try {
      const result = await countSdkAttempts(sdkTally, () => this.executeCall(req, diagnostics));
      const snapshot = diagnostics.snapshot();
      return snapshot ? { ...result, diagnostics: snapshot } : result;
    } catch (error) {
      try { if (error instanceof StructuredCallFailure) error.diagnostics = diagnostics.snapshot(); } catch { /* observer only */ }
      throw error;
    }
  }

  private async executeCall(req: StructuredCallRequest, diagnostics: CallDiagnosticsCollector): Promise<StructuredCallResult> {
    let params = buildAnthropicParams(req);
    const failClosed = req.onPrepared !== undefined || req.malformedOutputPolicy === 'fail-closed-redacted';
    if (req.providerPromptCharCap !== undefined) {
      let payloadChars: number;
      try {
        payloadChars = JSON.stringify(params).length;
      } catch (error) {
        if (failClosed) throw projectFailClosedFailure(error, 'provider_prompt_too_large');
        throw error;
      }
      if (payloadChars > req.providerPromptCharCap) {
        if (failClosed) {
          throw new StructuredCallFailure(
            'structured call failed (reason=provider_prompt_too_large)',
            undefined,
            'provider_prompt_too_large',
          );
        }
        throw new Error('provider prompt exceeds configured character cap');
      }
    }
    params = await capturePreparedRequest(params, req, 'anthropic', 'anthropic-v1');
    assertProviderRequestBytes(params, req.providerRequestMaxBytes);
    let message: Anthropic.Message;
    try {
      diagnostics.start();
      message = await this.client.messages.create(params, failClosed ? { maxRetries: 0 } : undefined);
    } catch (error) {
      diagnostics.failure(error);
      if (failClosed) throw projectFailClosedFailure(error, 'provider_transport_failed');
      throw error;
    }
    return readMessage(message, req, failClosed, diagnostics);
  }
}

/**
 * The Message Batches API: the same requests, answered within a day (most within the hour), at half
 * the price. The provider checks each request only when it works on it, and an error there, a batch
 * that ran out of time or one that was stopped costs nothing for the requests it left.
 */
class AnthropicBatches implements LlmBatches {
  constructor(private readonly client: Anthropic, private readonly model: string, private readonly againAfterMs = 20_000) {}

  async send(requests: readonly BatchRequest[]): Promise<BatchTicket> {
    const batch = await this.create({
      requests: requests.map(({ id, request }) => ({ custom_id: id, params: buildAnthropicParams({ ...request, model: this.model }) })),
    });
    return {
      batchId: batch.id, sentAt: new Date().toISOString(), model: this.model,
      requests: requests.map(({ id, request }) => ({ id, toolName: request.toolName, maxTokens: request.maxTokens, worstUsd: 0 })),
    };
  }

  /** Sent again only when the provider answered that it took nothing. The SDK would also send it again
   *  after a lost connection, and a batch that had arrived would then be paid for twice. */
  private async create(params: Anthropic.Messages.BatchCreateParams): Promise<Anthropic.Messages.MessageBatch> {
    for (let left = 2; ; left--) {
      try {
        return await this.client.messages.batches.create(params, { maxRetries: 0 });
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        if (left === 0 || typeof status !== 'number' || (status !== 429 && status < 500)) throw error;
        await new Promise(resolve => setTimeout(resolve, this.againAfterMs));
      }
    }
  }

  async collect(ticket: BatchTicket): Promise<BatchAnswer[] | null> {
    if ((await this.client.messages.batches.retrieve(ticket.batchId)).processing_status !== 'ended') return null;
    const asked = new Map(ticket.requests.map(request => [request.id, request]));
    const answers: BatchAnswer[] = [];
    for await (const { custom_id: id, result } of await this.client.messages.batches.results(ticket.batchId)) {
      const request = asked.get(id);
      if (!request) continue;
      asked.delete(id);
      if (result.type !== 'succeeded') {
        const why = result.type === 'errored' ? `the provider refused it (${result.error?.error?.type ?? 'error'})` : `the batch ${result.type === 'expired' ? 'ran out of time' : 'was stopped'}`;
        answers.push({ id, failure: new StructuredCallFailure(`no answer: ${why}`, undefined, 'not_answered') });
        continue;
      }
      const diagnostics = createCallDiagnostics(true, true);
      diagnostics.start();
      try {
        const read = readMessage(result.message, { ...request, model: ticket.model }, false, diagnostics);
        const snapshot = diagnostics.snapshot();
        answers.push({ id, result: snapshot ? { ...read, diagnostics: snapshot } : read });
      } catch (error) {
        const failure = error instanceof StructuredCallFailure ? error : new StructuredCallFailure('no answer: the message could not be read', undefined, 'invalid_content_type');
        failure.diagnostics = diagnostics.snapshot();
        answers.push({ id, failure });
      }
    }
    for (const id of asked.keys()) answers.push({ id, failure: new StructuredCallFailure('no answer: the batch does not hold it', undefined, 'not_answered') });
    return answers;
  }

  resume(): void { /* Only a budget keeps count of what is in flight. */ }

  drop(): void { /* Nor of what is given up. */ }

  async cancel(ticket: BatchTicket): Promise<void> {
    await this.client.messages.batches.cancel(ticket.batchId);
  }
}
