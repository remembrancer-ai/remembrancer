import type { PointerEvent as ReactPointerEvent } from 'react';

/** How far a pressed pointer moves before the column goes with it. */
const DRAG_PX = 6;
/** How near the table's edge a dragged column scrolls it, and by how much at a time. */
const EDGE_PX = 32;
const SCROLL_PX = 12;
const HOLD_MS = 500;
/** How far a finger may move and still be holding. */
const HOLD_PX = 10;

/**
 * Drags a column by its header. A line shows where it would go, drawn on the headers themselves so that no row is
 * rendered again on the way. Escape calls it off. `onDrop` is given the column's new place among `heads`, and
 * `onDrag` is called once it is no longer a click.
 */
export function startColumnDrag(event: ReactPointerEvent<HTMLElement>, { heads, at, onDrag, onDrop }: {
  /** The headers of the columns that can change places, in order. */
  heads: () => HTMLElement[];
  at: number;
  onDrag: () => void;
  onDrop: (to: number) => void;
}): void {
  const { pointerId, clientX: startX, currentTarget: head } = event;
  const view = head.ownerDocument.defaultView!;
  const scroller = head.closest<HTMLElement>('.viz-body');
  let x = startX;
  let dragging = false;
  let slot = at;
  let frame = 0;
  const unmark = (): void => { for (const one of heads()) delete one.dataset['drop']; };
  const show = (): void => {
    const all = heads();
    // Left of the first header whose middle is right of the pointer.
    const found = all.findIndex((one) => { const box = one.getBoundingClientRect(); return x < box.left + box.width / 2; });
    slot = found === -1 ? all.length : found;
    unmark();
    // There are none when the table went away on the way.
    if (all.length === 0 || slot === at || slot === at + 1) return;
    if (slot < all.length) all[slot]!.dataset['drop'] = 'before';
    else all.at(-1)!.dataset['drop'] = 'after';
  };
  const scroll = (): void => {
    const box = scroller!.getBoundingClientRect();
    const by = x < box.left + EDGE_PX ? -SCROLL_PX : x > box.right - EDGE_PX ? SCROLL_PX : 0;
    if (by !== 0) { scroller!.scrollLeft += by; show(); }
    frame = view.requestAnimationFrame(scroll);
  };
  const move = (moved: PointerEvent): void => {
    if (moved.pointerId !== pointerId) return;
    x = moved.clientX;
    if (!dragging) {
      if (Math.abs(x - startX) < DRAG_PX) return;
      dragging = true;
      head.dataset['dragging'] = '';
      onDrag();
      if (scroller) frame = view.requestAnimationFrame(scroll);
    }
    show();
  };
  const stop = (): void => {
    view.cancelAnimationFrame(frame);
    unmark();
    delete head.dataset['dragging'];
    view.removeEventListener('pointermove', move);
    view.removeEventListener('pointerup', up);
    view.removeEventListener('pointercancel', stop);
    view.removeEventListener('blur', stop);
    view.removeEventListener('keydown', key, true);
  };
  const up = (lifted: PointerEvent): void => {
    if (lifted.pointerId !== pointerId) return;
    stop();
    const to = slot > at ? slot - 1 : slot;
    if (dragging && head.isConnected && to !== at) onDrop(to);
  };
  const key = (pressed: KeyboardEvent): void => {
    if (pressed.key !== 'Escape' || !dragging) return;
    pressed.preventDefault();
    pressed.stopPropagation();
    stop();
  };
  view.addEventListener('pointermove', move);
  view.addEventListener('pointerup', up);
  view.addEventListener('pointercancel', stop);
  view.addEventListener('blur', stop);
  view.addEventListener('keydown', key, true);
}

/** Waits for a finger to be held on a header. Safari on a phone makes no right click of it by itself. */
export function startHold(event: ReactPointerEvent<HTMLElement>, onHeld: () => void): void {
  const { pointerId, clientX, clientY } = event;
  const view = event.currentTarget.ownerDocument.defaultView!;
  const timer = view.setTimeout(() => { stop(); onHeld(); }, HOLD_MS);
  const move = (moved: PointerEvent): void => { if (moved.pointerId === pointerId && Math.hypot(moved.clientX - clientX, moved.clientY - clientY) > HOLD_PX) stop(); };
  const stop = (): void => {
    view.clearTimeout(timer);
    view.removeEventListener('pointermove', move);
    for (const name of ['pointerup', 'pointercancel', 'contextmenu'] as const) view.removeEventListener(name, stop, true);
  };
  view.addEventListener('pointermove', move);
  for (const name of ['pointerup', 'pointercancel', 'contextmenu'] as const) view.addEventListener(name, stop, true);
}
