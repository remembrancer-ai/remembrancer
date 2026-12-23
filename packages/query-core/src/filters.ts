/**
 * Filter-chip state model. Maps widget-shaped chip state onto the REAL
 * query-nodes field operators (one_of / exists / includes / gte / lte / eq /
 * contains). See src/mcp/query-builder.ts for the operator vocabulary.
 */
import type { FilterChip, LinkTarget, Schema, SchemaField, WidgetValue } from "./types.js";
import { filterWidgetForField } from "./schema.js";

export function initialFilterState(field: SchemaField): Record<string, unknown> {
  switch (filterWidgetForField(field)) {
    case "enum": return { one_of: [] };
    case "bool": return { eq: null };
    case "link": return { exists: null, target: null };
    case "number": return { min: "", max: "" };
    case "date": return { gte: "", lte: "" };
    case "tags": return { value: "" };
    default: return { contains: "" }; // text
  }
}

/**
 * How a filter row compares (#890). Every comparison a saved or described view can hold on a field has
 * one, so the row can be changed instead of only removed.
 */
export type FilterOp = "any_of" | "is" | "is_not" | "range" | "contains" | "has" | "set" | "empty";

const FILTER_OPS: Partial<Record<WidgetValue, readonly FilterOp[]>> = {
  enum: ["any_of", "is_not", "set", "empty"],
  text: ["contains", "is", "any_of", "is_not", "set", "empty"],
  textarea: ["contains", "is", "any_of", "is_not", "set", "empty"],
  number: ["range", "is", "any_of", "is_not", "set", "empty"],
  date: ["range", "is", "is_not", "set", "empty"],
  tags: ["has", "set", "empty"],
};

/** The comparisons a field's row offers, its usual one first. None for a yes/no or link field, whose
 *  own editors hold every choice. */
export function filterOpsFor(field: SchemaField): readonly FilterOp[] {
  return FILTER_OPS[filterWidgetForField(field)] ?? [];
}

/** The comparison a row's state holds: the key it carries says which. */
export function filterOpOf(field: SchemaField, state: Record<string, unknown>): FilterOp {
  if (typeof state.exists === "boolean") return state.exists ? "set" : "empty";
  if ("ne" in state) return "is_not";
  if ("eq" in state) return "is";
  if ("any" in state) return "any_of";
  return filterOpsFor(field)[0] ?? "is";
}

/** A row moved to another comparison, keeping its value where the new one can hold it. */
export function withFilterOp(field: SchemaField, state: Record<string, unknown>, op: FilterOp): Record<string, unknown> {
  if (op === "set" || op === "empty") return { exists: op === "set" };
  const first = [Array.isArray(state.one_of) ? state.one_of[0] : undefined, state.eq, state.ne, state.contains, state.any,
    state.value, state.min, state.gte, state.max, state.lte].find(v => v != null && v !== "");
  const value = first === undefined ? "" : String(first);
  if (op === "is_not") return { ne: value };
  if (op === "is") return { eq: value };
  if (op === "any_of" && filterWidgetForField(field) !== "enum") return { any: value };
  switch (filterWidgetForField(field)) {
    case "enum": return { one_of: value === "" ? [] : [value] };
    case "number": return { min: value, max: "" };
    case "date": return { gte: value, lte: "" };
    case "tags": return { value };
    default: return { contains: value };
  }
}

/** A typed list ("Paris, Rome") as its values. */
function listed(v: unknown): string[] {
  return String(v ?? "").split(",").map(s => s.trim()).filter(Boolean);
}

/** The one-value and presence comparisons every kind of field shares, read from Engine operators. */
function parseSharedOps(ops: Record<string, unknown>, isValue: (v: unknown) => boolean): ParsedFieldFilter | null {
  if (isValue(ops.eq)) return { state: { eq: String(ops.eq) }, consumed: ["eq"] };
  if (isValue(ops.ne)) return { state: { ne: String(ops.ne) }, consumed: ["ne"] };
  if (typeof ops.exists === "boolean") return { state: { exists: ops.exists }, consumed: ["exists"] };
  return null;
}

