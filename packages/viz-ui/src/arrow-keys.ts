import { useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';

/**
 * Moving through lists and tables with the arrows (#1015). It reads the rows from the page itself, so one piece of
 * code serves a table, a task list, a kanban and the web app's own lists. The keys only move the focus: Enter on
 * what has it does what it always did.
 */
export interface Lists {
  /** What counts as a row. */
  rows: string;
  /** A row's tick box, which Space on the row's name ticks. */
  box: string;
  /** Controls beside a row's name, which are not where a row is entered. */
  beside: string;
}

/** The rows of the views here. A folded section's heading is one, or it could not be opened again. */
export const VIEW_LISTS: Lists = {
  rows: '.vtable > tbody > tr, .vtask, .viz-prow, .kcard, .vsection > .vsection-head',
  box: '.c-bulk-check > input, button.cbox',
  beside: 'input, .cbox, .row-caret, .vsection-toggle',
};

const CONTROLS = 'a[href], button:not(:disabled), input:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';
/** Where an arrow already has a use: text, a menu, a cell being changed. */
const OWN_ARROWS = 'input:not([type="checkbox"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [data-editing], [role="separator"], [role="menu"], [role="listbox"]';

/** Something in a row the focus can be on. `col` is its place in the row; null when it is all there is in it. */
interface Stop { el: HTMLElement; col: number | null }

const isShown = (el: HTMLElement & { checkVisibility?: () => boolean }): boolean => el.checkVisibility?.() ?? true;

function stopsOf(row: HTMLElement, { rows }: Lists): Stop[] {
  if (row.matches(CONTROLS)) return isShown(row) ? [{ el: row, col: null }] : [];
  const within = (part: HTMLElement): HTMLElement[] => [...part.querySelectorAll<HTMLElement>(CONTROLS)].filter((el) => el.closest(rows) === row && isShown(el));
  if (!('cells' in row)) return within(row).map((el, col, all) => ({ el, col: all.length === 1 ? null : col }));
  // In a table, by column: a cell that can be changed is one stop, whatever is in it.
  return [...(row as HTMLTableRowElement).cells].flatMap((cell): Stop[] => {
    const col = cell.colSpan > 1 ? null : cell.cellIndex;
    return cell.matches(CONTROLS) ? [{ el: cell, col }] : within(cell).map((el) => ({ el, col }));
  });
}

/** A row's own name, or the first thing in it. */
const nameOf = (stops: readonly Stop[], { beside }: Lists): Stop | undefined => stops.find(({ el }) => !el.matches(beside)) ?? stops[0];

/** The stop in the column asked for, or the last before it. */
const inColumn = (stops: readonly Stop[], col: number | null, lists: Lists): Stop | undefined =>
  (col === null || stops[0]?.col === null ? nameOf(stops, lists) : stops.find((stop) => stop.col === col) ?? [...stops].reverse().find((stop) => stop.col! < col) ?? nameOf(stops, lists));

function rowsIn(root: Element, { rows }: Lists): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(rows)];
}

/** The column the arrows keep to past a row without one, as an editor's cursor does past a short line. */
let kept: { el: Element; col: number | null } | null = null;

function focusOn(stop: Stop, row: HTMLElement, col: number | null): void {
  stop.el.focus({ preventScroll: true });
  // The browser would put it in the middle of the page each time.
  (stop.el.closest<HTMLElement>('td') ?? row).scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  kept = { el: stop.el, col };
}

type Press = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented' | 'preventDefault'> & { target: EventTarget | null };

const held = (event: Press): boolean => event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;

/** The row an unclaimed key was pressed in, and what has the focus there. */
function placeOf(event: Press, root: Element, lists: Lists): { row: HTMLElement; stops: Stop[]; at: number } | null {
  const target = event.target as Element | null;
  if (event.defaultPrevented || held(event) || !target?.closest || target.closest(OWN_ARROWS)) return null;
  const row = target.closest<HTMLElement>(lists.rows);
  if (!row || !root.contains(row)) return null;
  const stops = stopsOf(row, lists);
  const at = stops.findIndex(({ el }) => el.contains(target));
  return at === -1 ? null : { row, stops, at };
}

/**
 * Up and Down go to the row above and below, Home and End to the first and last, Left and Right through what is in
 * a row. False when there is nowhere to go: the page then scrolls, as it would have.
 */
export function moveByKey(event: Press, root: Element, lists: Lists): boolean {
  const { key } = event;
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: 1, End: -1 }[key];
  if (step === undefined) return false;
  const place = placeOf(event, root, lists);
  if (!place) return false;
  const { row, stops, at } = place;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const next = stops[at + step];
    if (!next) return false;
    event.preventDefault();
    focusOn(next, row, next.col);
    return true;
  }
  const all = rowsIn(root, lists);
  const from = all.indexOf(row);
  const col = kept?.el === stops[at]!.el ? kept.col : stops[at]!.col;
  // A row with nothing to stop at is passed over.
  for (let i = key === 'Home' ? 0 : key === 'End' ? all.length - 1 : from + step; i !== from && all[i]; i += step) {
    const next = inColumn(stopsOf(all[i]!, lists), col, lists);
    if (!next) continue;
    event.preventDefault();
    focusOn(next, all[i]!, col);
    return true;
  }
  return false;
}

