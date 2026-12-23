import { useTool, type Read } from '../lib/data.js';
import { counted } from '../lib/format.js';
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

/** What a type changed about a field for itself. */
export function changedHere(field: TypeField): Override[] {
  return [
    // The Engine keeps these even when set back to what the shared field says.
    ...(field.required_override !== null && field.required_override !== field.global_field.required ? ['required' as const] : []), ...(field.default_value_override.overridden ? ['default_value' as const] : []),
    ...(field.enum_values_override !== null && field.enum_values_override.join('\n') !== (field.global_field.enum_values ?? []).join('\n') ? ['enum_values' as const] : []), ...(field.enum_groups_override !== null && field.enum_groups_override !== undefined ? ['enum_groups' as const] : []),
    ...(field.ai_guessable_override !== null && field.ai_guessable_override !== field.global_field.ai_guessable ? ['ai_guessable' as const] : []),
  ];
}

export interface Propagation { nodes_affected: number; nodes_rerendered: number; defaults_populated: number; fields_orphaned: number }
/** What a change to a type would do to its notes, in words. */
export function propagationWords(change: Propagation): string[] {
  return [
    ...(change.defaults_populated > 0 ? [`${counted(change.defaults_populated, 'note gets', 'notes get')} the default value.`] : []),
    ...(change.fields_orphaned > 0 ? [`${counted(change.fields_orphaned, 'value stays', 'values stay')} in ${change.fields_orphaned === 1 ? 'its note' : 'their notes'}, but no longer ${change.fields_orphaned === 1 ? 'belongs' : 'belong'} to the type: nothing checks or offers ${change.fields_orphaned === 1 ? 'it' : 'them'}.`] : []),
    ...(change.nodes_rerendered > 0 ? [`${counted(change.nodes_rerendered, 'note file is', 'note files are')} rewritten.`] : []),
  ];
}

/** A refused schema change with each of its reasons, not only how many there are. */
export function schemaTrouble(error: unknown): string {
  const groups = error instanceof ToolError ? (error.details as { groups?: Array<{ message?: string }> } | undefined)?.groups : undefined;
  const reasons = (groups ?? []).flatMap((group) => (group.message ? [group.message] : []));
  return reasons.length > 0 ? reasons.join(' ') : errorText(error);
}

export function useFieldNames(): Read<Array<Pick<GlobalField, 'name' | 'field_type' | 'description'>>> { return useTool(engine, 'list-global-fields'); }
export function useField(name: string | null): Read<GlobalField> { return useTool<GlobalField>(engine, 'describe-global-field', name ? { name } : null); }
export function useTypeDetail(name: string | null): Read<TypeDetail> { return useTool<TypeDetail>(engine, 'describe-schema', name ? { name, include: ['coverage', 'orphans', 'overrides', 'relationship_views', 'classification'] } : null); }

/** A change to a schema, with its undo. */
export interface Changed { operation_id?: string }