/** A range's two ends. `above`/`below` mark an end that is left out of it (gt, lt). */
function parseRange(ops: Record<string, unknown>, low: string, high: string): ParsedFieldFilter | null {
  const given = (k: string): boolean => ops[k] != null && String(ops[k]) !== "";
  const lo = given("gte") ? "gte" : given("gt") ? "gt" : null;
  const hi = given("lte") ? "lte" : given("lt") ? "lt" : null;
  if (!lo && !hi) return null;
  return {
    state: {
      [low]: lo ? String(ops[lo]) : "", [high]: hi ? String(ops[hi]) : "",
      ...(lo === "gt" ? { above: true } : {}), ...(hi === "lt" ? { below: true } : {}),
    },
    consumed: [lo, hi].filter((k): k is "gte" | "gt" | "lte" | "lt" => k !== null),
  };
}

const isText = (v: unknown): boolean => typeof v === "string" && v !== "";
const isNumeric = (v: unknown): boolean => num(v) !== undefined;

function num(v: unknown): number | undefined {
  if (v === "" || v == null) return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
}

/** One field's filter-operator object parsed into chip state, plus which ops
 *  the chip consumed. The un-consumed remainder is the caller's business
 *  (query-nodes owned-args carries it as a fragment). Null = nothing here is
 *  chip-expressible. parseFieldFilters delegates to this — keep in sync with
 *  initialFilterState's per-widget state keys. */
export interface ParsedFieldFilter { state: Record<string, unknown>; consumed: string[]; }

export function parseFieldFilterOps(
  field: SchemaField,
  ops: Record<string, unknown>,
): ParsedFieldFilter | null {
  switch (filterWidgetForField(field)) {
    case "enum":
      if (Array.isArray(ops.one_of)) return { state: { one_of: ops.one_of }, consumed: ["one_of"] };
      if ("eq" in ops) return { state: { one_of: [ops.eq] }, consumed: ["eq"] };
      return parseSharedOps(ops, isText);
    case "bool":
      if (typeof ops.eq === "boolean") return { state: { eq: ops.eq }, consumed: ["eq"] };
      // "Not yes" is every note where it is no: Engine leaves out the empty ones either way.
      if (typeof ops.ne === "boolean") return { state: { eq: !ops.ne }, consumed: ["ne"] };
      if (typeof ops.exists === "boolean") return { state: { eq: null, exists: ops.exists }, consumed: ["exists"] };
      return null;
    case "link":
      if (isText(ops.contains)) return { state: { exists: null, target: null, contains: ops.contains }, consumed: ["contains"] };
      if (typeof ops.exists === "boolean") return { state: { exists: ops.exists, target: null }, consumed: ["exists"] };
      return null;
    case "number":
      if (Array.isArray(ops.one_of) && ops.one_of.length > 0 && ops.one_of.every(v => typeof v === "number" && Number.isFinite(v))) {
        return { state: { any: ops.one_of.join(", ") }, consumed: ["one_of"] };
      }
      return parseRange(ops, "min", "max") ?? parseSharedOps(ops, isNumeric);
    case "date":
      // A bound is a date or a day that follows today (`$today+7d`): the editor shows and keeps
      // either (#846), and Engine reads the second each time the query runs.
      return parseRange(ops, "gte", "lte") ?? parseSharedOps(ops, isText);
    case "tags":
      if (ops.includes != null) return { state: { value: String(ops.includes) }, consumed: ["includes"] };
      if (typeof ops.exists === "boolean") return { state: { exists: ops.exists }, consumed: ["exists"] };
      return null;
    default: // text / textarea
      if (ops.contains != null) return { state: { contains: String(ops.contains) }, consumed: ["contains"] };
      // Only values a comma-separated list gives back exactly: one with a comma in it, or spaces around
      // it, stays a caller chip (Codex, #896).
      if (Array.isArray(ops.one_of) && ops.one_of.length > 0 && ops.one_of.every(v => isText(v) && v === (v as string).trim() && !(v as string).includes(","))) {
        return { state: { any: ops.one_of.join(", ") }, consumed: ["one_of"] };
      }
      return parseSharedOps(ops, isText);
  }
}

/**
 * Inverse of buildFieldFilters: turn an incoming query-nodes `fields` arg (as a
 * tool caller passes it) back into display chips, so the strip reflects a filter
 * the caller already applied. Maps the engine operators onto our widget chip
 * state. Operators a chip can't represent are dropped (the row data still
 * reflects them; they just aren't surfaced as an editable chip).
 */
