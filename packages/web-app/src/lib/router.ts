import { useSyncExternalStore } from 'react';

/** Where the app is mounted (WEB_APP_PATH on the Engine). */
export const BASE = '/app';

const listeners = new Set<() => void>();
const changed = (): void => { for (const listener of [...listeners]) listener(); };
if (typeof window !== 'undefined') window.addEventListener('popstate', changed);

export interface Place { path: string; parts: string[]; query: URLSearchParams }

export function placeOf(pathname: string, search: string): Place {
  const path = pathname.startsWith(BASE) ? pathname.slice(BASE.length) || '/' : pathname;
  const parts = path.split('/').filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  return { path, parts, query: new URLSearchParams(search) };
}

/** An address in the app from its parts: `href('note', id)`. */
export function href(...parts: Array<string | Record<string, string | undefined>>): string {
  const query = new URLSearchParams();
  const path = parts.flatMap((part) => {
    if (typeof part === 'string') return [encodeURIComponent(part)];
    for (const [name, value] of Object.entries(part)) if (value !== undefined && value !== '') query.set(name, value);
    return [];
  });
  const text = query.toString();
  return `${BASE}/${path.join('/')}${text ? `?${text}` : ''}`;
}

export function go(address: string, options: { replace?: boolean } = {}): void {
  if (address === location.pathname + location.search) return;
  history[options.replace ? 'replaceState' : 'pushState'](null, '', address);
  changed();
  if (!options.replace) document.querySelector('.wa-main')?.scrollTo(0, 0);
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const address = (): string => location.pathname + location.search;

export function usePlace(): Place {
  const now = useSyncExternalStore(subscribe, address);
  const at = now.indexOf('?');
  return placeOf(at === -1 ? now : now.slice(0, at), at === -1 ? '' : now.slice(at));
}
