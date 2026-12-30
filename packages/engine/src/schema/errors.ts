// src/schema/errors.ts
//
// Structured validation errors for schema-ops tools.
// Sets the error-shape contract surfaced in MCP envelope details.

import type { ValidationIssueCode } from '../validation/types.js';

// ClaimValidationReason is the outward-facing reason enum. It collapses the
// pipeline's fine-grained ValidationIssueCode set into reasons that are meaningful to a
// schema-change caller (e.g., COERCION_FAILED + TYPE_MISMATCH both surface as
// TYPE_MISMATCH).
export type ClaimValidationReason =
  | 'UNKNOWN_FIELD'
  | 'OVERRIDE_NOT_ALLOWED'
  | 'STRUCTURAL_INCOMPAT'
  | 'ENUM_INVALID'
  | 'TYPE_MISMATCH'
  | 'REQUIRED_MISSING';

export interface ValidationGroup {
  reason: ClaimValidationReason;
  field: string;
  count: number;
  /** Values by name. `stored_as` is there when a value isn't text: the number 3 and the text "3" have one name. */
  invalid_values?: Array<{ value: string; count: number; stored_as?: StoredAs }>;
  sample_nodes?: Array<{ id: string; title: string }>;
  message: string;
}

/** A stored value as `invalid_values` names it, and so as a `value_fixes` entry does. */
export function valueName(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export type StoredAs = 'number' | 'boolean' | 'list' | 'object' | 'mixed';
function storedAs(value: unknown): StoredAs | undefined {
  if (typeof value === 'string') return undefined;
  return typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : Array.isArray(value) ? 'list' : 'object';
}

export interface PerNodeIssue {
  node_id: string;
  title: string;
  field: string;
  code: ValidationIssueCode;
  value?: unknown;
}

export class SchemaValidationError extends Error {
  constructor(public readonly groups: ValidationGroup[]) {
    const total = groups.reduce((sum, g) => sum + g.count, 0);
    super(`Schema change rejected: ${groups.length} validation group(s), ${total} total issue(s)`);
    this.name = 'SchemaValidationError';
  }
}

const ISSUE_TO_REASON: Record<ValidationIssueCode, ClaimValidationReason | null> = {
  REQUIRED_MISSING: 'REQUIRED_MISSING',
  ENUM_MISMATCH: 'ENUM_INVALID',
  TYPE_MISMATCH: 'TYPE_MISMATCH',
  COERCION_FAILED: 'TYPE_MISMATCH',
  LIST_ITEM_COERCION_FAILED: 'TYPE_MISMATCH',
  MERGE_CONFLICT: null,
  INTERNAL_CONSISTENCY: null,
  TYPE_KEY_FIELD: null,
};

const SAMPLE_LIMIT = 5;

export function groupValidationIssues(issues: PerNodeIssue[]): ValidationGroup[] {
  const buckets = new Map<string, {
    reason: ClaimValidationReason;
    field: string;
    nodes: Array<{ id: string; title: string }>;
    values: Map<string, { count: number; stored_as: StoredAs | undefined }>;
  }>();

  for (const issue of issues) {
    const reason = ISSUE_TO_REASON[issue.code];
    if (!reason) continue;
    const key = `${reason}:${issue.field}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { reason, field: issue.field, nodes: [], values: new Map() };
      buckets.set(key, bucket);
    }
    bucket.nodes.push({ id: issue.node_id, title: issue.title });
    if (reason === 'ENUM_INVALID' && issue.value !== undefined) {
      const v = valueName(issue.value);
      const kind = storedAs(issue.value), known = bucket.values.get(v);
      bucket.values.set(v, { count: (known?.count ?? 0) + 1, stored_as: known && known.stored_as !== kind ? 'mixed' : kind });
    }
  }

  return Array.from(buckets.values()).map(b => {
    const group: ValidationGroup = {
      reason: b.reason,
      field: b.field,
      count: b.nodes.length,
      sample_nodes: b.nodes.slice(0, SAMPLE_LIMIT),
      message: buildMessage(b.reason, b.field, b.nodes.length, b.values),
    };
    if (b.reason === 'ENUM_INVALID' && b.values.size > 0) {
      group.invalid_values = Array.from(b.values.entries())
        .map(([value, { count, stored_as }]) => ({ value, count, ...(stored_as ? { stored_as } : {}) }))
        .sort((a, b) => b.count - a.count);
    }
    return group;
  });
}

function buildMessage(
  reason: ClaimValidationReason,
  field: string,
  count: number,
  values: Map<string, { count: number }>,
): string {
  switch (reason) {
    case 'ENUM_INVALID': {
      const valueList = Array.from(values.entries())
        .sort((a, b) => b[1].count - a[1].count)
        .map(([v, { count: c }]) => `${v} (${c})`)
        .join(', ');
      return `${count} node(s) have values that are not choices of field '${field}': ${valueList}. Say what to do with each in update-schema's value_fixes. Or change the values on those nodes, add them to the global field's enum_values, or set overrides_allowed.enum_values = true on the global field and give this type its own choices.`;
    }
    case 'TYPE_MISMATCH':
      return `${count} node(s) have values incompatible with the declared type of field '${field}'. Fix the values on those nodes, or change the global field's type.`;
    case 'REQUIRED_MISSING':
      return `${count} node(s) are missing required field '${field}'. Provide values on those nodes, mark the claim non-required, or provide a default_value.`;
    case 'UNKNOWN_FIELD':
      return `Claim references unknown global field '${field}'. Create it first with create-global-field.`;
    case 'OVERRIDE_NOT_ALLOWED':
      return `Claim overrides a property on field '${field}' that is not marked overrides_allowed. Set the corresponding overrides_allowed flag on the global field first.`;
    case 'STRUCTURAL_INCOMPAT':
      return `Claim on field '${field}' is structurally incompatible (e.g. enum override on a non-enum field).`;
  }
}
