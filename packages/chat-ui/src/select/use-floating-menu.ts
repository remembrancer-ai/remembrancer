import { useLayoutEffect, type RefObject } from 'react';

/** Between the menu and what it opened from, and between it and the window's edge. */
const GAP = 4;
const EDGE = 8;

/**
 * Floats a menu over the page, under the thing it opened from (above it when there is more room
 * there), so opening it moves nothing. The menu stays where it is in the DOM, for its styles and for
 * what counts as inside it, and is drawn in the browser's top layer: a scrolling table or a dialog
 * can't cut it off. It needs `popover="manual"` and the `cell-popover-float` class. A browser without
 * popovers still draws it in place with `position: fixed`.
 */
export function useFloatingMenu(anchor: RefObject<HTMLElement | null>, menu: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const from = anchor.current;
    const el = menu.current;
    const view = from?.ownerDocument.defaultView;
    if (!from || !el || !view) return;
    if (typeof el.showPopover === 'function') el.showPopover();
    const place = (): void => {
      const at = from.getBoundingClientRect();
      el.style.maxHeight = '';
      const { width, height } = el.getBoundingClientRect();
      const below = view.innerHeight - at.bottom - GAP - EDGE;
      const above = at.top - GAP - EDGE;
      const up = height > below && above > below;
      const shown = Math.max(0, Math.min(height, up ? above : below));
      if (shown < height) el.style.maxHeight = `${shown}px`;
      el.style.top = `${up ? at.top - GAP - shown : at.bottom + GAP}px`;
      el.style.left = `${Math.max(EDGE, Math.min(at.left, view.innerWidth - width - EDGE))}px`;
    };
    place();
    // The page behind can still scroll; the menu's own scrolling moves nothing.
    const scrolled = (event: Event): void => { if (event.target !== el) place(); };
    view.addEventListener('scroll', scrolled, true);
    view.addEventListener('resize', place);
    // Its rows can come and go: it stays at what it opened from, and inside the window.
    const grown = typeof view.ResizeObserver === 'function' ? new view.ResizeObserver(place) : null;
    grown?.observe(el);
    return () => {
      grown?.disconnect();
      view.removeEventListener('scroll', scrolled, true);
      view.removeEventListener('resize', place);
    };
  }, [anchor, menu]);
}
