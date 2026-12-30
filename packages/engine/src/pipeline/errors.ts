// src/pipeline/errors.ts
//
// Pipeline error predicates and codes.

import type { ValidationIssue } from '../validation/types.js';

/**
 * Determines whether tool-path writes should be blocked.
 * Tool writes proceed when the only error-severity issues are MERGE_CONFLICT
 * (which are schema-design problems, not bad data).
 */
export function hasBlockingErrors(
  issues: ValidationIssue[],
  toleratedExplicitNullFields: ReadonlySet<string> = new Set(),
): boolean {
  return blockingErrors(issues, toleratedExplicitNullFields).length > 0;
}

/** The issues that block a tool-path write, by the same rule. */
export function blockingErrors(
  issues: ValidationIssue[],
  toleratedExplicitNullFields: ReadonlySet<string> = new Set(),
): ValidationIssue[] {
  return issues.filter(i =>
    i.severity === 'error'
    && i.code !== 'MERGE_CONFLICT'
    // A field named like the type key blocks even as an explicit null (#445, #480).
    && !(i.code !== 'TYPE_KEY_FIELD' && i.field !== undefined && toleratedExplicitNullFields.has(i.field)),
  );
}
