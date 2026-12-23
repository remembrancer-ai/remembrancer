/** "4 min ago", "3 h ago", "yesterday", then the date. */
export function ago(when: string | number | null | undefined, now = Date.now()): string {
  if (when === null || when === undefined || when === '') return '';
  const at = typeof when === 'number' ? when : Date.parse(when);
  if (!Number.isFinite(at)) return String(when);
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1 && minutes > -1) return 'just now';
  if (minutes < 0) return dayText(at, now);
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return minutes < 48 * 60 ? 'yesterday' : dayText(at, now);
}

/** "Dec 11", with the year when it is another. A plain date (2026-12-11) stays on its day in every zone. */
export function dayText(when: string | number | null | undefined, now = Date.now()): string {
  if (when === null || when === undefined || when === '') return '';
  const plain = typeof when === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(when);
  const date = new Date(plain ? `${when}T12:00:00` : when);
  if (Number.isNaN(date.getTime())) return String(when);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The day a fact starts or ends on. The Engine keeps a day without a time as midnight UTC: that is a date, not a moment in another zone. */
export function factDay(when: string | null | undefined, now = Date.now()): string {
  return dayText(when?.endsWith('T00:00:00.000Z') ? when.slice(0, 10) : when, now);
}

/** Today's date where the reader is, as a date input takes it. */
export function today(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function timeText(when: string | number): string {
  const date = new Date(when);
  return `${dayText(date.getTime())} · ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

/** Dollars: cents where they matter, more digits for a fraction of a cent. */
export function money(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return '—';
  if (usd !== 0 && Math.abs(usd) < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function count(n: number | null | undefined): string { return (n ?? 0).toLocaleString('en-US'); }

/** "1 note", "24 notes". */
export function counted(n: number, one: string, many = `${one}s`): string { return `${count(n)} ${n === 1 ? one : many}`; }

export function bytes(n: number | null | undefined): string {
  const size = n ?? 0;
  if (size >= 1 << 30) return `${(size / (1 << 30)).toFixed(1)} GB`;
  if (size >= 1 << 20) return `${(size / (1 << 20)).toFixed(1)} MB`;
  return `${Math.round(size / 1024)} KB`;
}

export function tokens(n: number | null | undefined): string {
  const total = n ?? 0;
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M`;
  if (total >= 1_000) return `${Math.round(total / 1_000)}K`;
  return String(total);
}

/** "update-node" → what a person calls it. */
const TOOL_WORDS: Record<string, string> = {
  'create-node': 'Created', 'update-node': 'Changed', 'edit-note': 'Edited', 'delete-node': 'Deleted', 'batch-mutate': 'Changed several notes',
  'merge-nodes': 'Merged', 'wiki-write': 'Wrote wiki page', 'create-schema': 'Added type', 'update-schema': 'Changed type', 'delete-schema': 'Removed type',
  'create-global-field': 'Added field', 'update-global-field': 'Changed field', 'rename-global-field': 'Renamed field', 'delete-global-field': 'Removed field',
  'recover-dates': 'Recovered dates', 'materialize-transcript': 'Made transcript note', 'archive-source': 'Archived recording', 'refresh-model-pricing': 'Refreshed model prices',
};

/** An undo record's description without the tool's name in front: `update-node: set 'x'` → `Changed: set 'x'`. */
export function changeText(description: string, tool: string): string {
  const said = TOOL_WORDS[tool];
  if (!said) return description;
  const rest = description.startsWith(`${tool}:`) ? description.slice(tool.length + 1).trim() : description;
  const many = /^update-node query: updating (\d+) node/.exec(rest);
  if (many) return `Changed ${counted(Number(many[1]), 'note')}`;
  return rest ? `${said}: ${rest.replace(/ \([+~\-/\d]+ claims\)$/, '')}` : said;
}

/** A note's name from its path. */
export const noteTitle = (path: string): string => path.split('/').pop()!.replace(/\.md$/, '');
