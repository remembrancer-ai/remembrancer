import React, { useEffect, useRef, useState } from "react";
import type { CellEditorProps } from "./types.js";
import { StatusPill } from "../StatusPill.js";
import { useDismissOnOutside } from "../use-dismiss-on-outside.js";
import { useFloatingMenu } from "../use-floating-menu.js";
import { useStatusScale } from "../viz-client-context.js";
import { isStatus } from "../viz-state.js";

function enumSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

/**
 * EnumCellEditor — the value being changed, where it was, with a menu of the field's enum_values and a
 * Clear row floating under it. ArrowUp/Down navigate, Enter→submit selected, Escape or a click
 * elsewhere→cancel. Clicking an option directly submits it.
 */
export function EnumCellEditor({ initial, field, onSubmit, onCancel }: CellEditorProps) {
  const options = field.enum_values ?? [];
  const currentStr = initial == null ? "" : String(initial);
  const initialIndex = options.indexOf(currentStr);
  // Moved by the keys and by the mouse moving, not by the menu opening under a mouse that is still.
  const [activeIdx, setActiveIdx] = useState(initialIndex >= 0 ? initialIndex : 0);
  const scale = useStatusScale();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useFloatingMenu(wrapRef, listRef);
  useDismissOnOutside(wrapRef, true, onCancel);

  useEffect(() => {
    listRef.current?.focus({ preventScroll: true });
  }, []);

  const drawn = (value: string) => (isStatus(value, scale)
    ? <StatusPill value={value} />
    : <span className="cell-enum" data-v={enumSlug(value)}>{value}</span>);

  // Total navigable rows: enum values + the "Clear value" row at index options.length
  const totalRows = options.length + 1;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(totalRows - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeIdx === options.length) {
        // Clear row selected
        onSubmit(null, { via: "enter" });
      } else {
        const opt = options[activeIdx];
        if (opt != null) onSubmit(opt, { via: "enter" });
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <span ref={wrapRef} className="cell-enum-edit">
      {currentStr === "" ? <span className="cell-enum-none">Choose…</span>
        : isStatus(currentStr, scale) ? <StatusPill value={currentStr} />
        : <span className="mono">{currentStr}</span>}
      <div
        ref={listRef}
        className="cell-popover cell-popover-float"
        popover="manual"
        role="listbox"
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        {options.map((opt, i) => (
          <div
            key={opt}
            className="opt"
            role="option"
            aria-selected={i === activeIdx}
            data-active={i === activeIdx ? "true" : "false"}
            onMouseMove={() => setActiveIdx(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onSubmit(opt);
            }}
          >
            {drawn(opt)}
          </div>
        ))}
        <div
          className="new"
          data-active={activeIdx === options.length ? "true" : "false"}
          onMouseMove={() => setActiveIdx(options.length)}
          onMouseDown={(e) => {
            e.preventDefault();
            onSubmit(null);
          }}
        >
          Clear value
        </div>
      </div>
    </span>
  );
}
