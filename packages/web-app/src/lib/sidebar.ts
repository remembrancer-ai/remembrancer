import { useEffect, useRef, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { useDismissOnOutside } from '@vault/viz-ui';

const KEY = 'remembrancer.sidebar';

/** Whether this browser collapses the sidebar to its icons; it doesn't until told to, nor when storage is off. */
export function readSlim(): boolean {
  try { return localStorage.getItem(KEY) === 'icons'; } catch { return false; }
}

export function keepSlim(slim: boolean): void {
  try {
    if (slim) localStorage.setItem(KEY, 'icons');
    else localStorage.removeItem(KEY);
  } catch { /* The choice lasts until the page closes. */ }
}

/** Long enough that a mouse on its way elsewhere doesn't open it, and one that slips off the edge doesn't close it. */
const REST = 200;

/**
 * What opens and closes a sidebar that is collapsed to its icons (`slim`): a mouse that rests on it, Tab, and for a
 * finger the button at its top (`show`). Picking something in it closes it, and it stays closed until the mouse comes back.
 */
export function useSlimSidebar(slim: boolean, open: boolean, setOpen: (open: boolean) => void): {
  ref: RefObject<HTMLElement | null>; show: (open: boolean) => void; events: HTMLAttributes<HTMLElement>;
} {
  const ref = useRef<HTMLElement>(null);
  const wait = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(wait.current), [slim]);
  const show = (next: boolean): void => { clearTimeout(wait.current); setOpen(next); };
  const showSoon = (next: boolean): void => {
    clearTimeout(wait.current);
    // Its own menu reaches past its edge: with that open, the mouse may leave.
    wait.current = setTimeout(() => { if (next || !ref.current?.querySelector('[aria-haspopup][aria-expanded="true"]')) setOpen(next); }, REST);
  };
  useDismissOnOutside(ref, slim && open, () => show(false));
  if (!slim) return { ref, show, events: {} };
  return { ref, show, events: {
    onPointerEnter: (event: PointerEvent) => { if (event.pointerType !== 'touch') showSoon(true); },
    onPointerLeave: (event: PointerEvent) => { if (event.pointerType !== 'touch') showSoon(false); },
    // Only Tab opens it: a closed dialog gives the focus back to the button here that opened it, and that isn't a reason to.
    onKeyUp: (event: KeyboardEvent) => { if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) show(true); },
    onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Escape' && open) { event.stopPropagation(); show(false); } },
    onBlur: (event: FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) show(false); },
  } };
}
