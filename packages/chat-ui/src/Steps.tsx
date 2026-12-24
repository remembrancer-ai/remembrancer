import { useState } from 'react';
import type { PreviewRef } from './preview-ref.js';
import type { ChatUIPart } from './types.js';
import { Icon } from './Icon.js';
import { MessageMarkdown } from './MessageMarkdown.js';
import { isToolPart, stepsLine } from './step-words.js';
import { ToolTrace } from './ToolTrace.js';

/** Whether a part is one of the model's steps: a tool call, or reasoning with something in it. Stored
 *  messages and some providers carry empty reasoning, which would only be noise. */
export function isStep(part: ChatUIPart): boolean {
  return isToolPart(part) || (part.type === 'reasoning' && (part.text ?? '').trim() !== '');
}

/** What the model did on the way to its answer, on one quiet line the reader can open: its reasoning and
 *  its tool calls, in order.
 *  `now`: what it is doing at this moment ("Searching your notes"), shown instead of the summary.
 *  `settled`: the message is no longer streaming, so a call without a result will never get one (#283). */
export function Steps({ steps, now = null, settled = false, onOpenPreview }: {
  steps: readonly ChatUIPart[];
  now?: string | null;
  settled?: boolean;
  onOpenPreview?: (ref: PreviewRef) => void;
}) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(!open);
  return (
    <div className="steps">
      <div
        className="st-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
      >
        {now === null ? <Icon name="chevron" className={open ? 'chev open' : 'chev'} /> : <span className="spin" />}
        <span className="st-line" aria-live="polite">{now === null ? stepsLine(steps) : `${now}…`}</span>
      </div>
      {open && (
        <div className="st-body">
          {steps.map((step, i) => (isToolPart(step)
            ? <ToolTrace key={i} part={step} settled={settled} />
            : <div key={i} className="st-thought"><MessageMarkdown text={(step.text ?? '').trim()} onOpenPreview={onOpenPreview} /></div>))}
        </div>
      )}
    </div>
  );
}
