import { useEffect } from 'react';
import { enterList, moveByKey, tickByKey, VIEW_LISTS, type Lists } from '@vault/viz-ui';
import { isNote } from '../note/tabs.js';
import { isCovered, isTyping, writeNext } from './cursor.js';

/** The app's own lists and tables. The views of @vault/viz-ui have the same keys of their own. */
const OWN: Lists = {
  rows: '.wa-table > tbody > tr, .wa-row, .wa-item, .wa-hit, .wa-leaf, .wa-due-row, .wa-linked',
  box: 'td > input[type="checkbox"], .vz-chip-check',
  beside: 'input, .wa-btn',
};
const ALL: Lists = { rows: `${VIEW_LISTS.rows}, ${OWN.rows}`, box: `${VIEW_LISTS.box}, ${OWN.box}`, beside: `${VIEW_LISTS.beside}, ${OWN.beside}` };

/** What the arrows stay in: a list beside a text ends where the text begins. */
const regionOf = (target: Element): Element | null => target.closest('dialog, nav, aside, .is-body, .wa-main');

/** The row last opened on each page, to go on from after Back. */
const opened = new Map<string, string>();
const nameOf = (row: Element): string | undefined => (row as HTMLElement).dataset['rowId'] ?? row.querySelector('a[href]')?.getAttribute('href') ?? row.getAttribute('href') ?? undefined;

function onClick({ target, detail }: MouseEvent): void {
  const row = target instanceof Element ? target.closest(ALL.rows) : null;
  if (!row) return;
  const name = row.closest('[data-list]') && nameOf(row);
  if (name) opened.set(location.pathname, name);
  // A press of Enter, which clicks without a pointer: the node it opens is to be written in.
  if (detail === 0 && isNote((target as Element).closest('a[href]')?.getAttribute('href') ?? '')) writeNext();
}

/** Down with nothing focused goes to the page's list, where a page is one (`data-list`), and from a search box to what it found. */
function start(event: KeyboardEvent, target: Element): void {
  if (event.key !== 'ArrowDown' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const searching = target.matches('input[type="search"], .viz-tb-search > input');
  if (!searching && (isTyping(target) || isCovered() || target.closest(`${ALL.rows}, aside, dialog, [role="dialog"], [role="menu"]`))) return;
  const list = searching ? regionOf(target) : document.querySelector('.wa-main [data-list]');
  if (!list) return;
  const last = opened.get(location.pathname);
  if (enterList(list, ALL, (row) => row.matches('.is-on') || (last !== undefined && nameOf(row) === last))) event.preventDefault();
}

/** A key nothing on the page had a use for. */
function onKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || !(event.target instanceof Element)) return;
  const { target } = event, region = regionOf(target);
  if (region && (tickByKey(event, region, OWN) || (event.type === 'keydown' && moveByKey(event, region, OWN)))) return;
  if (event.type !== 'keydown') return;
  // What was opened beside the list is closed again.
  if (event.key === 'Escape' && !isTyping(target) && !isCovered()) document.querySelector<HTMLElement>('.wa-main aside.is-over [aria-label="Close"]')?.click();
  else start(event, target);
}

export function useMoves(): void {
  useEffect(() => {
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKey);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKey);
      document.removeEventListener('click', onClick, true);
    };
  }, []);
}
