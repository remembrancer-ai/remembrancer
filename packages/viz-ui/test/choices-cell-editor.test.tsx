// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Schema, SchemaField } from "@vault/query-core";
import { ChoicesCellEditor, editorForField, EnumCellEditor, TextCellEditor } from "../src/cell-editors/index.js";
import { editorFields } from "../src/NoteEditor.js";

afterEach(cleanup);

const role = (choices: string[] = ["Musician", "Author", "Actor"]): SchemaField =>
  ({ name: "role", type: "list", list_item_type: "enum", required: false, default_value: null, enum_values: choices, ui: null });
const MANY = ["Actor", "Athlete", "Author", "Beekeeper", "Dancer", "Gardener", "Historian", "Musician", "Painter"];

function open(initial: unknown, { field = role(), onStage, error }: { field?: SchemaField; onStage?: (raw: unknown) => void; error?: unknown } = {}) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const drawn = (why?: unknown) => (
    <div>
      <p>elsewhere</p>
      <ChoicesCellEditor initial={initial} field={field} onSubmit={onSubmit} onCancel={onCancel} onStage={onStage} error={why} />
    </div>
  );
  const { rerender } = render(drawn(error));
  const keys = () => screen.queryByRole("textbox") ?? screen.getByRole("listbox");
  return {
    onSubmit, onCancel, refuse: (message: string) => rerender(drawn({ message })),
    rows: () => screen.getAllByRole("option").map((row) => `${row.getAttribute("aria-selected") === "true" ? "x" : "-"} ${row.textContent}`),
    tick: (name: string) => fireEvent.mouseDown(screen.getByRole("option", { name })),
    press: (key: string) => fireEvent.keyDown(keys(), { key }),
    type: (value: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value } }),
    leave: () => fireEvent.pointerDown(screen.getByText("elsewhere")),
  };
}

describe("ChoicesCellEditor (#1077)", () => {
  it("lists the field's choices in their order, with what the list holds ticked", () => {
    expect(open(["Actor"]).rows()).toEqual(["- Musician", "- Author", "x Actor"]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("ticks several, and saves them as a list when left", () => {
    const { tick, leave, onSubmit } = open(["Actor"]);
    tick("Author");
    tick("Musician");
    expect(onSubmit).not.toHaveBeenCalled();
    leave();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["Actor", "Author", "Musician"]);
  });

  it("left with the same ones ticked, it saves nothing", () => {
    const { tick, leave, onSubmit, onCancel } = open(["Actor", "Author"]);
    tick("Actor");
    tick("Actor");
    leave();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("with none left ticked, it clears the field", () => {
    const { tick, onSubmit } = open(["Actor"]);
    tick("Actor");
    fireEvent.mouseDown(screen.getByRole("button", { name: "Done" }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("Done saves none ticked too, which clears the list of several rows; a click elsewhere doesn't", () => {
    const rows = open(null);
    fireEvent.mouseDown(screen.getByRole("button", { name: "Done" }));
    expect(rows.onSubmit).toHaveBeenCalledExactlyOnceWith(null);
    cleanup();
    const again = open(null);
    again.leave();
    expect(again.onSubmit).not.toHaveBeenCalled();
    expect(again.onCancel).toHaveBeenCalledTimes(1);
  });

  it("is worked by key: arrows move, Space ticks, Enter saves, Escape doesn't", () => {
    const first = open([]);
    first.press("ArrowDown");
    first.press(" ");
    first.press("Enter");
    expect(first.onSubmit).toHaveBeenCalledExactlyOnceWith(["Author"], { via: "enter" });
    cleanup();
    const second = open([]);
    second.press(" ");
    second.press("Escape");
    expect(second.onSubmit).not.toHaveBeenCalled();
    expect(second.onCancel).toHaveBeenCalledTimes(1);
  });

  it("finds a choice by typing when there are many: Enter ticks it, and saves once nothing is typed", () => {
    const { type, press, rows, onSubmit } = open([], { field: role(MANY) });
    type("ga");
    expect(rows()).toEqual(["- Gardener"]);
    press("Enter");
    expect(rows()).toContain("x Gardener");
    expect(onSubmit).not.toHaveBeenCalled();
    type("xyz");
    expect(screen.getByText("No choice has “xyz” in it.")).toBeTruthy();
    press("Enter");
    expect(onSubmit).not.toHaveBeenCalled();
    type("");
    press("Enter");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["Gardener"], { via: "enter" });
  });

  it("lists a value that is no choice too, so it can be taken out", () => {
    const { rows, tick, leave, onSubmit } = open(["Drummer", "Actor"]);
    expect(rows()).toEqual(["- Musician", "- Author", "x Actor", "x Drummernot one of the choices"]);
    tick("Drummer not one of the choices");
    leave();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["Actor"]);
  });

  it("refused, it says why and stays open; the same ones aren't sent again, others are", () => {
    const { tick, leave, refuse, onSubmit, onCancel } = open(["Drummer"]);
    tick("Actor");
    leave();
    refuse("“Drummer” isn't one of the choices.");
    expect(screen.getByText("“Drummer” isn't one of the choices.")).toBeTruthy();
    leave();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    tick("Drummer not one of the choices");
    leave();
    expect(onSubmit).toHaveBeenLastCalledWith(["Actor"]);
  });

  it("hands its value over on Tab in a new row, and saves on Tab elsewhere", () => {
    const onStage = vi.fn();
    const draft = open(undefined, { onStage });
    draft.press(" ");
    draft.press("Tab");
    expect(onStage).toHaveBeenCalledExactlyOnceWith(["Musician"]);
    cleanup();
    const row = open([]);
    row.press(" ");
    row.press("Tab");
    expect(row.onSubmit).toHaveBeenCalledExactlyOnceWith(["Musician"]);
  });
});

describe("editorForField", () => {
  it("gives a list of choices its choices, and a list without any a text box", () => {
    expect(editorForField(role())).toBe(ChoicesCellEditor);
    expect(editorForField(role([]))).toBe(TextCellEditor);
    expect(editorForField({ ...role(), list_item_type: "string" })).toBe(TextCellEditor);
    expect(editorForField({ ...role(), type: "enum" })).toBe(EnumCellEditor);
  });
});

it("editorFields offers the choices of each of the node's types", () => {
  const type = (name: string, choices: string[]): Schema => ({ name, display_name: null, fields: [role(choices)] });
  const schemas = new Map([["person", type("person", ["Author", "Actor"])], ["company", type("company", ["Actor", "Publisher"])]]);
  expect(editorFields(["person", "company"], schemas, [])[0]!.enum_values).toEqual(["Author", "Actor", "Publisher"]);
  expect(schemas.get("person")!.fields[0]!.enum_values).toEqual(["Author", "Actor"]);
});
