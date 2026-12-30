// src/schema/type-overrides.ts
//
// The settings of its own a type has for a shared field ("overrides"), and which of them the
// shared field doesn't allow (#1010). Turning a permission off used to leave them in place.

import type Database from 'better-sqlite3';
import type { GlobalFieldDefinition } from '../validation/types.js';
import { patchSchemaDefinition } from './crud.js';

export const OVERRIDE_NAMES = ['required', 'default_value', 'enum_values', 'enum_groups', 'ai_guessable'] as const;
export type OverrideName = (typeof OVERRIDE_NAMES)[number];

/** One type's own settings for one shared field. */
export interface TypeOverrides { type: string; field: string; overrides: OverrideName[] }

/** Every type's own settings for a field, for each of which `keep` says whether to list it. */
export function listTypeOverrides(
  db: Database.Database,
  field: string,
  keep: (override: OverrideName) => boolean = () => true,
): TypeOverrides[] {
  return readOverrides(db, field).flatMap(row => {
    const overrides = row.overrides.filter(keep);
    return overrides.length > 0 ? [{ ...row, overrides }] : [];
  });
}

/** Own settings that the shared field doesn't allow, in every type. */
export function listDisallowedOverrides(db: Database.Database): TypeOverrides[] {
  const allowed = new Map((db.prepare(`
    SELECT name, overrides_allowed_required AS required, overrides_allowed_default_value AS default_value,
      overrides_allowed_enum_values AS enum_values, overrides_allowed_enum_groups AS enum_groups,
      overrides_allowed_ai_guessable AS ai_guessable FROM global_fields
  `).all() as Array<{ name: string } & Record<OverrideName, number>>).map(row => [row.name, row]));
  return readOverrides(db).flatMap(row => {
    const overrides = row.overrides.filter(override => allowed.get(row.field)?.[override] !== 1);
    return overrides.length > 0 ? [{ ...row, overrides }] : [];
  });
}

function readOverrides(db: Database.Database, field?: string): TypeOverrides[] {
  const rows = db.prepare(`
    SELECT schema_name AS type, field, required_override IS NOT NULL AS required, default_value_overridden = 1 AS default_value,
      enum_values_override IS NOT NULL AS enum_values, enum_groups_override IS NOT NULL AS enum_groups,
      ai_guessable_override IS NOT NULL AS ai_guessable
    FROM schema_field_claims ${field === undefined ? '' : 'WHERE field = ?'} ORDER BY schema_name, field
  `).all(...(field === undefined ? [] : [field])) as Array<{ type: string; field: string } & Record<OverrideName, number>>;
  return rows.map(row => ({ type: row.type, field: row.field, overrides: OVERRIDE_NAMES.filter(name => row[name] === 1) }));
}

/** What a change to a shared field leaves types without permission for. */
export interface PermissionChange {
  /** Whether the change itself takes a permission from a setting some type has. */
  turnsOff: boolean;
  /** Every setting not allowed after the change, including what was already left over: what a
   *  confirmed call clears, so also what the confirmation names. */
  notAllowed: TypeOverrides[];
}

export function permissionChange(
  db: Database.Database,
  current: GlobalFieldDefinition,
  input: { field_type?: string; overrides_allowed?: Partial<Record<OverrideName, boolean>> },
): PermissionChange {
  // A change of the field's type applies only these two of the permissions.
  const applied = input.field_type !== undefined && input.field_type !== current.field_type
    ? ['enum_groups', 'ai_guessable'] : OVERRIDE_NAMES;
  const before = (name: OverrideName): boolean => current.overrides_allowed[name] === true;
  const after = (name: OverrideName): boolean =>
    (applied.includes(name) ? input.overrides_allowed?.[name] : undefined) ?? before(name);
  return {
    turnsOff: listTypeOverrides(db, current.name, name => before(name) && !after(name)).length > 0,
    notAllowed: listTypeOverrides(db, current.name, name => !after(name)),
  };
}

/** `task (required), project (required, default_value)`; with the field where there are several. */
export function describeTypeOverrides(found: readonly TypeOverrides[], withField = false): string {
  return found.map(row => `${row.type}${withField ? `.${row.field}` : ''} (${row.overrides.join(', ')})`).join(', ');
}

/**
 * Clear types' own settings through the ordinary schema patch, in the two halves a change to the
 * shared field needs. `before` it: all but the choices, since a permission for groups can't go
 * while a type has its own. `after` it: the choices, so groups a type keeps are checked against
 * the choices the same change gives the shared field.
 */
export function clearTypeOverrides(db: Database.Database, found: readonly TypeOverrides[], half: 'before' | 'after'): void {
  for (const row of found) {
    const overrides = row.overrides.filter(name => (name === 'enum_values') === (half === 'after'));
    if (overrides.length > 0) clearOverrides(db, { ...row, overrides });
  }
}

function clearOverrides(db: Database.Database, { type, field, overrides }: TypeOverrides): void {
  const clears = (name: OverrideName): boolean => overrides.includes(name);
  patchSchemaDefinition(db, type, {
    update_field_claims: [{
      field,
      ...(clears('required') ? { required: null } : {}),
      ...(clears('default_value') ? { default_value_overridden: false } : {}),
      ...(clears('enum_values') ? { enum_values_override: null } : {}),
      ...(clears('enum_groups') ? { enum_groups_override: null } : {}),
      ...(clears('ai_guessable') ? { ai_guessable: null } : {}),
    }],
  });
}
