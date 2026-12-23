import type { LanguageModel, LanguageModelUsage } from 'ai';
import { interpretToolArgs, DEFAULT_INTERPRET_TIMEOUT_MS } from './interpret-core.js';
import type { CallBilling } from './usage.js';
import { MAX_VIEW_TYPES, anyTypesOf, anyTypesQuery, viewTypes } from './any-types.js';
import { MAX_DISPLAY_FIELDS, sanitizeQueryArgs, sanitizeVizInput, presentVizSchema, type VizSpec } from './viz-emit.js';
import { currentDateLine } from './compose.js';
import { FILTER_OPS, filterKind, renderVocabulary, vizExampleNames, type SchemaFieldVocab, type VizVaultNames, type VizVocabulary } from './viz-vocab.js';

export { DEFAULT_INTERPRET_TIMEOUT_MS };

export type InterpretOutcome =
  | { ok: true; spec: VizSpec; usage: LanguageModelUsage; billing: CallBilling }
  | { ok: false; error: string };

/** The present-viz schema minus `pin` (the interpreter never pins; the board hosts the card), and with
 *  `sort_by` open to a field's name, which the rules allow and `withFieldSort` reads. A provider that
 *  holds the model to the schema would otherwise never let it write one (Codex, #895). */
export function interpretSchema(vault?: VizVaultNames) {
  const schema = presentVizSchema(vault);
  const { pin: _pin, query, ...properties } = schema.properties;
  const sort_by = { type: 'string', description: 'title, file_mtime, indexed_at, or a field of the type.' };
  return { ...schema, properties: { ...properties, query: { ...query, properties: { ...query.properties, sort_by } } } };
}

/** The interpreter's schema with the vault map at its defaults. */
export const INTERPRET_SCHEMA = interpretSchema();

/** Substituted for an empty renderVocabulary() output so the prompt never carries a blank line there. */
const NO_VOCAB_LINE = '(no schema vocabulary available — use your judgment for type and field names)';

/** The VizSpec rules block, shared verbatim by the phase-1 viz interpreter and the
 *  phase-3 board-plan interpreter. Its examples are built from the vault map's names (`vault`);
 *  with the map at its defaults the block is the text from before the map, which the prompt tests
 *  pin byte-identical. An example whose name the vault has none of is left neutral. */
export function vizSpecRules(vault?: VizVaultNames): string {
  const n = vizExampleNames(vault);
  const title = n.tasks !== null && n.status !== null ? `'${n.tasks} · ${n.status} != ${n.done}'` : `'<type> · <field> != <value>'`;
  const filter = n.status !== null ? `{${JSON.stringify(n.status)}:{"eq":${JSON.stringify(n.open)}}}` : '{"<field>":{"eq":"<value>"}}';
  const groupBy = n.status !== null ? `kanban defaults to ${n.status}` : 'set it for kanban';
  return `- kind: table (compare fields in columns), kanban (cards grouped by a field), list (simple checkbox view), calendar (month grid plotted by a date field). Default to table; use kanban when the request implies grouping, calendar when it centers on dates.
- title: short human label for the card header, e.g. ${title}.
- query: query-nodes arguments. types (array) scopes to node types, spelled as in the vocabulary; several show the notes of any of them. Leave it out only when the request names no kind of note. fields holds per-field filters (${filter}); query is free-text hybrid search — topical text ONLY, never a substitute for a field filter (names, dates and times such as "this week" or "upcoming" are field filters); a request for a topic that names no kind of note is the topic in query, with no types; also available: path_prefix (a folder, e.g. "Projects/"), title_contains, sort_by (title|file_mtime|indexed_at, or a field of the type), sort_order, limit.
- How a field is filtered depends on its kind, given after its name in the vocabulary. Any other operator finds nothing:
  - enum: eq, ne, one_of.
  - string: contains, eq, ne, one_of.
  - number: eq, ne, one_of, gt, gte, lt, lte.
  - date: eq, ne, gt, gte, lt, lte.
  - boolean: eq true or false.
  - list: includes, with one value ({"includes":"<value>"}).
  - link (names another note: a person, a company, a project): contains, with the name as the request gives it ({"contains":"<name>"}).
  - any kind: exists true (has a value) or false (empty).
- Dates are ISO YYYY-MM-DD strings. For a day that should move with the calendar, write $today, with whole days added or taken off when needed ($today+7d, $today-1d), as the value of eq, ne, gt, gte, lt or lte; the view fills in the real day each time it is read, so it stays right tomorrow. Use it for every relative phrase: due today is {"eq":"$today"}, overdue is {"lt":"$today"}, the next seven days is {"gte":"$today","lt":"$today+7d"}. Write a fixed date only when the request names one (today's date is below).
- display_fields: the 2-4 fields that matter for this view (8 max).
- group_by: the field rows are grouped by: a kanban's columns (${groupBy}), or a table's or list's sections, one per value (only when asked for; omit it for no sections). date_field: the calendar's date field — required for kind calendar. end_date_field: optional, for items that run from one date to another (a start and an end): the date field where each item ends; the item then shows on every day between.
- Filter only on fields the chosen type actually has (vocabulary below), and use exact enum spellings.`;
}

