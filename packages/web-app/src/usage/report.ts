import type { UsagePurpose } from '@vault/contract';
import type { Read } from '../lib/data.js';
import { engine } from '../lib/server.js';

export interface UsageTotals {
  events: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; audio_seconds: number;
  cost_usd: number; provider_reported_usd: number; estimated_usd: number; unpriced_events: number; incomplete_usage_events: number;
  /** What a provider’s own log later confirmed, against what was recorded for the same calls. */
  confirmed_usd?: number; confirmed_events?: number; confirmed_ledger_usd?: number;
}
/** OpenRouter’s own figure for the days it reported, against the calls recorded in the same hours. */
export interface Reconciliation { intervals: number; provider_usd: number; ledger_usd: number; gap_usd: number }
export interface UsageGroup extends UsageTotals {
  day?: string; service?: string; purpose?: string; provider?: string | null; model?: string | null; run?: string | null; conversation?: string | null; last_ts?: string;
  [dimension: string]: unknown;
}
export interface UsageReport { groups: UsageGroup[]; group_count: number; totals: UsageTotals; reconciliation?: Reconciliation; truncated?: boolean }
export type UsageRead = Read<UsageReport>;

export type By = 'purpose' | 'model' | 'day' | 'conversation';
/** Each way to split the spend, as the tool's own dimensions. */
export const DIMENSIONS: Record<By, string[]> = { purpose: ['service', 'purpose'], model: ['provider', 'model'], day: ['day'], conversation: ['conversation'] };

/** What each paid call is for, in the words the rest of the app uses. */
export const PURPOSES: Record<UsagePurpose, string> = {
  conversation: 'Chat', 'title-generation': 'Chat titles', 'viz-interpret': 'Describing a view', 'web-search': 'Web search', 'vision-extraction': 'Reading pictures and scans', 'audio-transcription': 'Transcripts',
  'wiki-synthesis': 'Wiki pages', 'project-home-refresh': 'Wiki pages: home refreshed on request', 'project-page-refresh': 'Wiki pages: one refreshed on request', 'topic-refresh-assessment': 'Wiki pages: checking the web for news', 'topic-inference': 'Suggesting a topic for a wiki', 'eval-wiki': 'Testing wiki prompts', reconcile: 'Checking memories: the older check',
  'entity-dossier': 'Dossiers', 'entity-dossier-rules': 'Dossiers: checking your rules',
  'memory-sweep': 'Collecting memories', 'memory-extraction-run': 'Collecting memories from nodes you chose', 'memory-consolidation': 'Comparing a new memory with the others', 'memory-consolidation-run': 'Comparing memories from nodes you chose', 'memory-check': 'Checking memories', 'memory-check-run': 'Checking memories on request', 'memory-subjects-run': 'Working out who memories are about',
  'conversation-sweep': 'Collecting memories from chats', 'conversation-capture-planner': 'Saving chats as nodes: planning', 'conversation-capture-coverage': 'Saving chats as nodes: checking', 'conversation-capture-composer': 'Saving chats as nodes: writing',
  'field-guess': 'Guessing fields', 'field-fill-run': 'Filling fields', 'type-notes-run': 'Giving nodes a type', 'org-sweep': 'Nightly organizing', journal: 'Journal',
};
/** Where a call was made, said where it tells two lines apart: a chat in the browser from one in Obsidian. */
const SERVICES: Record<string, string> = { 'chat-web': 'in the browser', 'chat-plugin': 'in Obsidian' };
const say = (word: string | null | undefined): string => (word ? word.replaceAll(/[-_]+/g, ' ') : 'not named');
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What a line of the report is about. */
export function groupName(group: UsageGroup, by: By): string {
  if (by === 'purpose') {
    const purpose = PURPOSES[group.purpose as UsagePurpose] ?? sentence(say(group.purpose)), where = SERVICES[group.service ?? ''];
    return where ? `${purpose} ${where}` : purpose;
  }
  if (by === 'model') return `${group.model ?? 'no model'}${group.provider ? ` (${group.provider})` : ''}`;
  if (by === 'conversation') return group.conversation ?? 'Not from a chat';
  return group.day ?? '';
}

/** How far a cost can be trusted. */
export function certainty(group: Pick<UsageTotals, 'cost_usd' | 'provider_reported_usd' | 'estimated_usd' | 'unpriced_events' | 'events'>): string {
  if (group.events > 0 && group.unpriced_events === group.events) return 'No price set';
  const some = group.unpriced_events > 0 ? `, ${group.unpriced_events} without a price` : '';
  if (group.provider_reported_usd > 0 && group.estimated_usd > 0) return `Part billed, part estimated${some}`;
  if (group.provider_reported_usd > 0) return `Billed by the provider${some}`;
  return group.estimated_usd > 0 ? `Estimated from prices${some}` : `Free${some}`;
}

