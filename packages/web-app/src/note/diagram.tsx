import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { errorText } from '../lib/server.js';
import type { Drawing } from './mermaid.js';

const DARK = '(prefers-color-scheme: dark)';
const isDark = (): boolean => { const { theme } = document.documentElement.dataset; return theme === undefined ? window.matchMedia?.(DARK).matches ?? false : theme === 'dark'; };

/** Whether the app is dark now; follows the choice and the system. */
function useDark(): boolean {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const look = (): void => setDark(isDark()), system = window.matchMedia?.(DARK), choice = new MutationObserver(look);
    choice.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    system?.addEventListener('change', look);
    return () => { choice.disconnect(); system?.removeEventListener('change', look); };
  }, []);
  return dark;
}

/** A link in a diagram opens like any other link to a site: in a new tab, never over the app. */
function follow(event: MouseEvent): void {
  const link = (event.target as Element).closest('a');
  if (!link) return;
  event.preventDefault();
  const to = link.getAttribute('href') ?? link.getAttribute('xlink:href') ?? '';
  if (/^(https?|mailto|obsidian):/i.test(to)) window.open(to, '_blank', 'noreferrer');
}

/** How wide a place is, in steps: a diagram isn't drawn again for every pixel of a window being resized. */
const STEP = 80, LEAST = 480;
const inSteps = (width: number): number => Math.max(LEAST, Math.floor(width / STEP) * STEP);

/** Mermaid, once a text has had a diagram. */
let loaded: typeof import('./mermaid.js') | null = null;
const load = async (): Promise<typeof import('./mermaid.js')> => (loaded ??= await import('./mermaid.js'));

type Shown = { drawing: Drawing } | { problem: string };

/** A diagram from its text. While it can't be drawn, as when it is still being written, `children` show, which are its text. */
export function Diagram({ text, children }: { text: string; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null), [width, setWidth] = useState<number | null>(null), [shown, setShown] = useState<Shown | null>(null);
  const dark = useDark(), id = `d${useId().replace(/\W/g, '')}`, first = useRef(true);
  useLayoutEffect(() => {
    const one = place.current!, measure = (): void => { if (one.clientWidth > 0) setWidth(inSteps(one.clientWidth)); };
    measure();
    if (typeof ResizeObserver === 'undefined') { setWidth((was) => was ?? LEAST); return undefined; }
    // At once: in the editor it only has a width when it is put in the text, and would show as code for a moment.
    const sizes = new ResizeObserver(() => flushSync(measure));
    sizes.observe(one);
    return () => sizes.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (width === null) return undefined;
    const kept = loaded?.keptDrawing(text, dark, width);
    if (kept) { setShown({ drawing: kept }); return undefined; }
    let here = true;
    // An answer that is still coming in changes its text many times a second.
    const later = setTimeout(() => {
      first.current = false;
      void load().then(({ drawDiagram }) => drawDiagram(text, dark, width))
        .then((drawing) => { if (here) setShown({ drawing }); }, (error: unknown) => { if (here) setShown({ problem: errorText(error) }); });
    }, first.current ? 0 : 400);
    return () => { here = false; clearTimeout(later); };
  }, [text, dark, width]);
  return (
    <div ref={place} className="wa-diagram">
      {shown && 'drawing' in shown
        // Mermaid cleans what it draws of anything that could run, and the page itself runs no script from a text.
        ? <div className="wa-diagram-in" onClick={follow} dangerouslySetInnerHTML={{ __html: shown.drawing.svg.replaceAll(shown.drawing.id, id) }} />
        : <>{children}{shown && <p className="wa-diagram-problem">This diagram can’t be drawn. {shown.problem.split('\n')[0]!.replace(/:$/, '.')}</p>}</>}
    </div>
  );
}
