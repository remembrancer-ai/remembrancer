import { useEffect, useMemo, useRef, useState } from 'react';
import { useAction, useRead, useTool } from '../lib/data.js';
import { count, counted, dayText, money, tokens } from '../lib/format.js';
import { go, href, usePlace } from '../lib/router.js';
import { curator, engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import type { CuratorStatus } from '../lib/types.js';
import { useVault } from '../lib/vault.js';
import { Icon } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { Head } from '../ui/head.js';
import { Button, ButtonLink, Card, Meter, Popover, Quiet, Shown, Tabs } from '../ui/parts.js';
import { SpendChart } from '../usage/chart.js';
import { certainty, csv, groupName, monthRange, PAGE, rangeOf, report, type By, type Range, type UsageGroup, type UsageReport } from '../usage/report.js';

const BY = [{ id: 'purpose', label: 'Purpose' }, { id: 'model', label: 'Model' }, { id: 'day', label: 'Day' }, { id: 'conversation', label: 'Chat' }] as const;

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** When Curator's day ends. With no zone set it is that of the computer Curator runs on, which may not be the reader's. */
export function resetsAt(zone: unknown, mine = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  if (typeof zone !== 'string' || zone.trim() === '') return 'Resets at midnight where the Curator runs';
  return zone === mine ? 'Resets at midnight' : `Resets at midnight in ${zone.split('/').at(-1)!.replaceAll('_', ' ')}`;
}

function Budget() {
  const { settings } = useVault();
  const status = useTool<CuratorStatus>(curator, 'curator-status', {}, { pollMs: 30_000 });
  const limits = settings.data?.domains.curator?.effective;
  const ceiling = limits?.['runDailyBudgetCents'], zone = limits?.['tz'];
  const budget = status.data?.daily_budget;
  if (!budget) return null;
  const { cap_usd: cap, spent_usd: spent } = budget;
  return (
    <Card title="Curator today" actions={<ButtonLink to={href('settings', 'curator')}>Change limits</ButtonLink>}>
      <div className="wa-budget">
        {cap === null ? <p>No daily limit</p> : <>
          <p><span>{spent === null ? `Limit ${money(cap)}, spend not known right now` : `${money(spent)} of ${money(cap)}`}</span><span className="wa-dim">{resetsAt(zone)}</span></p>
          {spent !== null && <Meter value={spent} max={cap} label="Spent of today’s limit" />}
          <p className="wa-dim">The limit covers wikis and nightly runs. Work that would go over it waits for the next day.</p></>}
        <p className="wa-dim">{typeof ceiling === 'number' ? `Runs you start have a limit of their own, up to ${money(ceiling / 100)} a day.` : 'Runs you start have a limit of their own.'}</p>
      </div>
    </Card>
  );
}

/** A day to pick. Typing one passes through other days, so it counts once the reader stops, or leaves the box. */
function DayBox({ value, onChange, ...limits }: { id: string; value: string; min?: string; max?: string; onChange: (day: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const settle = (): void => { if (text !== value) { if (text >= '2000') onChange(text); else setText(value); } };
  const latest = useRef(settle);
  latest.current = settle;
  useEffect(() => { const timer = setTimeout(() => latest.current(), 1200); return () => clearTimeout(timer); }, [text]);
  return <input className="wa-input" type="date" value={text} {...limits} onBlur={settle} onKeyDown={(event) => { if (event.key === 'Enter') settle(); }} onChange={(event) => setText(event.target.value)} />;
}

/** What the numbers leave out or rest on, a line each. */
function Fineprint({ report: { totals, reconciliation } }: { report: UsageReport }) {
  return (
    <div className="wa-fineprint">
      <p>When a provider doesn’t report a cost, it is estimated from the model’s price. <Link className="wa-link" to={href('settings', 'models')}>Models and prices</Link></p>
      {totals.incomplete_usage_events > 0 && <p>{counted(totals.incomplete_usage_events, 'call')} didn’t report full usage, so the real cost may be higher.</p>}
      {(totals.confirmed_events ?? 0) > 0 && <p>A provider’s own log confirms {money(totals.confirmed_usd)} for {counted(totals.confirmed_events!, 'call')} recorded here at {money(totals.confirmed_ledger_usd)}.</p>}
      {reconciliation && reconciliation.intervals > 0 && <p>OpenRouter reports {money(reconciliation.provider_usd)} for {counted(reconciliation.intervals, 'day')} of these. The calls recorded here in the same hours add up to {money(reconciliation.ledger_usd)}.{Math.abs(reconciliation.gap_usd) >= 0.005 && ' The difference can be estimates, or calls made with another key.'} Your card is charged 5.5% more, OpenRouter’s fee for buying credit.</p>}
    </div>
  );
}

/** The Tally: what the models cost, and what for. */
export default function UsagePage() {
  const { query } = usePlace();
  const { session } = useVault();
  const range = useMemo(() => rangeOf(query.get('from'), query.get('to')), [query]);
  const by: By = BY.find((entry) => entry.id === query.get('by'))?.id ?? 'purpose';
  const [limit, setLimit] = useState(50);
  const change = (next: Record<string, string | undefined>): void => { setLimit(50); go(href('usage', { ...Object.fromEntries(query), ...next }), { replace: true }); };
  // The chart needs the days whatever the split, and the Day split is the same answer.
  const days = useRead<UsageReport>(`usage-days:${JSON.stringify(range)}`, async () => ({ data: await report(range, 'day'), warnings: [] }));
  const other = useRead<UsageReport>(by === 'day' ? null : `usage:${JSON.stringify([range, by, limit])}`, async () => ({ data: await report(range, by, limit), warnings: [] }));
  const read = by === 'day' ? days : other;
  const month = monthRange();
  const last = rangeOf(null, null);
  const isRange = (one: Range): boolean => one.from === range.from && one.to === range.to;
  const { busy: saving, run } = useAction();
  const all = (): void => { void run(() => report(range, by).then(({ groups }) => download(`usage-by-${by}-${range.from}-to-${range.to}.csv`, csv(groups, by)), sayTrouble)); };
  const chats = useTool<{ conversations: Array<{ id: string; title: string | null }> }>(engine, 'list-conversations', by === 'conversation' ? { include_archived: true } : null);
  const chatName = (id: string) => { const chat = chats.data?.conversations.find((entry) => entry.id === id); return chat ? <Link className="wa-link" to={href('chat', id)}>{chat.title ?? 'Untitled chat'}</Link> : <span className="wa-dim">{chats.data ? 'Deleted chat' : 'A chat'}</span>; };
  const name = (group: UsageGroup) => (by === 'conversation' && group.conversation ? chatName(group.conversation) : by === 'day' ? dayText(group.day) : groupName(group, by));
  const inWords = `${dayText(range.from)} to ${dayText(range.to)}`;
  return (
    <div className="wa-page">
      <Head title="Usage" note="Model costs" actions={[{ label: saving ? 'Reading…' : 'Download', icon: 'download', run: all, off: saving || read.data?.groups.length === 0 }]}>
        <Popover label="Days" icon="calendar" look="outline" align="right" caret button={isRange(last) ? 'Last 30 days' : isRange(month) ? 'This month' : inWords}>{(close) => (
          <>
            {[{ name: 'Last 30 days', on: isRange(last), next: { from: undefined, to: undefined } }, { name: 'This month', on: isRange(month), next: month }].map(({ name: words, on, next }) => (
              <button key={words} type="button" className="wa-menu-item" aria-pressed={on} onClick={() => { change({ ...next }); close(); }}><span>{words}</span>{on && <Icon name="check" size={14} />}</button>
            ))}
            <div className="wa-filters">
              <label htmlFor="usage-from">From</label><DayBox id="usage-from" value={range.from} max={range.to} onChange={(from) => change({ from, to: range.to })} />
              <label htmlFor="usage-to">To</label><DayBox id="usage-to" value={range.to} min={range.from} onChange={(to) => change({ from: range.from, to })} />
            </div>
          </>
        )}</Popover>
      </Head>
      <div className="wa-columns">
        <section className="wa-card wa-column is-wide wa-spent" aria-label="Spend"><Shown read={days}>{({ totals, groups }) => (
          <>
            <div className="wa-spent-total"><strong>{money(totals.cost_usd)}</strong><span className="wa-dim">{counted(totals.events, 'call')}, {inWords}</span></div>
            {totals.events > 0 && <p className="wa-dim">{money(totals.provider_reported_usd)} billed by providers, {money(totals.estimated_usd)} estimated from prices</p>}
            {totals.unpriced_events > 0 && <p><Link className="wa-link" to={href('settings', 'models')}>{counted(totals.unpriced_events, 'call')} without a price</Link> <span className="wa-dim">not included</span></p>}
            {totals.cost_usd > 0 && <SpendChart range={range} days={groups} />}
          </>
        )}</Shown></section>
        {session.curator && <div className="wa-column"><Budget /></div>}
      </div>
      <div className="wa-bar is-split"><span className="wa-dim">Split by</span><Tabs label="Split by" value={by} tabs={BY} onChange={(next) => change({ by: next === 'purpose' ? undefined : next })} /></div>
      <Shown read={read} empty={(data) => data.groups.length === 0 && 'No model was used on these days.'}>{(data) => (
        <>
          <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>{BY.find((entry) => entry.id === by)!.label}</th><th className="is-num">Calls</th><th className="is-num">Tokens in</th><th className="is-num">Tokens out</th><th className="is-num">Cost</th></tr></thead><tbody>
            {data.groups.map((group, i) => <tr key={i}><td>{name(group)}</td><td className="is-num">{count(group.events)}</td><td className="is-num">{group.audio_seconds > 0 && group.input_tokens === 0 ? `${Math.round(group.audio_seconds / 60)} min heard` : tokens(group.input_tokens)}</td><td className="is-num">{group.audio_seconds > 0 && group.output_tokens === 0 ? '' : tokens(group.output_tokens)}</td>
              <td className="is-num" title={certainty(group)}>{group.events > 0 && group.unpriced_events === group.events ? <span className="wa-dim">No price set</span> : <>{money(group.cost_usd)}{group.unpriced_events > 0 && <span className="wa-dim"> + {count(group.unpriced_events)} without a price</span>}</>}</td></tr>)}
          </tbody></table></div>
          {data.group_count > data.groups.length && (limit < PAGE ? <div className="wa-actions is-start wa-hits-foot"><Button look="outline" onClick={() => setLimit(PAGE)}>Show {data.group_count > PAGE ? `the first ${count(PAGE)}` : 'all'} of {count(data.group_count)}</Button></div>
            : <Quiet>The {count(data.groups.length)} most expensive of {count(data.group_count)}. The download has all of them.</Quiet>)}
        </>
      )}</Shown>
      {days.data && <Fineprint report={days.data} />}
    </div>
  );
}
