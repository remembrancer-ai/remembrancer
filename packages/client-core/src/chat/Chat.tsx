import { useEffect, useRef, type ReactNode } from 'react';
import { useChat } from '@ai-sdk/react';
import type { ChatTransport, UIMessage } from 'ai';
import { Thread, Steps, isStep, doingNow, Composer, type ChatUIMessage, type ChatUIPart, type ModelPickerProps, type NodeCandidate } from '@vault/chat-ui';
import { settleUnfinishedToolParts } from '@vault/chat-core';
import { InlineVizCard } from './InlineVizCard.js';
import { replacedViews } from './replaced-views.js';
import type { VizSpec, PreviewRef } from '@vault/viz-ui';

export function Chat({ transport, onOpenPreview, onPinToBoard, conversationId, initialMessages, onSent, onSettled, searchNodes, onAddNodeChip, modelPicker, beforeComposer }: {
  transport: ChatTransport<UIMessage>;
  onOpenPreview?: (ref: PreviewRef) => void;
  onPinToBoard?: (spec: VizSpec) => void;
  conversationId?: string;
  initialMessages?: UIMessage[];
  /** A question went off to the model: the conversation up to it, before any answer. */
  onSent?: (messages: UIMessage[]) => void;
  onSettled?: (messages: UIMessage[]) => void;
  searchNodes: (q: string) => Promise<NodeCandidate[]>;
  onAddNodeChip?: (c: NodeCandidate) => void;
  /** Model picker chip + popover, rendered in the composer — omitted entirely when absent. */
  modelPicker?: ModelPickerProps;
  /** Shown between the messages and the composer. */
  beforeComposer?: ReactNode;
}) {
  const { messages, sendMessage, regenerate, setMessages, status, stop, error } = useChat<UIMessage>(
    conversationId !== undefined ? { id: conversationId, messages: initialMessages, transport } : { transport },
  );
  const busy = status === 'submitted' || status === 'streaming';

  // Fire onSent as a turn starts, and onSettled once it completes (busy → ready), for the host to persist.
  // A tool call still without a result then never gets one (Stop, a failed turn), so it
  // is marked interrupted first, both here and in what is saved (#283).
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) {
      if (!wasBusy.current) onSent?.(messages);
      wasBusy.current = true;
      return;
    }
    if (wasBusy.current) {
      wasBusy.current = false;
      const settled = settleUnfinishedToolParts(messages);
      if (settled !== messages) setMessages(settled);
      onSettled?.(settled);
    }
  }, [busy, messages, onSent, onSettled, setMessages]);

  // Live refs so the unmount cleanup reads current values, not a stale closure.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const stopRef = useRef(stop);
  stopRef.current = stop;

  // M1: switching conversations remounts <Chat key={conversationId}>; if a turn is
  // in flight at unmount, the busy→ready effect never runs, so persist the partial
  // turn and abort the stream here instead of silently dropping it.
  useEffect(() => () => {
    if (wasBusy.current) {
      wasBusy.current = false;
      stopRef.current?.();
      onSettledRef.current?.(settleUnfinishedToolParts(messagesRef.current));
    }
  }, []);

  // Only the last message can still be streaming; elsewhere a call without a result is interrupted.
  const streamingId = busy ? messages[messages.length - 1]?.id : undefined;
  const renderPart = (part: ChatUIPart, i: number, message: ChatUIMessage): ReactNode => {
    // All the message's steps stand on one line, where the first of them is.
    if (isStep(part)) {
      if (message.parts.findIndex(isStep) !== i) return null;
      const streaming = message.id === streamingId;
      return <Steps key={i} steps={message.parts.filter(isStep)} now={streaming && !message.parts.some(answers) ? doingNow(message.parts) : null} settled={!streaming} onOpenPreview={onOpenPreview} />;
    }
    if (part.type === 'data-viz') {
      const d = (part as unknown as { data: { toolCallId: string; spec: VizSpec; collapsed?: boolean } }).data;
      if (replacedViews(message.parts).has(d.toolCallId)) return null;
      return <InlineVizCard key={d.toolCallId} spec={d.spec} collapsed={d.collapsed} onOpenPreview={onOpenPreview} onPin={onPinToBoard} />;
    }
    return null;
  };
  // Something always says what a running turn is doing (#400): the steps' own line until the answer has
  // something in it, then a line below, where the reader is, whenever the model goes back to work.
  const last = messages[messages.length - 1];
  const answering = last?.role === 'assistant' ? last.parts : [];
  const now = busy && (answering.some(answers) || !answering.some(isStep)) ? doingNow(answering) : null;

  return (
    <div className="vc-root">
      <div className="vc-messages">
        <Thread messages={messages as unknown as ChatUIMessage[]} renderPart={renderPart} onOpenPreview={onOpenPreview} />
        {now !== null && <div className="vc-thinking" aria-live="polite"><span className="spin" /> {now}…</div>}
        {error && <div className="vc-error" role="alert">⚠ {error.message}</div>}
        {!busy && last?.role === 'user' && (
          <div className="vc-unanswered">This question has no answer yet. <button type="button" onClick={() => void regenerate()}>Ask it again</button></div>
        )}
      </div>
      {beforeComposer}
      <Composer
        disabled={busy}
        streaming={busy}
        capped={false}
        searchNodes={searchNodes}
        onSend={(t) => void sendMessage({ text: t })}
        onStop={() => void stop()}
        onAddNodeChip={onAddNodeChip}
        onOpenPreview={onOpenPreview}
        modelPicker={modelPicker}
      />
    </div>
  );
}

/** Whether a part is the answer itself rather than a step towards it: text, or a view of notes. */
function answers(part: { type: string; text?: string }): boolean {
  return part.type === 'data-viz' || (part.type === 'text' && (part.text ?? '').trim() !== '');
}
