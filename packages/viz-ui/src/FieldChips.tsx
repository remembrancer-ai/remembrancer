import { useState, useRef, useEffect } from "react";
import { Select } from "@vault/chat-ui/select";
import { useDismissOnOutside } from "./use-dismiss-on-outside.js";
import type { Schema, SchemaField, FilterChip, FilterOp, CallerFragment } from "@vault/query-core";
import {
  MAX_RELATIVE_DAYS, filterOpOf, filterOpsFor, relativeDayLabel, relativeDayOffset, relativeDayToken, filterWidgetForField,
  withFilterOp, summarizeFragment,
} from "@vault/query-core";
import { ReferenceAutocomplete } from "./ReferenceAutocomplete.js";
import { useVizClient } from "./viz-client-context.js";

// ---- prop types ----

/** A filter "+ filter" offers that isn't one of the type's fields (title contains, a link count). */
export interface FilterAddOption {
  key: string;
  label: string;
  /** Hover text explaining the filter. */
  hint?: string;
}

export interface FieldChipsProps {
  /** The view's type schema; null on a view with no type, which has no field chips. */
  schema: Schema | null;
  chips: FilterChip[];
  addableFields: SchemaField[];
  fragments: CallerFragment[];
  onAddChip: (fieldName: string) => void;
  onSetChip: (fieldName: string, state: Record<string, unknown>) => void;
  onRemoveChip: (fieldName: string) => void;
  onRemoveFragment: (id: number) => void;
  /** Listed in "+ filter" ahead of the type's fields (#617). */
  extraAddOptions?: FilterAddOption[];
  onAddExtra?: (key: string) => void;
  /** Fields to offer by name, with no menu to open first: a phone's sheet has the room. */
  offered?: readonly string[];
  /** The add button's words. */
  addLabel?: string;
}

// ---- per-widget editors ----

const OP_LABEL: Record<FilterOp, string> = {
  any_of: "is any of", is: "is", is_not: "is not", range: "is between", contains: "contains", has: "has", set: "is set", empty: "is empty",
};
/** "is not" leaves out notes with no value, as Engine reads it: say so, since it isn't obvious. */
const OP_HINT: Partial<Record<FilterOp, string>> = { is_not: "Nodes where this field is empty are left out too" };

/** How the row compares: a menu of every comparison the field can hold (#890). */
function OpSelect({ field, chip, onSet }: { field: SchemaField; chip: FilterChip; onSet: (state: Record<string, unknown>) => void }) {
  const op = filterOpOf(field, chip.state);
  return (
    <Select
      className="fchip-op"
      label={`${chip.field} comparison`}
      title={OP_HINT[op]}
      value={op}
      options={filterOpsFor(field).map((o) => ({ value: o, label: OP_LABEL[o] }))}
      onChange={(next) => onSet(withFilterOp(field, chip.state, next))}
    />
  );
}

/** The field's values, several at once for "is any of", one for "is not". */
function EnumEditor({ field, chip, onSet }: { field: SchemaField; chip: FilterChip; onSet: (state: Record<string, unknown>) => void }) {
  const single = "ne" in chip.state;
  const sel = single
    ? [String(chip.state.ne ?? "")].filter(Boolean)
    : Array.isArray(chip.state.one_of) ? chip.state.one_of.map(String) : [];
  // A value the field doesn't list (a misspelling, a value since removed) still filters: show it, so
  // it can be switched off.
  const values = [...new Set([...(field.enum_values ?? []), ...sel])];

  function toggle(v: string) {
    const on = sel.includes(v);
    if (single) onSet({ ne: on ? "" : v });
    else onSet({ one_of: on ? sel.filter((x) => x !== v) : [...sel, v] });
  }

  return (
    <span className="fchip-editor fchip-enum">
      {values.map((v) => (
        <button
          key={v}
          className="fchip-enum-opt"
          data-on={sel.includes(v) ? "true" : "false"}
          onClick={() => toggle(v)}
        >
          {v}
        </button>
      ))}
    </span>
  );
}

