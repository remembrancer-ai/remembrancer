// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Client, Schema, SchemaField } from "@vault/query-core";
import { ChoicesCellEditor, editorForField, EnumCellEditor, ItemsCellEditor, TextCellEditor } from "../src/cell-editors/index.js";
import { editorFields } from "../src/NoteEditor.js";
import { schemasVersion } from "../src/schemas-changed.js";
import { VizTable } from "../src/VizTable.js";
import { VizClientProvider } from "../src/viz-client-context.js";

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

/** An Engine with a type "contact" that has its own choices for role, and types "person" and "band" that use the field's. */
function engine({ refuse, own = ["Musician", "Author", "Actor"], shared = ["Friend", "Musician"] }: { refuse?: unknown; own?: string[]; shared?: string[] } = {}) {
  const field = (enum_values: string[], enum_values_override: string[] | null) => ({ ...role(enum_values), enum_values_override });
  const ok = (data: unknown) => ({ ok: true, data, warnings: [] });
  const written = refuse ? { ok: false, error: refuse, warnings: [] } : ok({ operation_id: "op" });
  const client = {
    describeSchema: vi.fn(async (name: string) => (name === "undefined-type" ? { ok: false, error: { code: "NOT_FOUND", message: "no such type" }, warnings: [] } : ok(name === "note" ? { name, display_name: null, fields: [] } : name === "contact"
      ? { name, display_name: null, fields: [field(own, own)], classification: { fields: { role: { available: true, definition_hash: "own", global_definition_hash: "shared" } } } }
      : { name, display_name: null, fields: [field(shared, null)] }))),
    describeGlobalField: vi.fn(async () => ok({ name: "role", enum_values: shared, enum_groups_hash: "shared" })),
    updateSchema: vi.fn(async () => written),
    updateGlobalField: vi.fn(async () => written),
  };
  return client;
}

function openWith(client: ReturnType<typeof engine>, types: string[], initial: unknown = [], field = role()) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  render(
    <VizClientProvider client={client as unknown as Client}>
      <p>elsewhere</p>
      <ChoicesCellEditor initial={initial} field={field} types={types} onSubmit={onSubmit} onCancel={onCancel} />
    </VizClientProvider>,
  );
  const name = () => screen.getByRole("textbox", { name: "New choice" }) as HTMLInputElement;
  return {
    onSubmit, onCancel, name,
    ask: () => fireEvent.mouseDown(screen.getByRole("button", { name: "Add a choice…" })),
    call: (value: string, key = "Enter") => { fireEvent.change(name(), { target: { value } }); fireEvent.keyDown(name(), { key }); },
    ticked: () => screen.getAllByRole("option").filter((row) => row.getAttribute("aria-selected") === "true").map((row) => row.textContent),
    closed: () => waitFor(() => expect(screen.queryByRole("textbox", { name: "New choice" })).toBeNull()),
    leave: () => fireEvent.pointerDown(screen.getByText("elsewhere")),
  };
}

describe("Add a choice… (#1077)", () => {
  it("adds it to the type's own choices, says so before, ticks it, and has the views read the type again", async () => {
    const client = engine();
    const before = schemasVersion();
    const { ask, call, closed, ticked, leave, onSubmit } = openWith(client, ["contact"], ["Actor"]);
    ask();
    await screen.findByText("Adds it to role for the type contact only.");
    call(" Drummer ");
    await closed();
    expect(client.updateSchema).toHaveBeenCalledExactlyOnceWith({ name: "contact", update_field_claims: [{
      field: "role", enum_values_override: ["Musician", "Author", "Actor", "Drummer"], expected_enum_groups_hash: "own", expected_global_enum_groups_hash: "shared",
    }] });
    expect(client.updateGlobalField).not.toHaveBeenCalled();
    expect(schemasVersion()).toBe(before + 1);
    expect(ticked()).toEqual(["Actor", "Drummer"]);
    leave();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["Actor", "Drummer"]);
  });

  it("adds it to the field when the type uses the field's choices", async () => {
    const client = engine();
    const { ask, call, closed } = openWith(client, ["person"], [], role(["Friend", "Musician"]));
    ask();
    await screen.findByText("Adds it to role for every type that uses these choices.");
    call("Drummer");
    await closed();
    expect(client.updateGlobalField).toHaveBeenCalledExactlyOnceWith({ name: "role", enum_values: ["Friend", "Musician", "Drummer"], expected_enum_groups_hash: "shared" });
    expect(client.updateSchema).not.toHaveBeenCalled();
  });

  it("on a node of several types, adds it where what is ticked is a choice, for Engine takes no mix of two types'", async () => {
    const client = engine();
    const { ask, call, closed } = openWith(client, ["undefined-type", "note", "contact", "person"], ["Friend"], role(["Musician", "Author", "Actor", "Friend"]));
    ask();
    call("Drummer");
    await closed();
    expect(client.updateGlobalField).toHaveBeenCalledTimes(1);
    expect(client.updateSchema).not.toHaveBeenCalled();
  });

  it("makes a choice of a value the node has that was none, on the type that has the others", async () => {
    const client = engine();
    const { ask, call, closed, ticked } = openWith(client, ["person", "contact"], ["Actor", "Drummer"], role(["Friend", "Musician", "Author", "Actor"]));
    expect(ticked()).toEqual(["Actor", "Drummernot one of the choices"]);
    ask();
    call("Drummer");
    await closed();
    expect(client.updateSchema).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "contact" }));
    expect(ticked()).toEqual(["Actor", "Drummer"]);
  });

  it("ticks a choice that is there already, whatever its case, and changes no type", async () => {
    const client = engine();
    const { ask, call, closed, ticked } = openWith(client, ["contact"]);
    ask();
    call("actor");
    await closed();
    expect(ticked()).toEqual(["Actor"]);
    expect(client.updateSchema).not.toHaveBeenCalled();
  });

  it("refused, it says why in words, keeps what was typed, and Escape goes back to the choices", async () => {
    const client = engine({ refuse: { code: "VALIDATION_FAILED", message: "Schema change rejected: 1 validation group(s).", details: { groups: [{ reason: "ENUM_INVALID", field: "role", count: 3, invalid_values: [{ value: '["Actor","Zither"]', stored_as: "list", count: 2 }, { value: "Poet", count: 1 }] }] } } });
    const { ask, call, name, onCancel } = openWith(client, ["contact"]);
    ask();
    call("Drummer");
    await screen.findByText("Not added: 3 nodes have a value in role that isn't one of the choices: Actor + Zither, Poet. Change those first.");
    expect(name().value).toBe("Drummer");
    fireEvent.keyDown(name(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "New choice" })).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("is reached by key after the last choice, and takes over what was typed to find one", () => {
    const { name } = openWith(engine(), ["contact"], [], role(MANY));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Drummer" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(name().value).toBe("Drummer");
    cleanup();
    const few = openWith(engine(), ["contact"]);
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "Enter"]) fireEvent.keyDown(screen.getByRole("listbox"), { key });
    expect(few.name().value).toBe("");
    expect(few.onSubmit).not.toHaveBeenCalled();
  });

  it("isn't offered where the node's types aren't known", () => {
    open([]);
    expect(screen.queryByRole("button", { name: "Add a choice…" })).toBeNull();
  });
});

