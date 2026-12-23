/** Engine's reasons for refusing the values of a write, in its words: one sentence a field. Empty
 *  when the refusal names none. */
export function refusedValues(details: unknown): string {
  const issues = (details as { issues?: unknown } | null | undefined)?.issues;
  if (!Array.isArray(issues)) return '';
  return issues.flatMap((issue: { message?: unknown; severity?: unknown } | null) =>
    issue?.severity !== 'warning' && typeof issue?.message === 'string' ? [issue.message] : []).join('. ');
}
