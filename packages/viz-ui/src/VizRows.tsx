import type { Schema } from '@vault/query-core';
import type { PreviewRef } from './preview-ref.js';
import { StatusPill } from './StatusPill.js';
import { dueLabel, todayKey } from './task-chip-state.js';
import type { VizBulkAPI } from './use-viz-bulk.js';
import { useStatusScale, useVizTimeZone } from './viz-client-context.js';
import type { TableSort, VizRow } from './viz-spec.js';
import { fieldText, groupRows, sortRows } from './viz-state.js';
import { SectionHead, type RowSections } from './VizTable.js';

/**
 * A table's rows on a phone, where its columns have no room: each node's name, then one line with its status
 * and the view's other fields. All of a row opens the node, or picks it while rows are being selected.
 */
export function VizRows({ rows: given, sort, sections, displayFields, statusField, schema, onOpenPreview, bulk }: {
  rows: VizRow[];
  /** A column sort, which the client applies; null keeps the order the query returned. */
  sort: TableSort | null;
  sections?: RowSections;
  displayFields: string[];
  statusField: string | null;
  schema: Schema | null;
  onOpenPreview?: (ref: PreviewRef) => void;
  /** Given while rows are being selected. */
  bulk?: VizBulkAPI;
}) {
  const scale = useStatusScale();
  const today = todayKey(useVizTimeZone());
  const rows = sort ? sortRows(given, { key: sort.key, dir: sort.order === 'asc' ? 1 : -1 }, scale) : given;
  const isDay = (field: string): boolean => schema?.fields.find((entry) => entry.name === field)?.type === 'date';
  const said = (row: VizRow): string => displayFields.filter((field) => field !== statusField).flatMap((field) => {
    const text = fieldText(row.fields[field]);
    // A day alone doesn't say which: "due Dec 18".
    return text === '' ? [] : [isDay(field) && /^\d{4}-\d\d-\d\d/.test(text) ? `${field} ${dueLabel(text.slice(0, 10), today)}` : text];
  }).join(' · ');
  const line = (row: VizRow) => {
    const status = statusField === null || !displayFields.includes(statusField) ? '' : fieldText(row.fields[statusField]);
    const rest = said(row);
    const picked = bulk?.isSelected(row.id) ?? false;
    return (
      <button key={row.id} data-row-id={row.id} type="button" className={`viz-prow${picked ? ' on' : ''}`} {...(bulk ? { role: 'checkbox', 'aria-checked': picked } : {})} onClick={() => (bulk ? bulk.toggleRow(row.id) : onOpenPreview?.({ nodeId: row.id }))}>
        {bulk && <span className="viz-prow-box" aria-hidden="true">{picked && '✓'}</span>}
        <span className="viz-prow-text"><span>{row.title}</span>{(status !== '' || rest !== '') && <span className="viz-prow-line">{status !== '' && <StatusPill value={status} />}{rest !== '' && <span>{rest}</span>}</span>}</span>
      </button>
    );
  };
  return (
    <div className="viz-body">
      {rows.length === 0 && <div className="viz-empty">No results</div>}
      {sections ? groupRows(rows, sections.field, scale, sections.byDay).map((group) => {
        const folded = sections.folded.has(group.value);
        return <div className="vsection" key={`section:${group.value}`}><SectionHead group={group} folded={folded} onToggle={() => sections.onToggle(group.value)} />{!folded && group.rows.map(line)}</div>;
      }) : rows.map(line)}
    </div>
  );
}