describe("editorForField", () => {
  it("gives a list of choices its choices, and any other list its items", () => {
    expect(editorForField(role())).toBe(ChoicesCellEditor);
    expect(editorForField(role([]))).toBe(ItemsCellEditor);
    expect(editorForField({ ...role(), list_item_type: "string" })).toBe(ItemsCellEditor);
    expect(editorForField({ ...role(), type: "enum" })).toBe(EnumCellEditor);
  });

  it("goes by the value where no type says it is a list: a field left over is drawn as text", () => {
    const leftover: SchemaField = { name: "old_topics", type: "string", required: false, default_value: null, ui: null };
    expect(editorForField(leftover)).toBe(TextCellEditor);
    expect(editorForField(leftover, "garden")).toBe(TextCellEditor);
    expect(editorForField(leftover, ["garden", "tools"])).toBe(ItemsCellEditor);
  });
});

it("editorFields offers the choices of each of the node's types", () => {
  const type = (name: string, choices: string[]): Schema => ({ name, display_name: null, fields: [role(choices)] });
  const schemas = new Map([["person", type("person", ["Author", "Actor"])], ["company", type("company", ["Actor", "Publisher"])]]);
  expect(editorFields(["person", "company"], schemas, [])[0]!.enum_values).toEqual(["Author", "Actor", "Publisher"]);
  expect(schemas.get("person")!.fields[0]!.enum_values).toEqual(["Author", "Actor"]);
});

describe("Add a choice… in a table (#1077)", () => {
  const table = (client: ReturnType<typeof engine>, row: { types: string[]; role: string[] }) => {
    const schema = { name: "person", display_name: null, fields: [role(["Friend", "Musician"])] };
    const edit = { editing: { id: "n1", field: "role" }, pending: null, cellError: null, busy: false, isFlashing: () => false, isStale: () => false,
      cellValue: (r: { fields: Record<string, unknown> }, field: string) => r.fields[field], cellTitle: (r: { title: string }) => r.title,
      beginEdit: vi.fn(), submitEdit: vi.fn(), cancelEdit: vi.fn(), confirmPending: vi.fn(), reloadRow: vi.fn() };
    render(
      <VizClientProvider client={client as unknown as Client}>
        <VizTable rows={[{ id: "n1", title: "Sam", file_path: "Sam.md", types: row.types, fields: { role: row.role } }]} displayFields={["role"]} editable
          schema={schema as never} edit={edit as never} onOpenPreview={vi.fn()} />
      </VizClientProvider>,
    );
    fireEvent.mouseDown(screen.getByRole("button", { name: "Add a choice…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New choice" }), { target: { value: "Drummer" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "New choice" }), { key: "Enter" });
    return waitFor(() => expect(screen.queryByRole("textbox", { name: "New choice" })).toBeNull());
  };

  it("goes to the list of the row's other type when that is the one with what the row holds", async () => {
    const client = engine();
    await table(client, { types: ["person", "contact"], role: ["Actor"] });
    expect(client.updateGlobalField).not.toHaveBeenCalled();
    expect(client.updateSchema).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "contact" }));
  });

  it("goes to the list the table offers when the row holds nothing yet, whichever type the row names first", async () => {
    const client = engine();
    await table(client, { types: ["contact", "person"], role: [] });
    expect(client.updateSchema).not.toHaveBeenCalled();
    expect(client.updateGlobalField).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "role" }));
  });
});
