// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Client, SchemaField } from "@vault/query-core";
import { ItemsCellEditor } from "../src/cell-editors/index.js";
import { VizClientProvider } from "../src/viz-client-context.js";

afterEach(cleanup);

const topics: SchemaField = { name: "topics", type: "list", list_item_type: "string", required: false, default_value: null, ui: null };
const USED = [{ value: "garden", count: 12 }, { value: "beans, dried", count: 5 }, { value: "gardens", count: 1 }, { value: "tools", count: 1 }];

function open(initial: unknown, { field = topics, onStage, used = USED as unknown }: { field?: SchemaField; onStage?: (raw: unknown) => void; used?: unknown } = {}) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const listFieldValues = vi.fn(async () => (used === null ? { ok: false, error: { code: "INTERNAL_ERROR", message: "away" }, warnings: [] } : { ok: true, data: { values: used }, warnings: [] }));
  const client = { listFieldValues } as unknown as Client;
  const drawn = (error?: unknown) => (
    <VizClientProvider client={client}>
      <p>elsewhere</p>
      <ItemsCellEditor initial={initial} field={field} onSubmit={onSubmit} onCancel={onCancel} onStage={onStage} error={error} />
    </VizClientProvider>
  );
  const { rerender } = render(drawn());
  const box = () => screen.getByRole("combobox") as HTMLInputElement;
  return {
    onSubmit, onCancel, listFieldValues, box,
    refuse: (message: string) => rerender(drawn({ message })),
    items: () => screen.queryAllByRole("button", { name: /^Remove / }).map((button) => button.getAttribute("aria-label")!.slice(7)),
    offers: () => screen.queryAllByRole("option").map((row) => row.textContent),
    type: (value: string) => fireEvent.change(box(), { target: { value } }),
    press: (key: string) => fireEvent.keyDown(box(), { key }),
    remove: (name: string) => fireEvent.click(screen.getByRole("button", { name: `Remove ${name}` })),
    leave: () => fireEvent.pointerDown(screen.getByText("elsewhere")),
  };
}

describe("ItemsCellEditor (#1077)", () => {
  it("shows each item, and saves nothing when left as it was", () => {
    const { items, leave, onSubmit, onCancel } = open(["garden", "beans, dried"]);
    expect(items()).toEqual(["garden", "beans, dried"]);
    leave();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("adds by Enter and by a comma, and saves the items once it is left", () => {
    const { type, press, items, leave, onSubmit, box } = open(["garden"]);
    type("tools");
    press("Enter");
    expect([items(), box().value]).toEqual([["garden", "tools"], ""]);
    type("seeds,");
    type("pots, soil");
    expect(items()).toEqual(["garden", "tools", "seeds", "pots", "soil"]);
    expect(onSubmit).not.toHaveBeenCalled();
    leave();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["garden", "tools", "seeds", "pots", "soil"]);
  });

  it("keeps what is still in the box when it is left or Done is pressed", () => {
    const first = open(["garden"]);
    first.type("tools");
    first.leave();
    expect(first.onSubmit).toHaveBeenCalledExactlyOnceWith(["garden", "tools"]);
    cleanup();
    const second = open(["garden"]);
    second.type("tools");
    fireEvent.mouseDown(screen.getByRole("button", { name: "Done" }));
    expect(second.onSubmit).toHaveBeenCalledExactlyOnceWith(["garden", "tools"]);
  });

  it("adds no item twice", () => {
    const { type, press, items } = open(["garden"]);
    type("garden");
    press("Enter");
    expect(items()).toEqual(["garden"]);
  });

  it("removes one item, and the last by Backspace in an empty box", () => {
    const { remove, press, items, leave, onSubmit } = open(["garden", "tools", 3]);
    remove("garden");
    press("Backspace");
    expect(items()).toEqual(["tools"]);
    leave();
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(["tools"]);
  });

  it("keeps a number a number, and with nothing left clears the field", () => {
    const first = open(["garden", 3]);
    first.remove("garden");
    first.press("Enter");
    expect(first.onSubmit).toHaveBeenCalledExactlyOnceWith([3], { via: "enter" });
    cleanup();
    const second = open(["garden"]);
    second.remove("garden");
    second.leave();
    expect(second.onSubmit).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("offers what other nodes use while typing, those that begin with it first, and not what is there already", async () => {
    const { type, offers, press, items, listFieldValues } = open(["tools"]);
    expect(offers()).toEqual([]);
    expect(listFieldValues).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ field_name: "topics", list_items: true }));
    type("ea");
    await waitFor(() => expect(offers()).toEqual(["beans, dried5 nodes"]));
    type("o");
    expect(offers()).toEqual([]);
    type("GARDEN");
    expect(offers()).toEqual(["garden12 nodes", "gardens1 node"]);
    press("ArrowDown");
    press("Enter");
    expect(items()).toEqual(["tools", "garden"]);
  });

  it("adds what was typed when no offer was picked, and an offer whole when clicked", async () => {
    const { type, press, offers, items } = open([]);
    type("gard");
    await waitFor(() => expect(offers()).toHaveLength(2));
    press("Enter");
    type("bean");
    fireEvent.mouseDown(screen.getByRole("option"));
    expect(items()).toEqual(["gard", "beans, dried"]);
  });

  it("works without the offers when they can't be read", async () => {
    const { type, press, items, listFieldValues } = open([], { used: null });
    await waitFor(() => expect(listFieldValues).toHaveBeenCalled());
    type("tools");
    press("Enter");
    expect(items()).toEqual(["tools"]);
  });

  it("keeps a tag without its #, and a # in any other list", () => {
    const tags = open([], { field: { ...topics, name: "tags" } });
    tags.type("#garden");
    tags.press("Enter");
    expect(tags.items()).toEqual(["garden"]);
    cleanup();
    const other = open([]);
    other.type("#12");
    other.press("Enter");
    expect(other.items()).toEqual(["#12"]);
  });

  it("Escape saves nothing", () => {
    const { type, press, onSubmit, onCancel } = open(["garden"]);
    type("tools,");
    press("Escape");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("refused, it says why and stays open; the same items aren't sent again, others are", () => {
    const { type, leave, refuse, onSubmit, onCancel } = open([1]);
    type("two,");
    leave();
    refuse("“two” isn't a value this field takes.");
    expect(screen.getByText("“two” isn't a value this field takes.")).toBeTruthy();
    leave();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove two" }));
    type("2,");
    leave();
    expect(onSubmit).toHaveBeenLastCalledWith([1, "2"]);
  });

  it("hands its items over on Tab in a new row, and saves on Tab elsewhere", () => {
    const onStage = vi.fn();
    const draft = open(undefined, { onStage });
    draft.type("garden");
    draft.press("Tab");
    expect(onStage).toHaveBeenCalledExactlyOnceWith(["garden"]);
    expect(draft.onSubmit).not.toHaveBeenCalled();
    cleanup();
    const row = open([]);
    row.type("garden");
    row.press("Tab");
    expect(row.onSubmit).toHaveBeenCalledExactlyOnceWith(["garden"]);
  });
});
