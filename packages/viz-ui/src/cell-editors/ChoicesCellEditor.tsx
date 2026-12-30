import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { useFloatingMenu } from "@vault/chat-ui/select";
import type { CellEditorProps } from "./types.js";
import { AddChoice } from "./AddChoice.js";
import { itemsOf } from "./list-items.js";
import { useListEdit } from "./use-list-edit.js";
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
 * A click or Space ticks. Enter and Done save what is ticked, none included. Tab and a click elsewhere
 * save too, but not the same ones again, and Escape saves nothing (`useListEdit`). With something typed
 * in the box, Enter ticks the row it is on. "Add a choice…" after the last one adds one to the types the
 * host names, and ticks it.
 */
export function ChoicesCellEditor({ initial, field, types = [], onSubmit, onCancel, onStage, error }: CellEditorProps) {
  /** Added here. The field has them too once the views have read the types again. */
  const [added, setAdded] = useState<readonly string[]>([]);
  const listed = field.enum_values ?? [];
  const choices = [...listed, ...added.filter((value) => !listed.includes(value))];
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
  useFloatingMenu(wrapRef, menuRef);
  useLayoutEffect(() => {
    // The rows keep their height while typing narrows them: a menu above its field would come loose from it.
    if (rowsRef.current && findRef.current) rowsRef.current.style.height = `${rowsRef.current.offsetHeight}px`;
    focusList();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const edit = useListEdit({ had, same: sameOnes, onSubmit, onCancel, onStage, error });
  /** The name typed so far for a choice to add, or null while none is being added. */
  const [adding, setAdding] = useState<string | null>(null);
  const saving = useRef(false);
  // A choice on its way to the type is ticked when it lands: the menu waits for it.
  useDismissOnOutside(wrapRef, true, () => { if (!saving.current) edit.leave(picked); });
  const canAdd = types.length > 0;
  const lastRow = canAdd ? visible.length : visible.length - 1;
  const focusList = () => (findRef.current ?? rowsRef.current)?.focus({ preventScroll: true });

  const toggle = (option: string) =>
    setPicked((now) => (now.includes(option) ? now.filter((other) => other !== option) : [...now, option]));
  const moveTo = (row: number) => {
    setActive(row);
    if (row < visible.length) rowsRef.current?.children[row]?.scrollIntoView?.({ block: "nearest" });
  };
  const startAdding = () => setAdding(typed.trim());
  const take = (choice: string) => {
    setAdded((now) => (now.includes(choice) ? now : [...now, choice]));
    setPicked((now) => (now.includes(choice) ? now : [...now, choice]));
    setTyped("");
    stopAdding();
  };
  const stopAdding = () => { setAdding(null); focusList(); };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const row = visible[active];
    const onAdd = canAdd && active === visible.length;
    if (e.key === "ArrowDown") moveTo(Math.min(lastRow, active + 1));
    else if (e.key === "ArrowUp") moveTo(Math.max(0, active - 1));
    else if (e.key === " " && typed === "") { if (onAdd) startAdding(); else if (row !== undefined) toggle(row); }
    else if (e.key === "Enter") {
      e.stopPropagation();
      if (onAdd) startAdding();
      else if (wanted === "") edit.submit(picked, "enter");
      else if (row !== undefined) { toggle(row); setTyped(""); setActive(options.indexOf(row)); }
    } else if (e.key === "Escape") { e.stopPropagation(); edit.cancel(); }
    else {
      if (e.key === "Tab") edit.tab(picked);
      return;
    }
    e.preventDefault();
  };

  const activeId = active < visible.length ? `${id}-${active}` : canAdd ? `${id}-add` : undefined;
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
            aria-activedescendant={activeId}
            placeholder="Find a choice…"
            value={typed}
            onChange={(e) => { setTyped(e.target.value); setActive(0); }}
          />
        )}
        {edit.refused && <div className="cell-error-msg">{edit.refused}</div>}
        <div
          ref={rowsRef}
          id={id}
          className="cell-choices-rows"
          role="listbox"
          aria-label={field.label ?? field.name}
          aria-multiselectable="true"
          aria-activedescendant={activeId}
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
        {adding !== null ? (
          <AddChoice field={field} types={types} choices={choices} ticked={picked} start={adding}
            onSaving={(now) => { saving.current = now; }} onAdded={take} onClose={stopAdding} />
        ) : (
          <>
            {canAdd && (
              <button id={`${id}-add`} type="button" className="cell-choices-add" tabIndex={-1} data-active={active === visible.length ? "true" : "false"}
                onMouseMove={() => setActive(visible.length)} onMouseDown={(e) => { e.preventDefault(); startAdding(); }}>Add a choice…</button>
            )}
            <button type="button" className="cell-choices-done" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); edit.submit(picked); }}>Done</button>
          </>
        )}
      </div>
    </span>
  );
}
