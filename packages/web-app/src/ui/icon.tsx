import { Icon as VizIcon, type IconName } from '@vault/viz-ui';

/** Lucide (ISC) icons the app needs and @vault/viz-ui has no use for. */
const EXTRA = {
  home: ['M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8', 'M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  chat: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  sliders: ['M21 4h-7', 'M10 4H3', 'M21 12h-9', 'M8 12H3', 'M21 20h-5', 'M12 20H3', 'M14 2v4', 'M8 10v4', 'M16 18v4'],
  activity: ['M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  schema: ['M21 5a9 3 0 1 1-18 0a9 3 0 0 1 18 0z', 'M3 5v14a9 3 0 0 0 18 0V5', 'M3 12a9 3 0 0 0 18 0'],
  send: ['M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z', 'm21.854 2.147-10.94 10.939'],
  globe: ['M22 12a10 10 0 1 1-20 0a10 10 0 0 1 20 0z', 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20', 'M2 12h20'],
  download: ['M12 15V3', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5'],
  alert: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  user: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'M16 7a4 4 0 1 1-8 0a4 4 0 0 1 8 0z'],
  merge: ['m8 6 4-4 4 4', 'M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22', 'm20 22-5-5'],
  mic: ['M12 19v3', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z'],
  archive: ['M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8', 'M10 12h4'],
  folder: ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z'],
  right: ['m9 18 6-6-6-6'],
  left: ['m15 18-6-6 6-6'],
  indent: ['M21 6H11', 'M21 12H11', 'M21 18H11', 'm3 8 4 4-4 4'],
  outdent: ['M21 6H11', 'M21 12H11', 'M21 18H11', 'm7 8-4 4 4 4'],
  'arrow-up': ['m5 12 7-7 7 7', 'M12 19V5'],
  'arrow-down': ['M12 5v14', 'm19 12-7 7-7-7'],
  'arrow-left': ['m12 19-7-7 7-7', 'M19 12H5'],
  'arrow-right': ['M5 12h14', 'm12 5 7 7-7 7'],
  'arrow-both': ['m18 8 4 4-4 4', 'M2 12h20', 'm6 8-4 4 4 4'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  sidebar: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 3v18'],
  sun: ['M16 12a4 4 0 1 1-8 0a4 4 0 0 1 8 0z', 'M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41'],
  moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z'],
  stop: ['M7 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z'],
  copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  out: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
} as const;

/** Short names for the viz-ui set, so pages read plainly. */
const SHARED = {
  table: 'b-table', kanban: 'b-kanban', list: 'b-list', calendar: 'b-calendar', sort: 'b-sort', filter: 'b-filter',
  properties: 'b-properties', search: 'b-search', plus: 'b-plus', down: 'b-chevron-down', sparkles: 'b-sparkles',
  refresh: 'b-refresh', check: 'b-check', close: 'b-x', pin: 'b-pin', file: 'b-file', link: 'b-link', tag: 'b-tag',
  more: 'b-more', stats: 'b-stats', coins: 'b-coins', boards: 'b-boards', eye: 'b-eye', trash: 'b-trash',
  pencil: 'b-pencil', book: 'b-book-open', rotate: 'b-rotate-cw', layers: 'b-layers', clock: 'b-clock', unlink: 'b-unlink',
} as const satisfies Record<string, IconName>;

export type Glyph = keyof typeof EXTRA | keyof typeof SHARED;

export function Icon({ name, size = 16, className = '' }: { name: Glyph; size?: number; className?: string }) {
  const style = { width: size, height: size, flex: 'none' };
  if (name in SHARED) return <VizIcon name={SHARED[name as keyof typeof SHARED]} className={className} style={style} />;
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} style={style} aria-hidden="true">
      {EXTRA[name as keyof typeof EXTRA].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** The Crowned Bookmark. */
export function Mark({ size = 18 }: { size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} className="wa-mark" aria-hidden="true"><path d="M5 3.5 8.5 7 12 2.5 15.5 7 19 3.5V21.5L12 17l-7 4.5z" /></svg>;
}