/** Whether a range's end counts as inside it: `from` or `after`, `≤` or `<`. */
function EdgeSelect({ label, inside, outside, excluded, onChange }: {
  label: string; inside: string; outside: string; excluded: boolean; onChange: (excluded: boolean) => void;
}) {
  return (
    <Select className="fchip-edge" label={label} value={excluded ? "outside" : "inside"} onChange={(edge) => onChange(edge === "outside")}
      options={[{ value: "inside", label: inside }, { value: "outside", label: outside }]} />
  );
}

/** A range state with one part changed; an end's edge flag is kept only while it is excluded. */
function rangeState(state: Record<string, unknown>, change: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ ...state, ...change }).filter(([k, v]) => (k !== "above" && k !== "below") || v === true));
}

function NumberEditor({ chip, onSet }: { chip: FilterChip; onSet: (state: Record<string, unknown>) => void }) {
  const min = chip.state.min == null ? "" : String(chip.state.min);
  const max = chip.state.max == null ? "" : String(chip.state.max);
  const set = (change: Record<string, unknown>) => onSet(rangeState({ ...chip.state, min, max }, change));

  return (
    <span className="fchip-editor">
      <EdgeSelect label="min: edge" inside="≥" outside=">" excluded={chip.state.above === true} onChange={(above) => set({ above })} />
      <input type="number" placeholder="min" value={min} onChange={(e) => set({ min: e.target.value })} />
      <EdgeSelect label="max: edge" inside="≤" outside="<" excluded={chip.state.below === true} onChange={(below) => set({ below })} />
      <input type="number" placeholder="max" value={max} onChange={(e) => set({ max: e.target.value })} />
    </span>
  );
}

/** What a date bound is: none, a date, today, or a count of days after or before today. */
type BoundKind = "date" | "today" | "ahead" | "ago";
const BOUND_KINDS: ReadonlyArray<{ value: BoundKind; label: string }> = [
  { value: "date", label: "date" }, { value: "today", label: "today" },
  { value: "ahead", label: "days from today" }, { value: "ago", label: "days before today" },
];

function boundKind(value: string): BoundKind {
  const offset = relativeDayOffset(value);
  if (offset === null) return "date";
  return offset === 0 ? "today" : offset > 0 ? "ahead" : "ago";
}

/**
 * One end of a date range: a date, or a day counted from today (#846), which Engine reads as a
 * date each time the view runs, so a saved "next 7 days" stays about the coming week.
 */
