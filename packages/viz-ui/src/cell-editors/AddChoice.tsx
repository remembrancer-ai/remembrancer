import React, { useEffect, useRef, useState } from "react";
import type { SchemaField } from "@vault/query-core";
import { useVizClient } from "../viz-client-context.js";
import { addChoice, choicePlace } from "./add-choice.js";

/**
 * AddChoice — the box at the end of a list of choices that names a new one (#1077). It says first where
 * the choice goes: to one type's own choices, or to the field's, which other types may use too. One that
 * is there already, whatever its case, is only ticked. Refused, it says why and keeps what was typed.
 */
export function AddChoice({ field, types, choices, ticked, start, onSaving, onAdded, onClose }: {
  field: SchemaField;
  types: readonly string[];
  /** The choices there are, without the values the node has that are none. */
  choices: readonly string[];
  ticked: readonly string[];
  start: string;
  /** Hears when the choice is on its way and when it has landed or was refused. */
  onSaving: (saving: boolean) => void;
  onAdded: (choice: string) => void;
  onClose: () => void;
}) {
  const client = useVizClient();
  const [text, setText] = useState(start);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [goes, setGoes] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  const name = field.label ?? field.name;

  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    live.current = true;
    choicePlace(client, field.name, types, ticked).then(
      ({ type }) => { if (live.current) setGoes(type === null ? `Adds it to ${name} for every type that uses these choices.` : `Adds it to ${name} for the type ${type} only.`); },
      () => { /* Said when it is added, if it is still so. */ },
    );
    return () => { live.current = false; };
  // Read once, as the box opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const add = async (): Promise<void> => {
    const choice = text.trim();
    if (choice === "" || saving) return;
    const known = choices.find((other) => other.toLowerCase() === choice.toLowerCase());
    if (known !== undefined) { onAdded(known); return; }
    setSaving(true);
    onSaving(true);
    try {
      await addChoice(client, field.name, types, ticked, choice);
      onSaving(false);
      if (live.current) onAdded(choice);
    } catch (failure) {
      onSaving(false);
      if (!live.current) return;
      setSaving(false);
      setRefused(`Not added: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // The menu's own keys would tick, save or close it.
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && e.target === box.current) void add();
    else if (e.key === "Escape") { if (!saving) onClose(); }
    else return;
    e.preventDefault();
  };

  return (
    <div className="cell-choices-new" onKeyDown={handleKeyDown} aria-busy={saving || undefined}>
      <input ref={box} type="text" className="cell-choices-find" aria-label="New choice" placeholder="Name the new choice"
        value={text} readOnly={saving} onChange={(e) => { setText(e.target.value); setRefused(null); }} />
      {refused ? <div className="cell-error-msg" role="alert">{refused}</div> : goes && <div className="cell-choices-goes">{goes}</div>}
      <div className="cell-choices-ends">
        <button type="button" className="cell-choices-done" disabled={saving || text.trim() === ""} onClick={() => void add()}>{saving ? "Adding…" : "Add choice"}</button>
        <button type="button" className="cell-choices-done" disabled={saving} onClick={onClose}>Back</button>
      </div>
    </div>
  );
}
