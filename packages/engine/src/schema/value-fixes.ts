// src/schema/value-fixes.ts
//
// What a change to a type does with stored values that aren't choices of their field (#1011).
// They used to end the change: each had to be put right first, in calls and undos of their own.

import { z } from 'zod';
import type Database from 'better-sqlite3';
import { createFieldMap } from '../fields/field-map.js';
import { getGlobalField, updateGlobalField } from '../global-fields/crud.js';
import type { LoadedNodeState } from '../pipeline/node-state.js';
import { normalizeEnumValue } from '../validation/coerce.js';
import type { EffectiveField } from '../validation/types.js';
import { validateEffectiveFieldValue } from '../validation/validate.js';
import { valueName } from './errors.js';

export const valueFixSchema = z.object({
  field: z.string().describe('A single-choice field the type has after this call'),
  value: z.string().describe('The value that is not a choice, as a refusal\'s invalid_values gives it'),
  action: z.enum(['add_choice', 'change', 'clear']).describe('add_choice: make it a choice of the global field; change: replace it with `to`; clear: remove it, leaving the field empty'),
  to: z.string().optional().describe('The choice to change it to; only with action: change'),
});
export type ValueFix = z.infer<typeof valueFixSchema>;

/** Refuses fixes that contradict each other or leave out what to change to. */
export function checkValueFixes(fixes: readonly ValueFix[]): void {
  const seen = new Set<string>();
  for (const { field, value, action, to } of fixes) {
    const name = JSON.stringify([field, value]);
    if (seen.has(name)) throw new Error(`value_fixes says twice what to do with '${value}' in field '${field}'.`);
    seen.add(name);
    if ((action === 'change') !== (to !== undefined)) {
      throw new Error(`value_fixes for '${value}' in field '${field}': 'to' goes with action 'change', and only with it.`);
    }
  }
}

/** The fields whose choices the fixes add to: an undo needs each as it was before the change. */
export function fieldsWithNewChoices(fixes: readonly ValueFix[]): string[] {
  return [...new Set(fixes.filter(fix => fix.action === 'add_choice').map(fix => fix.field))];
}

/** The choices a call really added, by field: one that was there already is not among them. */
export type NewChoices = ReadonlyMap<string, readonly string[]>;

/** Makes the values the fixes add choices of their global fields. The type's claims are already as the change leaves them. */
export function addFixedChoices(db: Database.Database, type: string, fixes: readonly ValueFix[]): NewChoices {
  const newChoices = new Map<string, readonly string[]>();
  const claims = db.prepare('SELECT enum_values_override FROM schema_field_claims WHERE schema_name = ? AND field = ?');
  for (const name of new Set(fixes.map(fix => fix.field))) {
    const claim = claims.get(type, name) as { enum_values_override: string | null } | undefined;
    const field = getGlobalField(db, name);
    if (!claim || field?.field_type !== 'enum') {
      throw new Error(`value_fixes names '${name}', which is not a single-choice field that type '${type}' has after this change.`);
    }
    const added = fixes.filter(fix => fix.field === name && fix.action === 'add_choice');
    if (added.length === 0) continue;
    if (claim.enum_values_override !== null) {
      throw new Error(`Type '${type}' has its own choices for '${name}', so a new choice of the global field would not help it. Add it to the claim's enum_values_override instead.`);
    }
    const before = field.enum_values ?? [];
    const choices = [...before];
    for (const { value } of added) {
      const choice = normalizeEnumValue(value);
      if (choice === '') throw new Error(`An empty value can't be a choice of '${name}'.`);
      // Choices are matched whatever their case: "Active" already is the choice "active".
      if (!choices.some(known => known.toLowerCase() === choice.toLowerCase())) choices.push(choice);
    }
    if (choices.length === before.length) continue;
    updateGlobalField(db, name, { enum_values: choices });
    newChoices.set(name, choices.slice(before.length));
  }
  return newChoices;
}

/** A field without the choices the same call adds: they make "Active" fit once "active" is one, whatever was to be done with it. */
function withoutNewChoices(field: EffectiveField, newChoices: NewChoices): EffectiveField {
  const added = newChoices.get(field.field);
  const all = field.global_field.enum_values;
  if (!added || all === null) return field;
  const before = all.filter(choice => !added.includes(choice));
  return {
    ...field,
    global_field: { ...field.global_field, enum_values: before },
    // A type with its own choices keeps them; the others were given the global field's.
    ...(field.per_type_enum_values ? { per_type_enum_values: field.per_type_enum_values.map(own => own.values === all ? { ...own, values: before } : own) } : {}),
  };
}

/** A node's stored state with the fixes made, and which fields they changed. A value that fits without the choices the call adds is never touched. */
export function withValuesFixed(
  state: LoadedNodeState,
  effectiveFields: ReadonlyMap<string, EffectiveField>,
  fixes: readonly ValueFix[],
  newChoices: NewChoices,
): { state: LoadedNodeState; fixed: string[] } {
  const due = fixes.filter(({ field, value, action }) => {
    const claim = effectiveFields.get(field);
    const stored = Object.hasOwn(state.currentFields, field) ? state.currentFields[field] : null;
    return action !== 'add_choice' && claim !== undefined && stored !== null
      && valueName(stored) === value && !validateEffectiveFieldValue(field, stored, withoutNewChoices(claim, newChoices)).ok;
  });
  if (due.length === 0) return { state, fixed: [] };
  const currentFields = createFieldMap(state.currentFields);
  const rawFieldTexts = createFieldMap(state.rawFieldTexts);
  for (const { field, action, to } of due) {
    delete rawFieldTexts[field];
    if (action === 'change') currentFields[field] = to;
    else delete currentFields[field];
  }
  return { state: { ...state, currentFields, rawFieldTexts }, fixed: due.map(fix => fix.field) };
}
