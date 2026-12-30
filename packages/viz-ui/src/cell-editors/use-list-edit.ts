import { useEffect, useRef } from "react";
import type { CellEditorProps } from "./types.js";

/**
 * How a list's editor is left (#1077), whether its items are ticked or typed. Enter and Done save what it
 * holds, nothing included: that is how the bar for several rows clears a list. Leaving it any other way
 * saves too, but not the same items again, nor what was just refused. A list with nothing in it goes out
 * as null: the field is cleared.
 */
export function useListEdit<T>({ had, same, onSubmit, onCancel, onStage, error }:
  { had: readonly T[]; same: (a: readonly T[], b: readonly T[]) => boolean } & Pick<CellEditorProps, "onSubmit" | "onCancel" | "onStage" | "error">) {
  const done = useRef(false);
  const sent = useRef<readonly T[] | null>(null);
  // Refused: what the editor holds can be changed and sent again, or left.
  useEffect(() => { if (error) done.current = false; }, [error]);

  const valueOf = (items: readonly T[]): T[] | null => (items.length > 0 ? [...items] : null);
  const once = (act: () => void): void => {
    if (done.current) return;
    done.current = true;
    act();
  };
  const submit = (items: readonly T[], via?: "enter"): void => once(() => {
    sent.current = items;
    if (via) onSubmit(valueOf(items), { via }); else onSubmit(valueOf(items));
  });
  const cancel = (): void => once(onCancel);
  const leave = (items: readonly T[]): void => {
    if (sent.current && same(sent.current, items)) return;
    if (!onStage && same(had, items)) cancel();
    else submit(items);
  };
  /** Tab goes on to the table, which opens the next cell. A new row's cell only hands its value over. */
  const tab = (items: readonly T[]): void => {
    if (onStage) once(() => onStage(valueOf(items)));
    else leave(items);
  };
  const refused = error && typeof error === "object" && "message" in error ? String(error.message) : null;
  return { submit, cancel, leave, tab, refused };
}
