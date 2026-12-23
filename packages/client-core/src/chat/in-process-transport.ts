import { runChatStream, chatErrorText, composeSystem, emitVizParts, emitSynthesizedVizParts, stampMemoryEvidence, userTextsOf, guardWebFetch, createFetchAllowance, callBilling, combineBilling, ConversationMemories, type CallBilling, type FetchAllowance, type QuestionAsked, type QuestionMemories, type ToolTiering, type VizDataPart } from '@vault/chat-core';
import type { ChatTransport, LanguageModel, LanguageModelUsage, ToolSet, UIMessage, UIMessageChunk } from 'ai';
import type { ModelCatalogEntry } from '@vault/settings-registry';

export interface TransportDeps {
  /** The chat's name in the spend ledger. */
  service: 'chat-plugin' | 'chat-web';
  system: string;
  prompts?: () => Promise<{ system: string; tieringNote: string }>;
  tiering: ToolTiering;
  /** Resolved fresh at each send: current picker selection (or default), live maxSteps. */
  turn: () => Promise<{ model: LanguageModel; maxSteps: number; entry: ModelCatalogEntry }>;
  /** Per-turn context block, composed into the system prompt. Errors are swallowed. */
  buildContext?: () => Promise<string>;
  /** What the vault remembers for a question, put beside it for the model alone. */
  memoriesFor?: (asked: QuestionAsked) => Promise<QuestionMemories>;
  /** Last say over the turn's tools, as for asking the owner before a change. */
  guardTools?: (tools: ToolSet, abortSignal: AbortSignal | undefined) => ToolSet;
  /** Fires once per finished turn with the provider-reported usage — the
   *  spend-ledger hook. Errors in the callback are the callback's problem;
   *  keep it fire-and-forget. */
  onUsage?: (info: { totalUsage: LanguageModelUsage; longestPromptTokens: number; latencyMs: number; conversationId?: string | undefined; entry: ModelCatalogEntry; billing: CallBilling }) => void;
}

/** How many conversations' state one transport keeps. */
const MAX_CONVERSATIONS = 50;

/** What this transport keeps of one conversation while the app is open. */
interface ConversationState {
  /**
   * Which addresses its model may fetch (#548). Filled only from what this transport witnessed:
   * text the user submitted through it, and searches run through it. Kept in memory, so stored
   * history, which the model can write, never fills it.
   */
  fetches: FetchAllowance;
  memories: ConversationMemories | undefined;
}

/** Drives @vault/chat-core's runChatStream in-process so useChat needs no HTTP endpoint. */
export class InProcessChatTransport implements ChatTransport<UIMessage> {
  private readonly conversations = new Map<string, ConversationState>();

  constructor(private readonly deps: TransportDeps) {}

  private conversation(chatId: string): ConversationState {
    let state = this.conversations.get(chatId);
    // Re-insert so the map's order is least recently used first.
    if (state) this.conversations.delete(chatId);
    else state = { fetches: createFetchAllowance(), memories: this.deps.memoriesFor && new ConversationMemories(this.deps.memoriesFor) };
    this.conversations.set(chatId, state);
    while (this.conversations.size > MAX_CONVERSATIONS) {
      this.conversations.delete(this.conversations.keys().next().value as string);
    }
    return state;
  }

  async sendMessages(
    options: Parameters<ChatTransport<UIMessage>['sendMessages']>[0],
  ): Promise<ReadableStream<UIMessageChunk>> {
    const t0 = Date.now();
    const { model, maxSteps, entry } = await this.deps.turn();
    const { fetches: allowance, memories } = this.conversation(options.chatId ?? 'unknown');
    const [contextBlock, messages] = await Promise.all([
      this.deps.buildContext?.().catch(() => '') ?? '',
      memories?.around(options.messages, options.abortSignal) ?? options.messages,
    ]);
    const prompts = this.deps.prompts ? await this.deps.prompts() : { system: this.deps.system, tieringNote: '' };
    const system = composeSystem(prompts.system + prompts.tieringNote, contextBlock, undefined);
    const { tools, prepareStep } = this.deps.tiering.forRequest(options.messages);
    // Memories v3 (§3): stamp conversation provenance host-side and OVERWRITE
    // anything the model supplied — same seam and same wrapper as web chat.ts.
    const stamped = stampMemoryEvidence(tools, {
      conversationId: options.chatId ?? 'unknown',
      messageIndex: Math.max(0, options.messages.length - 1),
      service: this.deps.service,
      userTexts: userTextsOf(options.messages),
    });
    // The model fetches only an address the user typed or a search returned (#548). The
    // Engine cannot apply this to a host it trusts: it never sees the user's messages.
    if (options.trigger === 'submit-message') {
      // The message being submitted is the one thing here the user certainly wrote. Earlier
      // messages may have been loaded from storage, so they are not read.
      const submitted = options.messages[options.messages.length - 1];
      if (submitted?.role === 'user') {
        for (const part of submitted.parts) if (part.type === 'text') allowance.noteUserText(part.text);
      }
    }
    const fetched = guardWebFetch(stamped, allowance);
    const guarded = this.deps.guardTools?.(fetched, options.abortSignal) ?? fetched;
    return runChatStream({
      model,
      system,
      messages,
      tools: guarded,
      prepareStep,
      maxSteps,
      abortSignal: options.abortSignal,
      onStepFinish: (step, writer) => {
        const w = writer as unknown as { write(p: VizDataPart): void };
        emitVizParts(w, step.toolResults, () => {}); // agent auto-pin no-ops (parity with web chat.ts); manual pin → current board is in ChatPane.handlePin
        emitSynthesizedVizParts(w, step.toolResults);
      },
      onStreamFinish: ({ steps, totalUsage }) => {
        // Each step is its own provider call: its charge and id ride on the step.
        const billing = combineBilling(steps.map(callBilling));
        const longestPromptTokens = Math.max(0, ...steps.map((step) => step.usage?.inputTokens ?? 0));
        this.deps.onUsage?.({ totalUsage, longestPromptTokens, latencyMs: Date.now() - t0, conversationId: options.chatId, entry, billing });
      },
      onError: chatErrorText,
    });
  }

  async reconnectToStream(
    _options: Parameters<ChatTransport<UIMessage>['reconnectToStream']>[0],
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    return null;
  }
}
