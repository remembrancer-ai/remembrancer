/**
 * use-viz-query.ts
 *
 * Schema-aware owned-args state hook for the viz filter UI.
 *
 * Architecture (mirrors engine's query-nodes/app.ts orchestration):
 *   1. parseArgs(spec.query) → owned state (strip + typeSelection + callerFragments)
 *   2. useVizSchema(lockedType) → schema arrives asynchronously
 *   3. promoteFragments effect: when schema arrives, promote expressible fragments
 *      to chips (idempotent; one-way: promoted fragments are consumed)
 *   4. Every setter: reduceVizQuery(state, action) → next state →
 *      onSpecChange(vizWithQuery(spec, composeFromState(next, schema)))
 *
 * The pure core (initVizQueryState / reduceVizQuery / composeFromState) is
 * exported for unit testing without a renderer.
 */
import { useState, useEffect, useRef } from "react";
import {
  parseArgs,
  composeArgs,
  anyTypesOf,
  promoteFragments,
  filterableFields,
  initialFilterState,
  type ComposeSource,
  type CallerFragment,
  type FilterChip,
  type StripState,
  type Schema,
  type SchemaField,
  type QueryArgs,
} from "@vault/query-core";
import { useVizSchema, useVizSharedSchema } from "./use-viz-schema.js";
import { vizWithQuery } from "./viz-query.js";
import { withoutColumnSort, type ServerSortKey, type VizSpec } from "./viz-spec.js";

// ===========================================================================
// Pure state types
// ===========================================================================

export interface VizQueryState {
  strip: StripState;
  typeSelection: string | null;
  lockedType: string | null;
  callerFragments: CallerFragment[];
  filtersByType: Record<string, FilterChip[]>;
}

// ===========================================================================
// Actions
// ===========================================================================

export type VizQueryAction =
  | { type: "setStrip"; strip: StripState }
  | { type: "setTypeLock"; lockedType: string | null }
  | { type: "addChip"; field: string; schemaField: SchemaField }
  | { type: "setChip"; field: string; state: Record<string, unknown> }
  | { type: "removeChip"; field: string }
  | { type: "removeFragment"; id: number }
  | { type: "clearFilters" }
  | { type: "promoteChips"; added: FilterChip[]; remaining: CallerFragment[] };

// ===========================================================================
// Pure core
// ===========================================================================

/**
 * Initialize VizQueryState from raw query args.
 * This is the stage-1 parse: strip + typeSelection + callerFragments.
 * filtersByType starts empty; chips are added via promoteFragments (stage 2)
 * or user interaction.
 */
export function initVizQueryState(args: QueryArgs): VizQueryState {
  const parsed = parseArgs(args);
  return {
    strip: parsed.strip,
    typeSelection: parsed.typeSelection,
    lockedType: parsed.typeSelection,  // initially same as typeSelection
    callerFragments: parsed.fragments,
    filtersByType: {},
  };
}

/** The fragment that limits a view to notes of any of several types, as the type row writes it. */
const isAnyTypes = (f: CallerFragment): boolean => f.key === "where" && anyTypesOf(f.payload) !== null;

/** The types the view shows: its one locked type, or any of the several it names. A `types` list of
 *  several is not one: Engine reads it as notes that have them all, so it stays a caller chip. */
export function viewTypes(state: VizQueryState): string[] {
  if (state.lockedType !== null) return [state.lockedType];
  const several = state.callerFragments.find(isAnyTypes);
  return several ? anyTypesOf(several.payload)! : [];
}

/** Where the view's field filters are kept: under its type, or its several types together (#890).
 *  Null on a view with no type, which has no field filters. */
function chipKey(state: VizQueryState): string | null {
  const types = viewTypes(state);
  return types.length === 0 ? null : types.length === 1 ? types[0]! : JSON.stringify(types);
}

/**
 * Pure reducer for VizQueryState.
 * All mutations return a new state object (no mutation in place).
 */