export function parseFieldFilters(fields: unknown, schema: Schema): FilterChip[] {
  if (!fields || typeof fields !== "object") return [];
  const chips: FilterChip[] = [];
  for (const [name, raw] of Object.entries(fields as Record<string, unknown>)) {
    const field = schema.fields.find(f => f.name === name);
    if (!field || !raw || typeof raw !== "object") continue;
    const parsed = parseFieldFilterOps(field, raw as Record<string, unknown>);
    if (parsed) chips.push({ field: name, state: parsed.state });
  }
  return chips;
}

export interface BuiltFilters {
  fields: Record<string, Record<string, unknown>>;
  join_filters: Array<Record<string, unknown>>;
}

export function buildFieldFilters(chips: FilterChip[], schema: Schema): BuiltFilters {
  const fields: Record<string, Record<string, unknown>> = {};
  const join_filters: Array<Record<string, unknown>> = [];
  for (const chip of chips) {
    const field = schema.fields.find(f => f.name === chip.field);
    if (!field) continue;
    const st = chip.state;
    const w = filterWidgetForField(field);
    let filter: Record<string, unknown> | null = null;

    if (w === "link") {
      const target = st.target as LinkTarget | null | undefined;
      if (st.exists === true || st.exists === false) filter = { exists: st.exists };
      else if (target && typeof target.id === "string") {
        join_filters.push({ rel_type: chip.field, target: { node_ids: [target.id] } });
      } else if (st.contains) filter = { contains: st.contains };
    } else if (typeof st.exists === "boolean") {
      filter = { exists: st.exists };
    } else if (w === "bool") {
      if (st.eq === true || st.eq === false) filter = { eq: st.eq };
    } else if ("eq" in st || "ne" in st) {
      const op = "eq" in st ? "eq" : "ne";
      const value = w === "number" ? num(st[op]) : st[op];
      if (value != null && value !== "") filter = { [op]: value };
    } else if ("any" in st) {
      const values = w === "number" ? listed(st.any).map(num).filter((n): n is number => n !== undefined) : listed(st.any);
      if (values.length) filter = { one_of: values };
    } else if (w === "enum") {
      const vals = Array.isArray(st.one_of) ? st.one_of : [];
      if (vals.length) filter = { one_of: vals };
    } else if (w === "number" || w === "date") {
      const low = w === "number" ? num(st.min) : st.gte || undefined;
      const high = w === "number" ? num(st.max) : st.lte || undefined;
      const f: Record<string, unknown> = {};
      if (low !== undefined) f[st.above === true ? "gt" : "gte"] = low;
      if (high !== undefined) f[st.below === true ? "lt" : "lte"] = high;
      if (Object.keys(f).length) filter = f;
    } else if (w === "tags") {
      if (st.value) filter = { includes: st.value };
    } else { // text / textarea (textarea isn't added as a chip, but be safe)
      if (st.contains) filter = { contains: st.contains };
    }

    if (filter) fields[chip.field] = filter;
  }
  return { fields, join_filters };
}

/** A join entry the link chips OWN: outgoing, single node_id, rel_type names a
 *  link-widget field on this schema, and the target has no other constraints.
 *  Everything else is "foreign" and passes through untouched on rebuilds. */
export function isChipJoin(entry: unknown, schema: Schema): boolean {
  if (!entry || typeof entry !== "object") return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.rel_type !== "string") return false;
  if (e.direction !== undefined && e.direction !== "outgoing") return false;
  const field = schema.fields.find(f => f.name === e.rel_type);
  if (!field || filterWidgetForField(field) !== "link") return false;
  const t = e.target;
  if (!t || typeof t !== "object") return false;
  const tk = Object.keys(t as Record<string, unknown>);
  const ids = (t as Record<string, unknown>).node_ids;
  return tk.length === 1 && Array.isArray(ids) && ids.length === 1 && typeof ids[0] === "string";
}

export function parseJoinFilters(
  joins: unknown,
  schema: Schema,
): { chips: FilterChip[]; foreign: unknown[] } {
  if (!Array.isArray(joins)) return { chips: [], foreign: [] };
  const chips: FilterChip[] = [];
  const foreign: unknown[] = [];
  for (const entry of joins) {
    if (!isChipJoin(entry, schema)) { foreign.push(entry); continue; }
    const e = entry as { rel_type: string; target: { node_ids: string[] } };
    chips.push({ field: e.rel_type, state: { exists: null, target: { id: e.target.node_ids[0]!, title: null } } });
  }
  return { chips, foreign };
}
