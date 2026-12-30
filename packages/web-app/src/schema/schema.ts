import { useTool, type Read } from '../lib/data.js';
import { counted } from '../lib/format.js';
import { href } from '../lib/router.js';
import { engine, errorText, ToolError } from '../lib/server.js';

export type FieldType = 'string' | 'number' | 'date' | 'boolean' | 'reference' | 'enum' | 'list';
export type Override = 'required' | 'default_value' | 'enum_values' | 'enum_groups' | 'ai_guessable';
export interface EnumGroups { version: 1; groups: Array<{ name: string; values: string[]; label?: string }> }

export interface GlobalField {
  name: string; field_type: FieldType; description: string | null; enum_values: string[] | null; enum_groups: EnumGroups | null; enum_groups_hash: string;
  reference_target: string | null; default_value: unknown; required: boolean; ai_guessable: boolean; list_item_type: FieldType | null;
  overrides_allowed: Partial<Record<Override, boolean>>; claimed_by_types: string[]; node_count: number; orphan_count: number;
}

/** A field as one type has it, with what that type changed. */
export interface TypeField {
  name: string; type: FieldType; required: boolean; ai_guessable: boolean; default_value: unknown; enum_values?: string[]; reference_target?: string | null; list_item_type?: FieldType | null;
  required_override: boolean | null; default_value_override: { overridden: boolean }; enum_values_override: string[] | null; enum_groups_override: unknown; ai_guessable_override: boolean | null;
  sort_order: number; global_field: Pick<GlobalField, 'field_type' | 'overrides_allowed' | 'reference_target' | 'list_item_type' | 'enum_values' | 'required' | 'default_value' | 'ai_guessable'>;
}

export interface TypeDetail {
  name: string; icon: string | null; display_name: string | null; filename_template: string | null; default_directory: string | null; fields: TypeField[]; node_count: number;
  field_coverage: Record<string, { have_value: number; total: number }>; orphan_field_names: Array<string | { field: string; count?: number }>;
  relationship_views: RelationshipViews; relationship_views_hash: string;
  classification?: { fields: Record<string, { definition_hash?: string; global_definition_hash?: string }> };
}

export interface Relation { name: string; direction: 'incoming' | 'outgoing'; field: string; filter?: { types?: string[]; without_types?: string[] }; label?: string }
export type Metric = { op: 'count' } | { op: 'percentage'; matching_filter: { fields?: Record<string, Record<string, unknown>> } } | { op: 'min' | 'max'; field: string; date_mode?: 'calendar_date' };
export interface Rollup { name: string; relation: string; label?: string; description?: string; metric: Metric; filter?: object }
export interface RelationshipViews { state: string; relations: Array<{ definition: Relation; state: string }>; rollups: Array<{ definition: Rollup; state: string; unit?: string; type?: string }> }

export const TYPE_WORDS: Record<FieldType, string> = { string: 'Text', number: 'Number', date: 'Date', boolean: 'Yes or no', reference: 'Link', enum: 'Choice', list: 'List' };
export const FIELD_TYPES = Object.keys(TYPE_WORDS) as FieldType[];
/** A field type in a dropdown. */
export const typeOption = <T extends FieldType>(type: T): { value: T; label: string } => ({ value: type, label: TYPE_WORDS[type] });

/** Whether a field's values are picked from choices: one of them, or a list of them. */
export const hasChoices = (type: FieldType, item: FieldType | null | undefined): boolean => type === 'enum' || (type === 'list' && item === 'enum');

/** A field's kind of value in words: "Links to person", "Choice of 5". */
export function kindWords(field: { type: FieldType; reference_target?: string | null | undefined; list_item_type?: FieldType | null | undefined; enum_values?: string[] | null | undefined }): string {
  const target = field.reference_target ? ` to ${field.reference_target}` : '';
  switch (field.type) {
    case 'reference': return `Link${target}`;
    case 'enum': return `Choice of ${field.enum_values?.length ?? 0}`;
    case 'list': return field.list_item_type === 'reference' ? `Links${target}` : field.list_item_type && field.list_item_type !== 'string' ? `List of ${TYPE_WORDS[field.list_item_type].toLowerCase()}s` : 'List';
    default: return TYPE_WORDS[field.type];
  }
}

