import { useState, useRef } from "react";
import { MAX_VIEW_TYPES } from "@vault/query-core";
import { useDismissOnOutside } from "./use-dismiss-on-outside.js";

/** Dropdown chip showing the current type lock, or the several types a view is limited to.
 *  With neither, renders "Mixed results" (unlocked state). A type's name picks it alone; its box
 *  (with onToggle) puts it beside the others or takes it out (#890).
 *  Clicking the chip toggles an inline menu listing availableTypes + an unlock option. */
export function TypeLockChip({
  lockedType,
  types = lockedType !== null ? [lockedType] : [],
  availableTypes,
  counts,
  onPick,
  onToggle,
  onUnlock,
}: {
  lockedType: string | null;
  types?: string[];
  availableTypes: string[];
  counts?: Record<string, number>;
  onPick: (type: string) => void;
  onToggle?: (type: string) => void;
  onUnlock: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useDismissOnOutside(wrapRef, open, () => setOpen(false));

  // Mirror the engine chip-strip logic: always include the view's own types in the menu.
  const menuTypes = Array.from(new Set([...types, ...availableTypes]));

  function handlePick(type: string) {
    setOpen(false);
    onPick(type);
  }

  function handleUnlock() {
    setOpen(false);
    onUnlock();
  }

  return (
    <div className="typelock-wrap" ref={wrapRef}>
      <button
        className="typelock-chip"
        aria-label="type lock"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="typelock-k">type:</span>{" "}
        <span className="typelock-v">
          {types.length > 0 ? types.join(", ") : "Mixed results"}
        </span>
        <span className="typelock-caret">▾</span>
      </button>

      {open && (
        <div className="typelock-menu" role="menu">
          {menuTypes.map((tn) => (
            <div key={tn} className="typelock-row" role="none">
              {onToggle && (
                <button
                  className="typelock-box"
                  role="menuitemcheckbox"
                  aria-checked={types.includes(tn)}
                  aria-label={`include ${tn}`}
                  title={types.includes(tn) ? `Leave out ${tn}` : types.length >= MAX_VIEW_TYPES ? `A view can show up to ${MAX_VIEW_TYPES} types` : `Also show ${tn}`}
                  disabled={!types.includes(tn) && types.length >= MAX_VIEW_TYPES}
                  onClick={() => onToggle(tn)}
                >
                  {types.includes(tn) ? "✓" : ""}
                </button>
              )}
              <button
                className="typelock-mi"
                role="menuitemradio"
                aria-checked={tn === lockedType}
                onClick={() => handlePick(tn)}
              >
                {tn}{counts?.[tn] != null ? <span className="typelock-count"> ({counts[tn]})</span> : null}
              </button>
            </div>
          ))}
          <hr className="typelock-sep" />
          <button
            className="typelock-mi typelock-unlock"
            role="menuitem"
            onClick={handleUnlock}
          >
            Unlock type
          </button>
        </div>
      )}
    </div>
  );
}