/** The rules block with the vault map at its defaults. */
export const VIZ_SPEC_RULES = vizSpecRules();

/** Stable-prefix system prompt: role + spec rules + vocabulary, date line LAST (bc6a7061). */
export function buildInterpretSystem(vocab: VizVocabulary, now?: Date): string {
  const rendered = renderVocabulary(vocab);
  return `You translate one plain-language request into a viz spec — a JSON object that renders a live query card on a board. Output ONLY the JSON object.

Spec rules:
${vizSpecRules(vocab.vault)}

Vault vocabulary — type (node count): field: kind · …
${rendered === '' ? NO_VOCAB_LINE : rendered}

${currentDateLine(now)}`;
}

export function buildInterpretPrompt(text: string, current?: VizSpec): string {
  if (!current) return `Create a card: ${text}`;
  return `Current spec:\n${JSON.stringify(asModelSpec(current))}\n\nApply ONLY this change and keep everything else exactly as-is: ${text}\nReturn the FULL updated spec.`;
}

const hasPlaceholder = (v: unknown): boolean => typeof v === 'string' && v.includes('{{');

/** `v` as the field spells it, when only its case differs; undefined when the field has no such value. */
function spelled(values: readonly string[], v: unknown): string | undefined {
  return values.find((x) => x === v) ?? values.find((x) => x.toLowerCase() === String(v).toLowerCase());
}

const asNumber = (v: unknown): unknown => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** One field's filter put in the words its kind answers, or what is wrong with it. */
function checkedOps(f: SchemaFieldVocab, ops: Record<string, unknown>): { ops: Record<string, unknown> } | { error: string } {
  const kind = filterKind(f);
  const out: Record<string, unknown> = {};
  for (const [given, raw] of Object.entries(ops)) {
    let op = given;
    let v = raw;
    // One value asked for in another kind's words means one thing on a list or a link: say it in theirs.
    if ((kind === 'list' || kind === 'link') && ['eq', 'includes', 'contains', 'one_of'].includes(op)) {
      const one = Array.isArray(v) && v.length === 1 ? v[0] : v;
      if (!Array.isArray(one)) { op = kind === 'list' ? 'includes' : 'contains'; v = one; }
    }
    if (!FILTER_OPS[kind].includes(op)) {
      return { error: `"${f.name}" is a ${kind} field, which "${op}" can't filter: use ${FILTER_OPS[kind].join(', ')}` };
    }
    // A number or a yes/no written as text would be compared as text, and find the wrong notes.
    if (kind === 'number' && op !== 'exists') v = Array.isArray(v) ? v.map(asNumber) : asNumber(v);
    if ((kind === 'boolean' || op === 'exists') && (v === 'true' || v === 'false')) v = v === 'true';
    if (f.enum_values?.length && ['eq', 'ne', 'one_of', 'includes'].includes(op)) {
      const values = f.enum_values;
      const right = (Array.isArray(v) ? v : [v]).map((x) => (hasPlaceholder(x) ? x : spelled(values, x)));
      if (right.includes(undefined)) return { error: `"${f.name}" has no value ${JSON.stringify(v)}: its values are ${values.join(', ')}` };
      v = Array.isArray(v) ? right : right[0];
    }
    out[op] = v;
  }
  return { ops: out };
}

/** The type a name means, whatever its case. */
function knownType(vocab: VizVocabulary, name: string): VizVocabulary['types'][number] | undefined {
  return vocab.types.find((t) => t.name === name) ?? vocab.types.find((t) => t.name.toLowerCase() === name.toLowerCase());
}

/** Whether the view being changed holds these very types as a list, which Engine reads as notes that have
 *  them all: a change to something else must not turn that into any of them. */