/** Space on a row's name, or on one of its cells, ticks the row's box. A button beside the name keeps Space for itself. */
export function tickByKey(event: Press & { type: string; repeat?: boolean }, root: Element, lists: Lists): boolean {
  if (event.key !== ' ') return false;
  const place = placeOf(event, root, lists);
  if (!place) return false;
  const { row, stops, at } = place;
  const on = stops[at]!;
  if (on.el !== event.target || !(on.el.matches('td') || on.el === nameOf(stops, lists)?.el)) return false;
  const box = [...row.querySelectorAll<HTMLElement>(lists.box)].find((el) => el.closest(lists.rows) === row);
  if (!box || on.el === box) return false;
  event.preventDefault();
  // Letting go of Space is what presses a button in some browsers, so that is held back as well.
  if (event.type === 'keydown' && !event.repeat) box.click();
  return true;
}

/** Puts the focus on the name of a row: the one asked for, or the first in sight. */
export function enterList(root: Element, lists: Lists, wanted?: (row: HTMLElement) => boolean): boolean {
  const all = rowsIn(root, lists);
  const inSight = (row: HTMLElement): boolean => {
    let box = row.parentElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    return row.getBoundingClientRect().top >= Math.max(0, box?.getBoundingClientRect().top ?? 0);
  };
  const first = (wanted && all.find(wanted)) ?? all.find(inSight) ?? all[0];
  const from = first ? all.slice(all.indexOf(first)) : [];
  // Past a section's heading, unless there is nothing else.
  const row = from.find((one) => stopsOf(one, lists).some(({ el }) => !el.matches(lists.beside))) ?? from.find((one) => stopsOf(one, lists).length > 0);
  const stop = row && nameOf(stopsOf(row, lists), lists);
  if (!stop) return false;
  focusOn(stop, row, stop.col);
  return true;
}

/**
 * The arrow keys and Space for a view, on the element around its rows. What had the focus keeps it: when its row
 * goes (a task ticked off a list of open ones) the row now in its place gets it, and when a cell's editor closes, the cell.
 */
export function useArrowKeys<E extends HTMLElement>(lists: Lists = VIEW_LISTS): {
  ref: RefObject<E | null>;
  onKeyDown: (event: ReactKeyboardEvent<E>) => void;
  onKeyUp: (event: ReactKeyboardEvent<E>) => void;
  onFocus: (event: FocusEvent<E>) => void;
  onBlur: (event: FocusEvent<E>) => void;
} {
  const ref = useRef<E>(null);
  const was = useRef<{ row: HTMLElement; id: string | undefined; index: number; col: number | null } | null>(null);
  const note = (target: Element): void => {
    const row = target.closest<HTMLElement>(lists.rows);
    if (!row || !ref.current) { was.current = null; return; }
    const stop = stopsOf(row, lists).find(({ el }) => el.contains(target));
    was.current = { row, id: row.dataset['rowId'], index: rowsIn(ref.current, lists).indexOf(row), col: stop?.col ?? null };
  };
  useLayoutEffect(() => {
    const root = ref.current, before = was.current;
    if (!root || !before) return;
    const { activeElement, body } = root.ownerDocument;
    if (activeElement && activeElement !== body) { if (root.contains(activeElement)) note(activeElement); return; }
    const all = rowsIn(root, lists);
    const row = (before.row.isConnected ? before.row : undefined) ?? (before.id === undefined ? undefined : all.find((one) => one.dataset['rowId'] === before.id)) ?? all[Math.min(before.index, all.length - 1)];
    const stop = row && inColumn(stopsOf(row, lists), before.col, lists);
    if (stop) stop.el.focus({ preventScroll: true });
    else was.current = null;
  });
  return {
    ref,
    onKeyDown: (event) => { if (ref.current && !tickByKey(event, ref.current, lists)) moveByKey(event, columnOf(event.target) ?? ref.current, lists); },
    onKeyUp: (event) => { if (ref.current) tickByKey(event, ref.current, lists); },
    onFocus: (event) => note(event.target),
    // Left for something else, or for nothing. Another window taking over leaves the focus where it is.
    onBlur: (event) => { if (event.target.ownerDocument.activeElement !== event.target) was.current = null; },
  };
}

/** A kanban's cards go up and down in their own column. */
const columnOf = (target: EventTarget): Element | null => (target as Element).closest('.kcol');