function DayBound({ label, value, onChange }: { label: "from" | "to" | "day"; value: string; onChange: (value: string) => void }) {
  const kind = boundKind(value);
  const offset = relativeDayOffset(value);
  const [days, setDays] = useState(offset === null || offset === 0 ? "1" : String(Math.abs(offset)));
  // The count follows the bound when it changes from outside (another view, a reset).
  useEffect(() => {
    if (offset !== null && offset !== 0 && Number(days) !== Math.abs(offset)) setDays(String(Math.abs(offset)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offset]);

  function pick(next: BoundKind) {
    if (next === "date") onChange("");
    else if (next === "today") onChange(relativeDayToken(0));
    else onChange(relativeDayToken(next === "ahead" ? 1 : -1));
  }
  function count(text: string) {
    setDays(text);
    // A count being typed (empty, 0, too many digits) waits: the bound stays as it was.
    const n = Number(text);
    if (!/^\d+$/.test(text) || n < 1 || n > MAX_RELATIVE_DAYS) return;
    onChange(relativeDayToken(kind === "ago" ? -n : n));
  }

  return (
    <span className="fchip-bound">
      <Select className="fchip-day" label={`${label}: which day`} value={kind} options={BOUND_KINDS} onChange={pick} />
      {kind === "date" && (
        <input type="date" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
      {(kind === "ahead" || kind === "ago") && (
        <input
          type="number"
          aria-label={`${label}: days`}
          title={relativeDayLabel(value) ?? undefined}
          min={1}
          max={MAX_RELATIVE_DAYS}
          step={1}
          value={days}
          onChange={(e) => count(e.target.value)}
        />
      )}
    </span>
  );
}

function DateEditor({ chip, onSet }: { chip: FilterChip; onSet: (state: Record<string, unknown>) => void }) {
  const gte = chip.state.gte == null ? "" : String(chip.state.gte);
  const lte = chip.state.lte == null ? "" : String(chip.state.lte);
  const set = (change: Record<string, unknown>) => onSet(rangeState({ ...chip.state, gte, lte }, change));

  return (
    <span className="fchip-editor fchip-range">
      <span className="fchip-end">
        <EdgeSelect label="from: edge" inside="from" outside="after" excluded={chip.state.above === true} onChange={(above) => set({ above })} />
        <DayBound label="from" value={gte} onChange={(value) => set({ gte: value })} />
      </span>
      <span className="fchip-end">
        <EdgeSelect label="to: edge" inside="to" outside="before" excluded={chip.state.below === true} onChange={(below) => set({ below })} />
        <DayBound label="to" value={lte} onChange={(value) => set({ lte: value })} />
      </span>
    </span>
  );
}

/** The one value "is" and "is not" compare with, on a text, number or date field. */
function OneValueEditor({ field, chip, onSet }: { field: SchemaField; chip: FilterChip; onSet: (state: Record<string, unknown>) => void }) {
  const key = "ne" in chip.state ? "ne" : "eq";
  const value = chip.state[key] == null ? "" : String(chip.state[key]);
  const widget = filterWidgetForField(field);
  return (
    <span className="fchip-editor">
      {widget === "date"
        ? <DayBound label="day" value={value} onChange={(v) => onSet({ [key]: v })} />
        : <input type={widget === "number" ? "number" : "text"} aria-label={`${chip.field} value`} placeholder="…" value={value} onChange={(e) => onSet({ [key]: e.target.value })} />}
    </span>
  );
}

function BoolEditor({
  chip,
  onSet,
}: {
  chip: FilterChip;
  onSet: (state: Record<string, unknown>) => void;
}) {
  const { eq, exists } = chip.state;
  const has = (state: Record<string, unknown>) => (typeof exists === "boolean" ? state.exists === exists : state.exists === undefined && state.eq === (eq ?? null));
  const opts: Array<[string, Record<string, unknown>]> = [
    ["any", { eq: null }],
    ["true", { eq: true }],
    ["false", { eq: false }],
    ["set", { eq: null, exists: true }],
    ["empty", { eq: null, exists: false }],
  ];

  return (
    <span className="fchip-editor seg">
      {opts.map(([lbl, state]) => (
        <button
          key={lbl}
          data-on={has(state) ? "true" : "false"}
          onClick={() => onSet(state)}
        >
          {lbl}
        </button>
      ))}
    </span>
  );
}

function LinkEditor({
  field,
  chip,
  onSet,
}: {
  field: SchemaField;
  chip: FilterChip;
  onSet: (state: Record<string, unknown>) => void;
}) {
  const rawTarget = chip.state.target as { id: string; title: string | null } | null | undefined;
  const hasTarget = rawTarget != null && typeof rawTarget.id === "string";

  // Async hydration: when target.title is null, fetch it via queryNodes
  const [hydratedTitle, setHydratedTitle] = useState<string | null>(null);
  const client = useVizClient();

  useEffect(() => {
    if (!hasTarget || rawTarget!.title != null) {
      setHydratedTitle(null);
      return;
    }
    let cancelled = false;
    client.queryNodes({ node_ids: [rawTarget!.id], limit: 1 }).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data.nodes.length > 0) {
        setHydratedTitle(res.data.nodes[0]!.title);
      }
    }).catch(() => {/* ignore */});
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasTarget ? rawTarget!.id : null, hasTarget ? rawTarget!.title : null]);

  const [pickerOpen, setPickerOpen] = useState(false);

  // --- Target mode: show the resolved title + clear button ---
  if (hasTarget) {
    const displayTitle = rawTarget!.title ?? hydratedTitle ?? rawTarget!.id;
    return (
      <span className="fchip-editor fchip-target">
        <span className="fchip-target-title">{displayTitle}</span>
        <button
          className="fchip-target-clear"
          aria-label="clear target"
          onClick={() => onSet({ exists: null, target: null })}
        >
          ×
        </button>
      </span>
    );
  }

  // --- Name mode: the linked note's name contains some text (#890) ---
  if (typeof chip.state.contains === "string") {
    return (
      <span className="fchip-editor">
        <span className="fop">name contains</span>
        <input
          type="text"
          aria-label={`${chip.field} name contains`}
          placeholder="…"
          value={chip.state.contains}
          onChange={(e) => onSet({ exists: null, target: null, contains: e.target.value })}
        />
        <button className="fchip-target-clear" aria-label="clear name" onClick={() => onSet({ exists: null, target: null })}>×</button>
      </span>
    );
  }

  // --- Picker mode: autocomplete open ---
  if (pickerOpen) {
    return (
      <span className="fchip-editor fchip-pick-open">
        <ReferenceAutocomplete
          field={field}
          requireCandidate
          onPick={(result) => {
            setPickerOpen(false);
            // requireCandidate guarantees the candidate branch — unresolved refs are filtered upstream
            if (result.kind === "candidate") {
              onSet({ exists: null, target: { id: result.candidate.id, title: result.candidate.title } });
            }
          }}
          onCancel={() => setPickerOpen(false)}
        />
      </span>
    );
  }

  // --- Default mode: any/set/empty + pick affordance ---
  const exists = chip.state.exists;
  const opts: Array<[string, boolean | null]> = [
    ["any", null],
    ["set", true],
    ["empty", false],
  ];

  return (
    <span className="fchip-editor seg">
      {opts.map(([lbl, val]) => (
        <button
          key={lbl}
          data-on={exists === val ? "true" : "false"}
          onClick={() => onSet({ exists: val, target: null })}
        >
          {lbl}
        </button>
      ))}
      <button
        className="fchip-pick"
        aria-label="pick target"
        onClick={() => setPickerOpen(true)}
      >
        pick…
      </button>
      <button
        title="Links to nodes whose name contains this text"
        onClick={() => onSet({ exists: null, target: null, contains: "" })}
      >
        name…
      </button>
    </span>
  );
}

/** The text of a "contains", "has" or "is any of" row. */
function TextEditor({ chip, onSet }: { chip: FilterChip; onSet: (state: Record<string, unknown>) => void }) {
  // tags widget uses "value" key, text widget uses "contains", or "any" for a list of values
  const key = "value" in chip.state ? "value" : "any" in chip.state ? "any" : "contains";
  const val = chip.state[key] == null ? "" : String(chip.state[key]);

  return (
    <span className="fchip-editor">
      <input
        type="text"
        aria-label={`${chip.field} value`}
        placeholder={key === "any" ? "a, b…" : "…"}
        value={val}
        onChange={(e) => onSet({ [key]: e.target.value })}
      />
    </span>
  );
}

// ---- pick the right editor ----

function ChipEditor({ field, chip, onSet }: { field: SchemaField; chip: FilterChip; onSet: (state: Record<string, unknown>) => void }) {
  const widget = filterWidgetForField(field);
  if (widget === "bool") return <BoolEditor chip={chip} onSet={onSet} />;
  if (widget === "link") return <LinkEditor field={field} chip={chip} onSet={onSet} />;

  const op = filterOpOf(field, chip.state);
  const value = op === "set" || op === "empty" ? null
    : widget === "enum" ? <EnumEditor field={field} chip={chip} onSet={onSet} />
    : op === "any_of" ? <TextEditor chip={chip} onSet={onSet} />
    : op === "is" || op === "is_not" ? <OneValueEditor field={field} chip={chip} onSet={onSet} />
    : widget === "number" ? <NumberEditor chip={chip} onSet={onSet} />
    : widget === "date" ? <DateEditor chip={chip} onSet={onSet} />
    : <TextEditor chip={chip} onSet={onSet} />;
  return <><OpSelect field={field} chip={chip} onSet={onSet} />{value}</>;
}

// ---- main component ----

/**
 * FieldChips — presentational strip of per-field filter chip editors.
 *
 * Renders:
 *  - one chip per FilterChip in `chips` (label + per-widget editor + remove ×)
 *  - an "+ filter" affordance listing extraAddOptions, then addableFields
 *  - dashed caller-fragment chips with their summarized label + remove ×
 *
 * Does NO query-building — the parent hook owns recompose.
 * All mutations flow through callbacks: onAddChip / onSetChip / onRemoveChip /
 * onRemoveFragment / onAddExtra.
 */
export function FieldChips({
  schema,
  chips,
  addableFields,
  fragments,
  onAddChip,
  onSetChip,
  onRemoveChip,
  onRemoveFragment,
  extraAddOptions = [],
  onAddExtra,
  offered = [],
  addLabel = "+ filter",
}: FieldChipsProps) {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuWrapRef = useRef<HTMLSpanElement>(null);
  useDismissOnOutside(addMenuWrapRef, addMenuOpen, () => setAddMenuOpen(false));

  function handlePickField(fieldName: string) {
    setAddMenuOpen(false);
    onAddChip(fieldName);
  }

  function handlePickExtra(key: string) {
    setAddMenuOpen(false);
    onAddExtra?.(key);
  }

  return (
    <div className="field-chips">
      {/* Active field chips */}
      {chips.map((chip) => {
        const field = schema?.fields.find((f) => f.name === chip.field);
        if (!field) return null;
        return (
          <span key={chip.field} className="fchip" data-field={chip.field}>
            <span className="fname">{chip.field}</span>
            <ChipEditor
              field={field}
              chip={chip}
              onSet={(state) => onSetChip(chip.field, state)}
            />
            <button
              className="x"
              aria-label={`remove ${chip.field} chip`}
              onClick={() => onRemoveChip(chip.field)}
            >
              ×
            </button>
          </span>
        );
      })}

      {offered.flatMap((name) => addableFields.filter((f) => f.name === name)).map((f) => (
        <button key={`offer:${f.name}`} type="button" className="fchip-offer" onClick={() => handlePickField(f.name)}><span className="fname">{f.name}</span><span className="fchip-offer-any">Any {filterWidgetForField(f) === "date" ? "date" : f.name}</span></button>
      ))}

      {/* + filter affordance */}
      {extraAddOptions.length + addableFields.length > 0 && (
        <span className="fchip-add-wrap" ref={addMenuWrapRef}>
          <button
            className="fchip-add-btn"
            onClick={() => setAddMenuOpen((v) => !v)}
          >
            {addLabel}
          </button>
          {addMenuOpen && (
            <div className="fchip-add-menu" role="menu">
              {extraAddOptions.map((o) => (
                <button
                  key={`extra:${o.key}`}
                  role="menuitem"
                  title={o.hint}
                  onClick={() => handlePickExtra(o.key)}
                >
                  {o.label}
                </button>
              ))}
              {extraAddOptions.length > 0 && addableFields.length > 0 && (
                <div className="fchip-add-sep" role="separator" />
              )}
              {addableFields.filter((f) => !offered.includes(f.name)).map((f) => (
                <button
                  key={f.name}
                  role="menuitem"
                  onClick={() => handlePickField(f.name)}
                >
                  {f.name}
                </button>
              ))}
            </div>
          )}
        </span>
      )}

      {/* Caller-fragment chips */}
      {fragments.map((frag) => {
        const { label, tooltip } = summarizeFragment(frag);
        return (
          <span key={frag.id} className="fchip fchip-caller" title={tooltip}>
            <span className="flabel">{label}</span>
            <button
              className="x"
              aria-label={`remove filter ${label}`}
              onClick={() => onRemoveFragment(frag.id)}
            >
              ×
            </button>
          </span>
        );
      })}
    </div>
  );
}
