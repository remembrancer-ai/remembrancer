import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { go } from '../lib/router.js';
import { isNote, newTab, wantsTab } from '../note/tabs.js';

/** A link inside the app: a real address, followed without a page load. A new tab for a note is one above the editor. */
export function Link({ to, onClick, ...rest }: { to: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  const follow = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.button === 0) onClick?.(event);
    if (event.defaultPrevented) return;
    if (wantsTab(event) && isNote(to)) { event.preventDefault(); newTab(to); return; }
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(to);
  };
  return <a href={to} onClick={follow} onAuxClick={follow} {...rest} />;
}