export function reduceVizQuery(state: VizQueryState, action: VizQueryAction): VizQueryState {
  switch (action.type) {
    case "setStrip":
      return { ...state, strip: action.strip };

    case "setTypeLock": {
      const newType = action.lockedType;
      let callerFragments = state.callerFragments;

      if (newType !== null && newType !== state.lockedType) {
        // Switching to a DIFFERENT type: drop schema-scoped fragments.
        // Their field/rel_type names belong to the old type's schema.
        callerFragments = state.callerFragments.filter(f => f.scope !== "schema");
      }
      // The explicit lock supersedes the types the view named — drop them, in either form.
      callerFragments = callerFragments.filter(f => f.key !== "types" && !isAnyTypes(f));

      return {
        ...state,
        typeSelection: newType,
        lockedType: newType,
        callerFragments,
      };
    }

    case "addChip": {
      const type = chipKey(state);
      if (type === null) return state;
      const existing = state.filtersByType[type] ?? [];
      if (existing.some(c => c.field === action.field)) return state;  // idempotent
      return {
        ...state,
        filtersByType: {
          ...state.filtersByType,
          [type]: [...existing, { field: action.field, state: initialFilterState(action.schemaField) }],
        },
      };
    }

    case "setChip": {
      const type = chipKey(state);
      if (type === null) return state;
      const existing = state.filtersByType[type] ?? [];
      return {
        ...state,
        filtersByType: {
          ...state.filtersByType,
          [type]: existing.map(c =>
            c.field === action.field ? { ...c, state: action.state } : c
          ),
        },
      };
    }

    case "removeChip": {
      const type = chipKey(state);
      if (type === null) return state;
      const existing = state.filtersByType[type] ?? [];
      return {
        ...state,
        filtersByType: {
          ...state.filtersByType,
          [type]: existing.filter(c => c.field !== action.field),
        },
      };
    }

    case "removeFragment":
      return {
        ...state,
        callerFragments: state.callerFragments.filter(f => f.id !== action.id),
      };

    case "clearFilters": {
      // All but the types, which say what the view is of, and the search, sort and limit, which are no filters.
      const { path_prefix: _folder, link_counts: _links, ...strip } = state.strip;
      const type = chipKey(state);
      return { ...state, strip: { ...strip, title_contains: "" }, callerFragments: state.callerFragments.filter(f => f.key === "types" || isAnyTypes(f)), filtersByType: type === null ? state.filtersByType : { ...state.filtersByType, [type]: [] } };
    }

    case "promoteChips": {
      const type = chipKey(state);
      if (type === null) return state;
      const existing = state.filtersByType[type] ?? [];
      return {
        ...state,
        callerFragments: action.remaining,
        filtersByType: {
          ...state.filtersByType,
          [type]: [...existing, ...action.added],
        },
      };
    }
  }
}

/**
 * Build a ComposeSource from the current state + an optional schema for
 * the view's type or types (needed for buildFieldFilters to emit chip operators).
 * Then call composeArgs to produce the full QueryArgs.
 */
export function composeFromState(state: VizQueryState, schemaForLockedType: Schema | null): QueryArgs {
  const schemaCache = new Map<string, Schema>();
  const key = chipKey(state);
  if (key !== null && schemaForLockedType) {
    schemaCache.set(key, schemaForLockedType);
  }

  const src: ComposeSource = {
    strip: state.strip,
    typeSelection: state.typeSelection,
    callerFragments: state.callerFragments,
    lockedType: key, // only says which field filters to send: the types come from the two above
    filtersByType: state.filtersByType,
    schemaCache,
  };

  return composeArgs(src);
}

// ===========================================================================
// VM (returned by the hook)
// ===========================================================================

