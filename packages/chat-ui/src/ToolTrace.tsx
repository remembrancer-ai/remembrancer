import { useState } from 'react';
import { envelopeMs, envelopeWarnings } from './envelope.js';
import { Icon } from './Icon.js';
import { INTERRUPTED_TEXT, stepFailed, stepInterrupted, stepName, type DynamicToolPart } from './step-words.js';

/** `settled`: the part's message is no longer streaming, so a call still without a
 *  result will never get one. It shows as interrupted, not as working (#283). */
export function ToolTrace({ part, settled = false }: { part: DynamicToolPart; settled?: boolean }) {
  const [open, setOpen] = useState(false);
  const unfinished = part.state === 'input-streaming' || part.state === 'input-available';
  const running = unfinished && !settled;
  const interrupted = (unfinished && settled) || stepInterrupted(part);
  const failed = stepFailed(part);
  const warnings = part.state === 'output-available' ? envelopeWarnings(part.output) : [];
  const ms = envelopeMs(part.output);
  const detail = [
    `Tool: ${part.toolName}`,
    ms !== undefined ? `Duration: ${ms} ms` : null,
    warnings.length
      ? `Warnings:\n${warnings.map((warning) => `${warning.code}: ${warning.message}`).join('\n')}`
      : null,
    `Input:\n${JSON.stringify(part.input, null, 2)}`,
    `Output:\n${
      part.state === 'output-error'
        ? part.errorText
        : interrupted
          ? INTERRUPTED_TEXT
          : JSON.stringify(part.output, null, 2)
    }`,
  ].filter((line): line is string => line !== null).join('\n\n');
  return (
    <div className="toolcall">
      <div
        className="tc-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!open); } }}
      >
        <span className={`tc-name${failed ? ' err' : ''}`}>{stepName(part)}</span>
        {warnings.length > 0 && (
          <span className="chip" title={warnings.map((warning) => warning.message).join('\n')}>
            {warnings.length} {warnings.length === 1 ? 'warning' : 'warnings'}
          </span>
        )}
        <span className="tc-status">
          {running
            ? <><span className="spin" /><span>Working…</span></>
            : interrupted
              ? <span className="err">Interrupted</span>
            : failed
              ? <span className="err">Failed</span>
              : <span className="ok">Done</span>}
          <Icon name="chevron" className={open ? 'chev open' : 'chev'} />
        </span>
      </div>
      {open && (
        <div className="tc-detail">
          <strong>Technical details</strong>
          <pre>{detail}</pre>
        </div>
      )}
    </div>
  );
}
