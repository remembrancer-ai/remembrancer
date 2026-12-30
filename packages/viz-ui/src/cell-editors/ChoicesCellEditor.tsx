import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useFloatingMenu } from "@vault/chat-ui/select";
import type { CellEditorProps } from "./types.js";
import { itemsOf } from "./list-text.js";
import { Icon } from "../icon.js";
import { useDismissOnOutside } from "../use-dismiss-on-outside.js";

/** From this many choices on, the menu has a box to find one by typing. */
const FIND_FROM = 9;

const sameOnes = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value) => b.includes(value));

/**
 * ChoicesCellEditor — a list of choices (#1077): the value being changed, where it was, with a menu of
 * the field's enum_values to tick floating under it. The value stays as it was until it is saved, so a
 * table's columns keep their widths under the menu. A value the list holds that is no choice is listed
 * too and says so, or it could not be taken out.
 *
 * A click or Space ticks. Enter and Done save what is ticked, none included: that is how the bar for
 * several rows clears a list. Tab and a click elsewhere save too, but not the same ones again, and
 * Escape saves nothing. With something typed in the box, Enter ticks the row it is on.
 */
export function ChoicesCellEditor({ initial, field, onSubmit, onCancel, onStage, error }: CellEditorProps) {
  const choices = field.enum_values ?? [];
  const [had] = useState(() => itemsOf(initial).map(String));
  const [picked, setPicked] = useState(had);
  const [typed, setTyped] = useState("");
  const [active, setActive] = useState(0);
  const options = [...choices, ...had.filter((value) => !choices.includes(value))];
  const finds = options.length >= FIND_FROM;
  const wanted = typed.trim().toLowerCase();
  const visible = options.filter((value) => value.toLowerCase().includes(wanted));

  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const sent = useRef<readonly string[] | null>(null);
  // Refused: what is ticked can be changed and sent again, or left.
  useEffect(() => { if (error) done.current = false; }, [error]);

  useFloatingMenu(wrapRef, menuRef);
  useLayoutEffect(() => {
    // The rows keep their height while typing narrows them: a menu above its field would come loose from it.
    if (rowsRef.current && findRef.current) rowsRef.current.style.height = `${rowsRef.current.offsetHeight}px`;
    (findRef.current ?? rowsRef.current)?.focus({ preventScroll: true });
  }, []);

  const value = picked.length > 0 ? picked : null;
  const submit = (via?: "enter") => {
    if (done.current) return;
    done.current = true;
    sent.current = picked;
    if (via) onSubmit(value, { via }); else onSubmit(value);
  };
  const cancel = () => {
    if (done.current) return;
    done.current = true;
    onCancel();
  };
  /** As a text box is left: the same ones again save nothing, and what was refused isn't sent twice. */
  const leave = () => {
    if (sent.current && sameOnes(sent.current, picked)) return;
    if (!onStage && sameOnes(had, picked)) cancel();
    else submit();
  };
  useDismissOnOutside(wrapRef, true, leave);

  const toggle = (option: string) =>
    setPicked((now) => (now.includes(option) ? now.filter((other) => other !== option) : [...now, option]));
  const moveTo = (row: number) => {
    setActive(row);
    rowsRef.current?.children[row]?.scrollIntoView?.({ block: "nearest" });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const row = visible[active];
    if (e.key === "ArrowDown") moveTo(Math.min(visible.length - 1, active + 1));
    else if (e.key === "ArrowUp") moveTo(Math.max(0, active - 1));
    else if (e.key === " " && typed === "") { if (row !== undefined) toggle(row); }
    else if (e.key === "Enter") {
      e.stopPropagation();
      if (wanted === "") submit("enter");
      else if (row !== undefined) { toggle(row); setTyped(""); setActive(options.indexOf(row)); }
    } else if (e.key === "Escape") { e.stopPropagation(); cancel(); }
    else {
      // Tab goes on to the table, which opens the next cell. A new row's cell only hands its value over.
      if (e.key === "Tab") { if (onStage) { done.current = true; onStage(value); } else leave(); }
      return;
    }
    e.preventDefault();
  };

  const refused = error && typeof error === "object" && "message" in error ? String(error.message) : null;

  return (
    <span ref={wrapRef} className="cell-enum-edit">
      {had.length === 0 ? <span className="cell-enum-none">Choose…</span> : <span>{had.join(", ")}</span>}
      <div ref={menuRef} className="cell-popover cell-popover-float cell-choices-menu" popover="manual" onKeyDown={handleKeyDown}>
        {finds && (
          <input
            ref={findRef}
            type="text"
            className="cell-choices-find"
            aria-label="Find a choice"
            aria-controls={id}
            aria-activedescendant={visible.length > 0 ? `${id}-${active}` : undefined}
            placeholder="Find a choice…"
            value={typed}
            onChange={(e) => { setTyped(e.target.value); setActive(0); }}
          />
        )}
        {refused && <div className="cell-error-msg">{refused}</div>}
        <div
          ref={rowsRef}
          id={id}
          className="cell-choices-rows"
          role="listbox"
          aria-label={field.label ?? field.name}
          aria-multiselectable="true"
          aria-activedescendant={visible.length > 0 ? `${id}-${active}` : undefined}
          tabIndex={finds ? -1 : 0}
        >
          {visible.map((option, i) => (
            <div
              key={option}
              id={`${id}-${i}`}
              className="opt"
              role="option"
              aria-selected={picked.includes(option)}
              data-active={i === active ? "true" : "false"}
              onMouseMove={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); toggle(option); }}
            >
              <span className="cell-tick" data-on={picked.includes(option) ? "" : undefined}><Icon name="b-check" /></span>
              {option}
              {!choices.includes(option) && <span className="meta">not one of the choices</span>}
            </div>
          ))}
          {visible.length === 0 && <div className="empty">No choice has “{typed.trim()}” in it.</div>}
        </div>
        <button type="button" className="cell-choices-done" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); submit(); }}>Done</button>
      </div>
    </span>
  );
}