export interface VizQueryVM {
  strip: StripState;
  lockedType: string | null;
  /** The types the view shows; more than one (notes of any of them) leaves `lockedType` null. */
  types: string[];
  /** The fields its filters can use: the type's, or those its several types share. Null while loading. */
  schema: Schema | null;
  chips: FilterChip[];
  /** The filters no row can show. "Any of these types" is never one: the type row holds it. */
  fragments: CallerFragment[];
  setStrip(next: StripState): void;
  /** Set the view's server sort. It is the view's one sort, so it clears any table column sort. */
  setSort(sort_by: ServerSortKey, sort_order: "asc" | "desc"): void;
  setTypeLock(type: string | null): void;
  addChip(field: string): void;
  setChip(field: string, state: Record<string, unknown>): void;
  removeChip(field: string): void;
  removeFragment(id: number): void;
  /** Take every filter off; the view keeps its types, search, sort and limit. */
  clearFilters(): void;
  addableFields: string[];
}

// ===========================================================================
// Helpers
// ===========================================================================

/**
 * Canonical JSON stringify with recursively sorted object keys.
 * Used to compare query objects independent of key insertion order, which
 * can differ when a value round-trips through a backend or Object.entries
 * reversal in tests.
 */
export function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalStringify).join(",") + "]";
  }
  if (value !== null && typeof value === "object") {
    const sorted = Object.keys(value as Record<string, unknown>).sort();
    const pairs = sorted.map(
      k => JSON.stringify(k) + ":" + canonicalStringify((value as Record<string, unknown>)[k])
    );
    return "{" + pairs.join(",") + "}";
  }
  return JSON.stringify(value);
}

// ===========================================================================
// Hook
// ===========================================================================

/**
 * Schema-aware owned-args state hook.
 *
 * Holds owned query state derived from spec.query (via parseArgs).
 * When useVizSchema(lockedType) resolves, runs promoteFragments once to
 * convert expressible fragments → chips (idempotent).
 * Every setter recomposes the full query and emits onSpecChange.
 */