function keepsAllTypes(types: readonly string[], current?: VizSpec): boolean {
  return types.length > 1 && JSON.stringify(current?.query.types) === JSON.stringify(types);
}

/** A query with the types it shows as a list, the form the model reads and the checks check. Beside a
 *  `types` of its own, "any of these" is a second condition, and stays one. */
function withTypeList(query: Record<string, unknown>): Record<string, unknown> {
  const types = query.types === undefined ? anyTypesOf(query.where) : null;
  if (!types) return query;
  const { where: _where, ...rest } = query;
  return { ...rest, types };
}

/** A saved view as the model reads and writes one: its types are always a list. */
export function asModelSpec<T extends { query?: unknown }>(spec: T): T {
  const query = (spec.query ?? {}) as Record<string, unknown>;
  const listed = withTypeList(query);
  return listed === query ? spec : { ...spec, query: listed };
}

/** The query the model wrote, as Engine reads it: several types mean notes of any of them. */
function withAnyTypes(query: Record<string, unknown>, current?: VizSpec): Record<string, unknown> {
  return keepsAllTypes(viewTypes(query), current) ? query : anyTypesQuery(query);
}

/** What is wrong with a `where` of the model's own making, which nothing here checks. One the view had
 *  already, such as a starter board's, stays as it is. */
function whereError(query: Record<string, unknown>, current?: VizSpec): { error: string } | null {
  if (query.where === undefined || JSON.stringify(query.where) === JSON.stringify(current?.query.where)) return null;
  return { error: '"where" can\'t be written here: put each filter in fields, and several types in types' };
}

/**
 * A sort by one of the type's fields, which `query-nodes` has no key for, as the view's own column sort
 * (a table or a list sorts its rows by it, #846). Anything else is left for the checks to judge.
 */
function withFieldSort(raw: unknown, vocab: VizVocabulary): { raw: unknown; column_sort?: { field: string; order: 'asc' | 'desc' } } {
  const spec = raw as { kind?: unknown; query?: Record<string, unknown> } | null;
  const query = spec?.query;
  if (typeof query !== 'object' || query === null || typeof query.sort_by !== 'string') return { raw };
  const field = viewTypes(query).flatMap((name) => knownType(vocab, name)?.fields ?? []).find((f) => f.name === query.sort_by);
  if (!field || (spec!.kind !== 'table' && spec!.kind !== 'list')) return { raw };
  const { sort_by: _by, sort_order, ...rest } = query;
  // A table keeps this sort only while the field's column is shown (Codex, #895).
  const shown = Array.isArray((spec as Record<string, unknown>).display_fields) ? (spec as { display_fields: unknown[] }).display_fields : [];
  const display_fields = shown.includes(field.name) ? shown : [...shown.slice(0, MAX_DISPLAY_FIELDS - 1), field.name];
  return { raw: { ...spec, query: rest, display_fields }, column_sort: { field: field.name, order: sort_order === 'desc' ? 'desc' : 'asc' } };
}

/**
 * The spec checked against the vault (#890): a type or field it doesn't have, a comparison the field's
 * kind never answers, or a value it doesn't list gives a view that looks right and shows the wrong
 * notes, so each is an error the model gets one chance to correct. A filter the view had already
 * (`current`) is not the model's, and is left as it is.
 */
