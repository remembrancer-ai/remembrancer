import React, { useEffect, useRef } from "react";
import type { CellEditorProps } from "./types.js";

const OPTIONS = [
  { value: true, label: "true" },
  { value: false, label: "false" },
  { value: null, label: "clear" },
] as const;

/**
 * BoolCellEditor — a segmented true/false/clear (null) control.
 * Submits on click. The value it has gets the focus; the arrows go between the three, Enter or Space
 * picks one, Escape→cancel.
 */
export function BoolCellEditor({ initial, onSubmit, onCancel }: CellEditorProps) {
  const ref = useRef<HTMLDivElement>(null);
  const now = OPTIONS.findIndex(({ value }) => value === (typeof initial === "boolean" ? initial : null));
  const focus = (index: number) => (ref.current?.children[index] as HTMLElement | undefined)?.focus({ preventScroll: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { focus(now); }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (step !== 0) {
      e.preventDefault();
      focus([...e.currentTarget.children].indexOf(e.target as Element) + step);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div className="cell-bool-seg" ref={ref} onKeyDown={handleKeyDown}>
      {OPTIONS.map(({ value, label }) => (
        <button
          key={label}
          type="button"
          className={`cell-bool-opt${value === null ? " cell-bool-clear" : ""}`}
          onClick={() => onSubmit(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