export function useVizQuery(
  spec: VizSpec,
  onSpecChange: (next: VizSpec) => void,
): VizQueryVM {
  // Initialize from spec.query on mount (or spec change — see re-init logic below)
  const [queryState, setQueryState] = useState<VizQueryState>(() =>
    initVizQueryState(spec.query)
  );

  // Mirror the current queryState in a ref so dispatch can read the latest value
  // without a stale closure. Updated every render (before dispatch can be called).
  const queryStateRef = useRef<VizQueryState>(queryState);
  queryStateRef.current = queryState;

  // lastEmittedRef holds the CANONICAL serialization of the query we last emitted
  // via onSpecChange. When the spec prop arrives with the same canonical form we
  // emitted, we know it's our own echo and skip re-init.
  const lastEmittedRef = useRef<string>(canonicalStringify(spec.query));

  // Re-initialize state when spec.query changes from the outside (not from our
  // own onSpecChange calls). Detection uses canonical stringify so that
  // key-reordering by a backend round-trip is NOT treated as an external change.
  useEffect(() => {
    const incoming = canonicalStringify(spec.query);
    if (incoming !== lastEmittedRef.current) {
      // Genuinely different from what we last emitted → external change → re-init
      lastEmittedRef.current = incoming;
      setQueryState(initVizQueryState(spec.query));
      promotedForRef.current = null; // reset promote guard
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.query]);

  // Fetch schema for the locked type, or what several types share
  const types = viewTypes(queryState);
  const ownSchema = useVizSchema(queryState.lockedType);
  const sharedFields = useVizSharedSchema(types);
  const schema = types.length > 1 ? sharedFields : ownSchema;
  const filterKey = chipKey(queryState);

  // Keep a ref to the latest schema so dispatch always uses the freshest value
  // (avoids stale-closure issues when a state update triggers a re-render before
  // the schema ref is updated).
  const schemaRef = useRef<Schema | null>(null);
  schemaRef.current = schema;

  // Guard against double-promotion: track which (type, schema) pair we've
  // already promoted. Key = "<type>@<fieldNames>" — stable for a given schema.
  const promotedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!schema || filterKey === null) return;
    const key = `${filterKey}@${schema.fields.map(f => f.name).join(",")}`;
    if (promotedForRef.current === key) return;
    promotedForRef.current = key;

    const existing = queryState.filtersByType[filterKey] ?? [];
    const existingFields = new Set(existing.map(c => c.field));
    const { remaining, added } = promoteFragments(
      queryState.callerFragments,
      schema,
      existingFields,
    );
    if (added.length === 0) return;

    setQueryState(prev =>
      reduceVizQuery(prev, { type: "promoteChips", added, remaining })
    );
  }, [schema, filterKey]);
  // We deliberately omit queryState.callerFragments from deps to make promotion
  // run only when the schema arrives, not on every fragment change.
  // eslint-disable-next-line react-hooks/exhaustive-deps

  // Helper: compute next state, emit onSpecChange, update local state.
  // Uses queryStateRef/schemaRef so dispatch always sees the latest values even
  // inside React's batched state updates (avoids stale-closure issues).
  //
  // IMPORTANT (Finding 2 fix): all side effects (onSpecChange, ref mutations)
  // are performed OUTSIDE and AFTER setQueryState. React StrictMode
  // double-invokes setState updaters to detect impurity; performing effects
  // inside the updater would double-fire onSpecChange and corrupt bookkeeping.
  // `finish` adjusts the emitted spec beyond its query (setSort drops a column sort) in the
  // same onSpecChange, so the host never sees a half-applied change.
  const dispatch = (action: VizQueryAction, finish?: (next: VizSpec) => VizSpec): void => {
    // Compute next state via the pure reducer using the ref mirror (not stale closure)
    const next = reduceVizQuery(queryStateRef.current, action);
    // Compose and emit BEFORE setQueryState so lastEmittedRef is updated before
    // any effect triggered by the state change can observe the prop.
    const composed = composeFromState(next, schemaRef.current);
    lastEmittedRef.current = canonicalStringify(composed);
    const nextSpec = vizWithQuery(spec, composed);
    onSpecChange(finish ? finish(nextSpec) : nextSpec);
    // Pure state update — no side effects inside the updater.
    setQueryState(next);
  };

  const chips = queryState.filtersByType[filterKey ?? ""] ?? [];

  // addableFields = filterableFields(schema) minus fields that already have chips
  const activeFields = new Set(chips.map(c => c.field));
  const addableFields = schema
    ? filterableFields(schema)
        .map(f => f.name)
        .filter(name => !activeFields.has(name))
    : [];

  // Find schema field for addChip (must know initialFilterState)
  const schemaFieldMap = schema
    ? new Map(schema.fields.map(f => [f.name, f]))
    : new Map<string, SchemaField>();

  return {
    strip: queryState.strip,
    lockedType: queryState.lockedType,
    types,
    schema,
    chips,
    // The type row holds "any of these types" only when the view has no one type besides: beside one,
    // it is a second condition, which has to show (Codex, #896).
    fragments: queryState.callerFragments.filter((f) => queryState.lockedType !== null || !isAnyTypes(f)),
    addableFields,

    setStrip(next: StripState): void {
      dispatch({ type: "setStrip", strip: next });
    },

    setSort(sort_by: ServerSortKey, sort_order: "asc" | "desc"): void {
      dispatch({ type: "setStrip", strip: { ...queryStateRef.current.strip, sort_by, sort_order } }, withoutColumnSort);
    },

    setTypeLock(type: string | null): void {
      dispatch({ type: "setTypeLock", lockedType: type });
    },

    addChip(field: string): void {
      const schemaField = schemaFieldMap.get(field);
      if (!schemaField) return;
      dispatch({ type: "addChip", field, schemaField });
    },

    setChip(field: string, state: Record<string, unknown>): void {
      dispatch({ type: "setChip", field, state });
    },

    removeChip(field: string): void {
      dispatch({ type: "removeChip", field });
    },

    removeFragment(id: number): void {
      dispatch({ type: "removeFragment", id });
    },
    clearFilters(): void {
      dispatch({ type: "clearFilters" });
    },
  };
}