export function checkVizSpec(spec: VizSpec, vocab: VizVocabulary, current?: VizSpec): { value: VizSpec } | { error: string } {
  if (vocab.types.length === 0) return { value: spec };
  const names = Array.isArray(spec.query.types) ? spec.query.types.filter((t): t is string => typeof t === 'string') : [];
  if (names.length > MAX_VIEW_TYPES) return { error: `a view can show at most ${MAX_VIEW_TYPES} types` };
  const types: VizVocabulary['types'] = [];
  const spelledTypes: string[] = [];
  const currentTypes = viewTypes(current?.query ?? {});
  for (const name of names) {
    const known = knownType(vocab, name);
    if (known) types.push(known);
    const other = known ? undefined : spelled(vocab.other_types ?? [], name);
    if (!known && other === undefined && !hasPlaceholder(name) && !currentTypes.includes(name)) {
      return { error: `there is no type "${name}": the types are ${[...vocab.types.map((t) => t.name), ...(vocab.other_types ?? [])].join(', ')}` };
    }
    spelledTypes.push(known?.name ?? other ?? name);
  }
  const query: VizSpec['query'] = names.length > 0 ? { ...spec.query, types: spelledTypes } : spec.query;
  const given = spec.query.fields;
  if (typeof given !== 'object' || given === null || types.length === 0 || types.length < names.length) return { value: { ...spec, query } };

  const before = (current?.query.fields ?? {}) as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const [name, ops] of Object.entries(given as Record<string, unknown>)) {
    if (JSON.stringify(before[name]) === JSON.stringify(ops)) { fields[name] = ops; continue; }
    // The view shows notes of any of its types, and a filter finds only notes that have the field, so one
    // a type lacks would leave all of that type's notes out. A view of notes that have every one of its
    // types (`keepsAllTypes`) needs only one of them to have it, and so does "has none", which a note of a
    // type without the field meets.
    const hasNone = JSON.stringify(ops) === '{"exists":false}';
    const defs = types.flatMap((t) => t.fields.filter((f) => f.name === name));
    const lacking = (hasNone || keepsAllTypes(spelledTypes, current)) && defs.length > 0 ? undefined : types.find((t) => !t.fields.some((f) => f.name === name));
    if (lacking) {
      return { error: `type "${lacking.name}" has no field "${name}": its fields are ${lacking.fields.map((f) => f.name).join(', ') || 'none'}` };
    }
    if (typeof ops !== 'object' || ops === null || Array.isArray(ops)) return { error: `the filter on "${name}" must be an object such as {"eq": …}` };
    const values = [...new Set(defs.flatMap((f) => f.enum_values ?? []))];
    const checked = checkedOps({ ...defs[0]!, ...(values.length > 0 ? { enum_values: values } : {}) }, ops as Record<string, unknown>);
    if ('error' in checked) return checked;
    fields[name] = checked.ops;
  }
  return { value: { ...spec, query: { ...query, fields } } };
}

/**
 * The model's answer as a view that can be drawn, or what to tell it is wrong: shared by the view and
 * the board-plan interpreters, so a rule the prompt gives holds in both (Codex, #895).
 */
export function interpretedSpec(raw: unknown, vocab: VizVocabulary, current?: VizSpec): { value: VizSpec } | { error: string } {
  const sorted = withFieldSort(raw, vocab);
  const s = sanitizeVizInput(sorted.raw);
  if ('error' in s) return { error: s.error };
  // "Any of these types" written out is the list it means, and is checked as one (Codex, #897).
  const query = withTypeList(s.spec.query);
  const wrong = whereError(query, current);
  if (wrong) return wrong;
  const checked = checkVizSpec({ ...s.spec, query, ...(sorted.column_sort ? { column_sort: sorted.column_sort } : {}) }, vocab, current);
  return 'error' in checked ? checked : { value: { ...checked.value, query: withAnyTypes(checked.value.query, current) } };
}

/** The same for a query on its own, such as the notes a board plan pins: held to every rule a view's is. */
export function interpretedQuery(raw: unknown, vocab: VizVocabulary): { query: Record<string, unknown> } | { error: string } {
  const q = sanitizeQueryArgs(raw);
  if ('error' in q) return q;
  const query = withTypeList(q.query);
  const wrong = whereError(query);
  if (wrong) return wrong;
  const checked = checkVizSpec({ kind: 'table', title: '', query, display_fields: [] }, vocab);
  return 'error' in checked ? checked : { query: withAnyTypes(checked.value.query) };
}

export async function interpretVizSpec(o: {
  text: string; current?: VizSpec; vocab: VizVocabulary; model: LanguageModel; timeoutMs?: number;
}): Promise<InterpretOutcome> {
  const result = await interpretToolArgs<VizSpec>({
    text: o.text, current: o.current, model: o.model, timeoutMs: o.timeoutMs,
    config: {
      schema: interpretSchema(o.vocab.vault) as Record<string, unknown>,
      system: (now) => buildInterpretSystem(o.vocab, now),
      prompt: (text, current) => buildInterpretPrompt(text, current as VizSpec | undefined),
      sanitize: (raw) => interpretedSpec(raw, o.vocab, o.current),
      // Pre-refactor wording said "full spec", not "full object" — interpret-core's generic
      // default reads oddly for a viz spec, so restore the original phrasing here.
      correction: (e) => `Your previous output was invalid: ${e}. Return a corrected full spec.`,
    },
  });
  return result.ok ? { ok: true, spec: result.value, usage: result.usage, billing: result.billing } : result;
}
