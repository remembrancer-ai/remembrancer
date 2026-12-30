import { Select } from '@vault/chat-ui/select';
import type { VizSpec } from './viz-spec.js';
import { specWithGroupBy } from './viz-spec.js';

/**
 * GroupByPanel — the Layout menu's Group by picker (#573), for Table, List and Kanban. Picking a
 * field saves it as `group_by`; None (Table and List only: a kanban always has columns) removes it.
 * Either way the folded sections are dropped, since they named the old field's values.
 * `field` is the field the view groups by now (a kanban's default included); `options` are the
 * view's fields (groupByOptions).
 */
export function GroupByPanel({ spec, onSpecChange, field, options, allowNone }: {
  spec: VizSpec;
  onSpecChange: (next: VizSpec) => void;
  field: string | null;
  options: readonly string[];
  allowNone: boolean;
}) {
  return (
    <label className="viz-settings-row">
      <span className="viz-settings-label">Group by</span>
      <Select
        label="Group by"
        value={field ?? ''}
        placeholder="Choose a field"
        options={[...(allowNone ? [{ value: '', label: 'None' }] : []), ...options.map((f) => ({ value: f, label: f }))]}
        onChange={(next) => onSpecChange(specWithGroupBy(spec, next === '' ? null : next))}
      />
    </label>
  );
}