/** One cell. A spreadsheet works out text that starts like a formula, quoted or not, so an apostrophe goes in front first. */
function cell(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The report as a table for a spreadsheet. */
export function csv(groups: readonly UsageGroup[], by: By): string {
  const numbers = ['events', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'audio_seconds', 'cost_usd', 'provider_reported_usd', 'estimated_usd', 'unpriced_events'] as const;
  return [[...DIMENSIONS[by], ...numbers].join(','), ...groups.map((group) => [...DIMENSIONS[by].map((name) => cell(group[name])), ...numbers.map((name) => cell(group[name]))].join(','))].join('\r\n');
}

const pad = (n: number): string => String(n).padStart(2, '0');
const dayOf = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export interface Range { from: string; to: string }
/** The range an address names, else the last 30 days, both ends included. */
export function rangeOf(from: string | null, to: string | null, now = new Date()): Range {
  const day = /^2\d{3}-\d{2}-\d{2}$/;
  const end = to && day.test(to) ? to : dayOf(now);
  const start = from && day.test(from) ? from : dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29));
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}
export const monthRange = (now = new Date()): Range => ({ from: dayOf(new Date(now.getFullYear(), now.getMonth(), 1)), to: dayOf(now) });

/** A range of local days as the tool's moments, with the offset its days are cut by. */
export function reportArgs({ from, to }: Range): { since: string; until: string; utc_offset_minutes: number } {
  const since = new Date(`${from}T00:00:00`);
  return { since: since.toISOString(), until: new Date(`${to}T23:59:59.999`).toISOString(), utc_offset_minutes: -since.getTimezoneOffset() };
}

/** A range as runs of days one offset cuts right. A day the clocks change on has two offsets, so it stands alone. */
function runsOf({ from, to }: Range): Array<Range & { offset: number | null }> {
  const runs: Array<Range & { offset: number | null }> = [];
  for (const at = new Date(`${from}T12:00:00`); dayOf(at) <= to; at.setDate(at.getDate() + 1)) {
    const day = dayOf(at);
    const start = new Date(`${day}T00:00:00`).getTimezoneOffset();
    const offset = start === new Date(`${day}T23:59:59.999`).getTimezoneOffset() ? -start : null;
    const last = runs.at(-1);
    if (last && offset !== null && last.offset === offset) last.to = day;
    else runs.push({ from: day, to: day, offset });
  }
  return runs;
}

/** The most lines the tool gives in one answer. */
export const PAGE = 1000;

/** The lines of a report, page after page, up to `most`. A line that moved between two answers is kept once. */
async function linesOf(args: object, by: By, most: number): Promise<UsageReport> {
  const lines = new Map<string, UsageGroup>();
  for (let offset = 0; ; offset += PAGE) {
    const { data } = await engine.run<UsageReport>('usage-report', { ...args, group_by: DIMENSIONS[by], limit: Math.min(PAGE, most - offset), ...(offset > 0 ? { offset } : {}) });
    for (const group of data.groups) lines.set(JSON.stringify(DIMENSIONS[by].map((name) => group[name] ?? null)), group);
    if (data.groups.length === 0 || offset + data.groups.length >= Math.min(most, data.group_count)) return { ...data, groups: [...lines.values()] };
  }
}

/** The report, split one way. Days are cut where the reader's clocks have them, also on a day the clocks change. */
export async function report(range: Range, by: By, most = Infinity): Promise<UsageReport> {
  const args = reportArgs(range);
  if (by !== 'day') return linesOf(args, by, most);
  const wholeOf = async (part: object) => (await engine.run<UsageReport>('usage-report', { ...part, limit: 1 })).data;
  const parts = await Promise.all(runsOf(range).map(async (run): Promise<UsageGroup[]> => {
    if (run.offset !== null) return (await linesOf({ ...reportArgs(run), utc_offset_minutes: run.offset }, 'day', Infinity)).groups;
    const { totals } = await wholeOf(reportArgs(run));
    return totals.events > 0 ? [{ ...totals, day: run.from }] : [];
  }));
  const { totals, reconciliation } = await wholeOf(args);
  const groups = parts.flat().sort((a, b) => String(b.day).localeCompare(String(a.day)));
  return { groups, group_count: groups.length, totals, ...(reconciliation ? { reconciliation } : {}) };
}

export interface Bar { from: string; to: string; cost: number; calls: number }
const MOST_BARS = 62;

/** The spend as bars, one a day, or one a week, month or year when days would be too thin to read. */
export function barsOf({ from, to }: Range, days: readonly UsageGroup[]): { every: 'day' | 'week' | 'month' | 'year'; bars: Bar[] } {
  const all: string[] = [];
  for (const at = new Date(`${from}T12:00:00`); dayOf(at) <= to; at.setDate(at.getDate() + 1)) all.push(dayOf(at));
  const ways = { day: (day: string) => day, week: (_day: string, i: number) => String(Math.floor(i / 7)), month: (day: string) => day.slice(0, 7), year: (day: string) => day.slice(0, 4) };
  const every = (['day', 'week', 'month'] as const).find((way) => new Set(all.map(ways[way])).size <= MOST_BARS) ?? 'year';
  const spent = new Map(days.map((group) => [group.day, group]));
  const bars = new Map<string, Bar>();
  all.forEach((day, i) => {
    const key = ways[every](day, i);
    const bar = bars.get(key) ?? { from: day, to: day, cost: 0, calls: 0 };
    const group = spent.get(day);
    bars.set(key, { from: bar.from, to: day, cost: bar.cost + (group?.cost_usd ?? 0), calls: bar.calls + (group?.events ?? 0) });
  });
  return { every, bars: [...bars.values()] };
}

/** The top of the scale: the next round amount, one whose half is written without rounding. */
export function topOf(most: number): number {
  const unit = 10 ** Math.floor(Math.log10(Math.max(most, 0.001)));
  const step = [1, 2, 4, 6, 8].find((n) => n * unit >= most * (1 - 1e-9)) ?? 10;
  return Number((step * unit).toPrecision(1));
}
