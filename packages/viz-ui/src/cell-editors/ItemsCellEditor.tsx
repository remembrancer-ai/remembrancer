import React, { useEffect, useId, useRef, useState } from "react";
import { useFloatingMenu } from "@vault/chat-ui/select";
import type { CellEditorProps } from "./types.js";
import { itemsOf, itemText, withWords, wordFor } from "./list-items.js";
import { useListEdit } from "./use-list-edit.js";
import { useDismissOnOutside } from "../use-dismiss-on-outside.js";
import { useVizClient } from "../viz-client-context.js";

/** Values read of the field, most used first, and how many of them are offered at a time. */
const READ = 500;
const OFFERED = 6;

interface Used { value: unknown; text: string; count: number }

/** The values nodes have in the field. None until they are read, or when they can't be: they only help. */
function useUsedValues(field: string): readonly Used[] {
  const client = useVizClient();
  const [used, setUsed] = useState<readonly Used[]>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const reply = await client.listFieldValues({ field_name: field, list_items: true, limit: READ });
      if (live && reply?.ok) setUsed(reply.data.values.filter(({ value }) => typeof value !== "object").map(({ value, count }) => ({ value, count, text: itemText(value) })));
    })().catch(() => {});
    return () => { live = false; };
  }, [client, field]);
  return used;
}

const sameItems = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, i) => itemText(item) === itemText(b[i]));

/**
 * ItemsCellEditor — a list of words or numbers (#1077): the value being changed, where it was, with its
 * items floating under it. Each is shown whole and removed whole, so one with a comma of its own stays
 * one. New ones are typed in the box: Enter or a comma adds, and what other nodes have in the field is
 * offered while typing, so "garden" and "gardens" don't both come about.
 *
 * Enter in an empty box and Done save the items. Tab and a click elsewhere save too, what is still in
 * the box included, but not the same items again, and Escape saves nothing.
 */
export function ItemsCellEditor({ initial, field, onSubmit, onCancel, onStage, error }: CellEditorProps) {
  const [had] = useState(() => itemsOf(initial));
  const [items, setItems] = useState(had);
  const [text, setText] = useState("");
  /** The offer the arrows are at; none until they are used, so Enter adds what was typed. */
  const [active, setActive] = useState(-1);
  const clean = wordFor(field.name);
  const wanted = clean(text).toLowerCase();
  const offers = useUsedValues(field.name)
    .filter((used) => wanted !== "" && used.text.toLowerCase().includes(wanted) && !items.some((item) => itemText(item) === used.text))
    .sort((a, b) => Number(b.text.toLowerCase().startsWith(wanted)) - Number(a.text.toLowerCase().startsWith(wanted)))
    .slice(0, OFFERED);

  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLInputElement>(null);
  useFloatingMenu(wrapRef, menuRef);
  useEffect(() => { boxRef.current?.focus({ preventScroll: true }); }, []);

  const edit = useListEdit({ had, same: sameItems, onSubmit, onCancel, onStage, error });
  const all = (): unknown[] => withWords(items, text, clean);
  useDismissOnOutside(wrapRef, true, () => edit.leave(all()));

  const type = (next: string) => { setText(next); setActive(-1); };
  const add = (typed: string) => { setItems(withWords(items, typed, clean)); type(""); };
  const pick = (offer: Used) => { setItems([...items, offer.value]); type(""); };
  const remove = (at: number) => setItems(items.filter((_, i) => i !== at));

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") setActive(Math.min(offers.length - 1, active + 1));
    else if (e.key === "ArrowUp") setActive(Math.max(-1, active - 1));
    else if (e.key === "Enter") {
      e.stopPropagation();
      if (offers[active]) pick(offers[active]);
      else if (text.trim() !== "") add(text);
      else edit.submit(items, "enter");
    } else if (e.key === "Escape") { e.stopPropagation(); edit.cancel(); }
    else {
      if (e.key === "Backspace" && text === "" && items.length > 0) remove(items.length - 1);
      if (e.key === "Tab") edit.tab(all());
      return;
    }
    e.preventDefault();
  };

  const name = field.label ?? field.name;
  return (
    <span ref={wrapRef} className="cell-enum-edit">
      {had.length === 0 ? <span className="cell-enum-none">Add…</span> : <span>{had.map(itemText).join(", ")}</span>}
      <div ref={menuRef} className="cell-popover cell-popover-float cell-choices-menu" popover="manual">
        {items.length > 0 && (
          <div className="ref-list-chips cell-items">
            {items.map((item, i) => (
              <span className="ref-list-chip" key={`${i}:${itemText(item)}`}>
                <span className="ref-list-chip-label" title={itemText(item)}>{itemText(item)}</span>
                {/* The box keeps the focus: more can be typed right after. */}
                <button type="button" className="ref-list-chip-x" tabIndex={-1} aria-label={`Remove ${itemText(item)}`}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => remove(i)}>×</button>
              </span>
            ))}
          </div>
        )}
        <input
          ref={boxRef}
          type="text"
          inputMode={field.list_item_type === "number" ? "decimal" : undefined}
          className="cell-choices-find"
          role="combobox"
          aria-label={`Add to ${name}`}
          aria-autocomplete="list"
          aria-expanded={offers.length > 0}
          aria-controls={id}
          aria-activedescendant={offers[active] ? `${id}-${active}` : undefined}
          placeholder="Add, then Enter"
          value={text}
          onChange={(e) => (e.target.value.includes(",") ? add(e.target.value) : type(e.target.value))}
          onKeyDown={handleKeyDown}
        />
        {edit.refused && <div className="cell-error-msg">{edit.refused}</div>}
        {offers.length > 0 && (
          <div id={id} className="cell-choices-rows" role="listbox" aria-label="Used on other nodes">
            {offers.map((offer, i) => (
              <div key={offer.text} id={`${id}-${i}`} className="opt" role="option" aria-selected={i === active} data-active={i === active ? "true" : "false"}
                onMouseMove={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(offer); }}>
                <span className="cell-offer">{offer.text}</span>
                <span className="meta">{offer.count === 1 ? "1 node" : `${offer.count} nodes`}</span>
              </div>
            ))}
          </div>
        )}
        <button type="button" className="cell-choices-done" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); edit.submit(all()); }}>Done</button>
      </div>
    </span>
  );
}
