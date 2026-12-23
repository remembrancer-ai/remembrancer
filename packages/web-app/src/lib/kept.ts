import { useMemo, useState } from 'react';

const MOST = 1000;
function read(key: string): string[] {
  try { const kept = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown; return Array.isArray(kept) ? kept.map(String) : []; } catch { return []; }
}

/** What the owner looked at and left as it is. The Engine has nowhere to note that, so this browser does. */
export function useKept(name: string): { has: (id: string) => boolean; keep: (id: string) => void } {
  const key = `remembrancer.${name}`;
  const [kept, setKept] = useState(() => read(key));
  const known = useMemo(() => new Set(kept), [kept]);
  return {
    has: (id) => known.has(id),
    keep: (id) => {
      const next = [...kept, id].slice(-MOST);
      setKept(next);
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Kept until the page is closed. */ }
    },
  };
}
