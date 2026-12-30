import { Fragment, useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { LINK_COUNT_COLUMN, LINK_COUNT_LABEL, widgetForField, type LinkCountKind, type SchemaField } from '@vault/query-core';
import type { FieldAction } from './field-menu.js';
import { Icon, type IconName } from './icon.js';
import { useFloatingMenu } from '@vault/chat-ui/select';
import { NAME_SORT_KEY, type TableSort } from './viz-spec.js';

/** A column with a header: the node's name, a field, a link count, or the version. */
export type TableColumn = { is: 'name' } | { is: 'field'; field: string } | { is: 'links'; kind: LinkCountKind } | { is: 'version' };

/** What the menu on a column's header can change. A table without it is only read, or belongs to another table's row. */
export interface ColumnActions {
  /** Sorts by a column in the order asked for; `key` as in `TableSort`. */
  sort: (key: string, order: TableSort['order']) => void;
  /** Shows the fields in this order. */
  arrange: (fields: string[]) => void;
  /** Takes a column out of the view; null for one that has to stay. */
  hide: (column: TableColumn) => (() => void) | null;
  /** Opens the view's filters at the column's own; null for one that can't be filtered by. */
  filter: (column: TableColumn) => (() => void) | null;
  /** What can be done with the field itself, in every node. */
  field: (field: string) => readonly FieldAction[];
}

export interface ColumnMenuItem {
  label: string; icon: IconName;
  /** Why it can't be picked now, when that isn't plain to see. */
  off?: string | true;
  /** The sort in effect. */
  checked?: boolean;
  /** The column goes with it, and so does its header. */
  gone?: true;
  run: () => void;
}
export interface ColumnMenuGroup { title?: string; items: ColumnMenuItem[] }

/** The two orders of a column in words, by what it holds. */
function orderWords(column: TableColumn, field: SchemaField | undefined): [string, string] {
  if (column.is === 'links') return ['Sort fewest first', 'Sort most first'];
  const holds = column.is === 'name' ? 'text' : field ? widgetForField(field) : null;
  if (holds === 'text' || holds === 'textarea') return ['Sort A to Z', 'Sort Z to A'];
  if (holds === 'date') return ['Sort earliest first', 'Sort latest first'];
  if (holds === 'number') return ['Sort lowest first', 'Sort highest first'];
  return ['Sort ascending', 'Sort descending'];
}

/** The key a column sorts by; null for the version, which no view sorts by. */
export function columnSortKey(column: TableColumn): string | null {
  return column.is === 'field' ? column.field : column.is === 'name' ? NAME_SORT_KEY : column.is === 'links' ? LINK_COUNT_COLUMN[column.kind] : null;
}

/** What the column's header says. */
export function columnName(column: TableColumn): string {
  return column.is === 'field' ? column.field : column.is === 'name' ? 'Name' : column.is === 'links' ? LINK_COUNT_LABEL[column.kind] : 'version';
}

/** The fields with one of them in another place. */
export function fieldsMoved(fields: readonly string[], from: number, to: number): string[] {
  const next = [...fields];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export function columnMenu(column: TableColumn, { actions, fields, field, sort }: {
  actions: ColumnActions;
  fields: readonly string[];
  /** The column's field in the view's type. */
  field?: SchemaField;
  sort: TableSort | null;
}): ColumnMenuGroup[] {
  const key = columnSortKey(column);
  const order = (label: string, icon: IconName, way: TableSort['order']): ColumnMenuItem => ({ label, icon, checked: sort?.key === key && sort?.order === way, run: () => actions.sort(key!, way) });
  const [up, down] = orderWords(column, field);
  const filter = actions.filter(column);
  const look: ColumnMenuItem[] = [
    ...(key === null ? [] : [order(up, 'b-arrow-up', 'asc'), order(down, 'b-arrow-down', 'desc')]),
    ...(filter ? [{ label: column.is === 'name' ? 'Filter by name…' : column.is === 'links' ? 'Filter by this count…' : 'Filter by this field…', icon: 'b-filter' as const, run: filter }] : []),
  ];
  const place: ColumnMenuItem[] = [];
  if (column.is === 'field') {
    const at = fields.indexOf(column.field);
    place.push(
      { label: 'Move left', icon: 'b-arrow-left', ...(at === 0 ? { off: true as const } : {}), run: () => actions.arrange(fieldsMoved(fields, at, at - 1)) },
      { label: 'Move right', icon: 'b-arrow-right', ...(at === fields.length - 1 ? { off: true as const } : {}), run: () => actions.arrange(fieldsMoved(fields, at, at + 1)) },
    );
  }
  if (column.is !== 'name') {
    const hide = actions.hide(column);
    place.push({ label: column.is === 'links' ? 'Hide the link counts' : 'Hide this column', icon: 'b-eye-off', gone: true, ...(hide ? {} : { off: 'A table keeps at least one column beside the name.' }), run: hide ?? (() => undefined) });
  }
  const everywhere = column.is === 'field' ? actions.field(column.field) : [];
  return [{ items: look }, { items: place }, { title: 'In every node', items: [...everywhere] }].filter((group) => group.items.length > 0);
}

/** The menu of one column, floating under its header. */
export function ColumnMenu({ label, anchor, groups, onClose }: {
  label: string;
  anchor: RefObject<HTMLElement | null>;
  groups: ColumnMenuGroup[];
  /** `focus` says where the keyboard goes on: back to the header, or, its column being gone, to the first one. */
  onClose: (focus: 'header' | 'first' | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFloatingMenu(anchor, ref);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? ref.current?.querySelector<HTMLElement>('button:not(:disabled)');
    first?.focus({ preventScroll: true });
    const down = (event: PointerEvent): void => {
      const on = event.target as Node;
      // The header itself says what a click on it does.
      if (!ref.current?.contains(on) && !anchor.current?.contains(on)) close.current(null);
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [anchor]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Tab') { onClose('header'); return; }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose('header'); return; }
    const items = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 + (at < 0 ? 1 : 0) : event.key === 'Home' ? 0 : event.key === 'End' ? -1 : null;
    if (next === null) return;
    event.preventDefault();
    items.at(next % items.length)?.focus();
  };
  return (
    <div ref={ref} className="viz-col-menu cell-popover-float" popover="manual" role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {groups.map((group, i) => (
        <Fragment key={i}>
          {i > 0 && <div className="viz-pop-sep" />}
          <div role="group" aria-label={group.title}>
            {group.title && <div className="viz-pop-title">{group.title}</div>}
            {group.items.map((item) => (
              <button key={item.label} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} className={`viz-mi${item.checked ? ' on' : ''}`}
                disabled={item.off !== undefined} title={typeof item.off === 'string' ? item.off : undefined} onClick={() => { onClose(item.gone ? 'first' : 'header'); item.run(); }}>
                <Icon name={item.icon} /><span className="viz-mi-label">{item.label}</span>{item.checked && <Icon name="b-check" className="viz-mi-check" />}
              </button>
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