export function valueText(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map(valueText).join(', ') || 'None';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** What was typed into a default's box as the field's own kind of value; undefined when it isn't one. */
export function parseDefault(text: string, type: FieldType): unknown {
  const value = text.trim();
  if (value === '') return null;
  if (type === 'number') { const number = Number(value); return Number.isFinite(number) ? number : undefined; }
  if (type === 'boolean') return /^(yes|true)$/i.test(value) ? true : /^(no|false)$/i.test(value) ? false : undefined;
  if (type === 'list') return value.split(',').map((item) => item.trim()).filter(Boolean);
  return value;
}

/** A setting a type can have of its own, in words. */
export const OVERRIDE_WORDS: Record<Override, string> = { required: 'required', default_value: 'default', enum_values: 'choices', enum_groups: 'groups', ai_guessable: 'AI may fill it' };

/** One type's own settings for a field, as the Engine names them when a change no longer allows them. */
export interface TypeOverrides { type: string; field: string; overrides: Override[] }
/** The types a refused change to a shared field would leave with settings it doesn't allow, all of which a confirmed one clears; null for any other trouble. */
export function overridesInTheWay(error: unknown): TypeOverrides[] | null {
  if (!(error instanceof ToolError) || error.code !== 'CONFIRMATION_REQUIRED') return null;
  return (error.details as { type_overrides?: TypeOverrides[] } | undefined)?.type_overrides ?? null;
}

/** Settings a type still has of its own though the shared field doesn't let types differ on them. Groups aside: the Engine never leaves those. */
export function notAllowedHere(field: TypeField): Array<Exclude<Override, 'enum_groups'>> {
  const allowed = field.global_field.overrides_allowed;
  return [
    ...(field.required_override !== null && !allowed.required ? ['required' as const] : []), ...(field.default_value_override.overridden && !allowed.default_value ? ['default_value' as const] : []),
    ...(field.enum_values_override !== null && !allowed.enum_values ? ['enum_values' as const] : []), ...(field.ai_guessable_override !== null && !allowed.ai_guessable ? ['ai_guessable' as const] : []),
  ];
}

/** What a type changed about a field for itself. */
export function changedHere(field: TypeField): Override[] {
  return [
    // A setting equal to the shared field's changes nothing here.
    ...(field.required_override !== null && field.required_override !== field.global_field.required ? ['required' as const] : []), ...(field.default_value_override.overridden ? ['default_value' as const] : []),
    ...(field.enum_values_override !== null && field.enum_values_override.join('\n') !== (field.global_field.enum_values ?? []).join('\n') ? ['enum_values' as const] : []), ...(field.enum_groups_override !== null && field.enum_groups_override !== undefined ? ['enum_groups' as const] : []),
    ...(field.ai_guessable_override !== null && field.ai_guessable_override !== field.global_field.ai_guessable ? ['ai_guessable' as const] : []),
  ];
}

/** How many nodes of a type have a value in a field the type doesn't have. */
export const heldBy = (type: TypeDetail, field: string): number => type.orphan_field_names.reduce((held, entry) => typeof entry !== 'string' && entry.field === field ? entry.count ?? 0 : held, 0);

export interface Propagation { nodes_affected: number; nodes_rerendered: number; defaults_populated: number; fields_orphaned: number }
/** What a change to a type would do to its notes, in words. */
export function propagationWords(change: Propagation): string[] {
  return [
    ...(change.defaults_populated > 0 ? [`${counted(change.defaults_populated, 'node gets', 'nodes get')} the default value.`] : []),
    ...(change.fields_orphaned > 0 ? [`${counted(change.fields_orphaned, 'value stays', 'values stay')} in ${change.fields_orphaned === 1 ? 'its node' : 'their nodes'}, but ${change.fields_orphaned === 1 ? 'is' : 'are'} no longer part of the type.`] : []),
    ...(change.nodes_rerendered > 0 ? [`${counted(change.nodes_rerendered, 'node file is', 'node files are')} rewritten.`] : []),
  ];
}

/** Nodes with a value in a field, as a table to look through: any value, or this one, or one among these, on nodes of any type or of one. */
export const withField = (field: string, { is, among, of }: { is?: { value: unknown; item?: true }; among?: string[]; of?: string } = {}): string => href('explore', { view: JSON.stringify({
  kind: 'table', title: '', display_fields: [field],
  // A list is never equal to one of its items.
  query: { ...(of === undefined ? {} : { types: [of] }), fields: { [field]: among ? { one_of: among } : is === undefined ? { exists: true } : is.item ? { includes: is.value } : { eq: is.value } }, limit: 50 },
}) });

/** A value a refusal names. `stored_as` says what it is when it isn't text: the number 3 and the text "3" have one name. */
export interface NamedValue { value: string; count: number; stored_as?: 'number' | 'boolean' | 'list' | 'object' | 'mixed' }
/** One reason the Engine gives for refusing a change to a type or a field, with the nodes behind it. */
export interface Refusal {
  reason: 'ENUM_INVALID' | 'TYPE_MISMATCH' | 'REQUIRED_MISSING' | 'OVERRIDE_NOT_ALLOWED' | 'STRUCTURAL_INCOMPAT' | 'UNKNOWN_FIELD' | 'NAME_TAKEN';
  field: string; count: number; invalid_values?: NamedValue[]; sample_nodes?: Array<{ id: string; title: string }>;
}
export function refusals(error: unknown): Refusal[] {
  if (!(error instanceof ToolError)) return [];
  const { groups, field, node_ids: nodes } = (error.details ?? {}) as { groups?: Refusal[]; field?: string; node_ids?: string[] };
  return groups ?? (field && nodes ? [{ reason: 'NAME_TAKEN', field, count: nodes.length }] : []);
}

export function namedValueText({ value, stored_as }: NamedValue): string {
  return value.trim() === '' ? 'blank' : stored_as === 'list' ? `${valueText(JSON.parse(value))} (a list)` : value;
}

const A_VALUE: Partial<Record<FieldType, string>> = { number: 'a number', date: 'a date', boolean: 'yes or no', reference: 'a link' };
/** A refusal in words. `known` says what the field holds, when it is the one at hand. */
export function refusalWords({ reason, field, count: nodes, invalid_values: values = [] }: Refusal, known?: { name: string; field_type: FieldType }): string {
  const have = counted(nodes, 'node has', 'nodes have');
  switch (reason) {
    case 'ENUM_INVALID': {
      const named = values.slice(0, 6).map(namedValueText).join(', ');
      return `${have} a value in “${field}” that isn’t one of the choices${named ? `: ${named}${values.length > 6 ? ', …' : ''}` : ''}.`;
    }
    case 'TYPE_MISMATCH': {
      const wanted = known?.name === field ? A_VALUE[known.field_type] : undefined;
      return `${have} a value in “${field}” that ${wanted ? `isn’t ${wanted}` : 'doesn’t fit its field type'}.`;
    }
    case 'REQUIRED_MISSING': return `${have} no “${field}”, which is required.`;
    case 'OVERRIDE_NOT_ALLOWED': return `The shared field “${field}” doesn’t let a type have that setting of its own. Allow it on the shared field first.`;
    case 'STRUCTURAL_INCOMPAT': return `“${field}” can’t have that setting.`;
    case 'UNKNOWN_FIELD': return `There is no field “${field}” any more.`;
    case 'NAME_TAKEN': return `${have} a value in “${field}” already, so another field can’t take that name.`;
  }
}

/** Refusals the Engine words for programs, by their code. */
const TROUBLE: Record<string, string> = {
  CLASSIFICATION_STALE_DEFINITION: 'The choices of this field, or their groups, were changed somewhere else in the meantime. Close this and try again.',
  CLASSIFICATION_INVALID_CONFIG: 'A group can only have choices the field has. To remove a choice, take it out of its group first.',
  CLASSIFICATION_IN_USE: 'A figure on a type is worked out from one of these groups. Change or delete that figure first.',
  CLASSIFICATION_LIMIT_EXCEEDED: 'Too many nodes have this field to change its groups.',
  STALE_RELATIONSHIP_VIEWS: 'The figures of this type were changed somewhere else in the meantime. Close this and try again.',
};
/** Why a change to a type or a field was refused, as a sentence for the page. */
export function schemaTrouble(error: unknown): string {
  const found = refusals(error);
  if (found.length > 0) return found.map((refusal) => refusalWords(refusal)).join(' ');
  if (!(error instanceof ToolError)) return errorText(error);
  const { reason, uncoercible } = (error.details ?? {}) as { reason?: string; uncoercible?: unknown };
  if (uncoercible) return 'More values can’t be converted now than in the preview. Close this and look again.';
  return TROUBLE[reason ?? ''] ?? TROUBLE[error.code] ?? errorText(error);
}

export function useFieldNames(): Read<Array<Pick<GlobalField, 'name' | 'field_type' | 'description'>>> { return useTool(engine, 'list-global-fields'); }
export function useField(name: string | null): Read<GlobalField> { return useTool<GlobalField>(engine, 'describe-global-field', name ? { name } : null); }
export function useTypeDetail(name: string | null): Read<TypeDetail> { return useTool<TypeDetail>(engine, 'describe-schema', name ? { name, include: ['coverage', 'orphans', 'overrides', 'relationship_views', 'classification'] } : null); }

/** A change to a schema, with its undo. */
/** What a write answers with: the undo of what it did, or of each of its steps. */
export interface Changed { operation_id?: string | string[] }
