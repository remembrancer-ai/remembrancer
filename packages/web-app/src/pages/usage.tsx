import { useEffect, useMemo, useRef, useState } from 'react';
import { SpendCard, type SpendCardSpec } from '@vault/viz-ui';
import { useAction, useRead, useTool } from '../lib/data.js';
import { count, counted, dayText, money, tokens } from '../lib/format.js';
import { go, href, usePlace } from '../lib/router.js';
import { curator, engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import type { CuratorStatus } from '../lib/types.js';
import { useVault } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Menu, Meter, Pair, Quiet, Row, Shown, Stat, Tabs } from '../ui/parts.js';
import { certainty, csv, groupName, monthRange, PAGE, rangeOf, report, type By, type Range, type UsageGroup, type UsageReport } from '../usage/report.js';

const BY = [{ id: 'purpose', label: 'What for' }, { id: 'model', label: 'Model' }, { id: 'day', label: 'Day' }, { id: 'conversation', label: 'Chat' }] as const;

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Budget() {
  const { settings } = useVault();
  const status = useTool<CuratorStatus>(curator, 'curator-status', {}, { pollMs: 30_000 });
  const ceiling = settings.data?.domains.curator?.effective['runDailyBudgetCents'];
  const budget = status.data?.daily_budget;
  if (!budget) return null;
  return (
    <section className="wa-card"><header className="wa-card-head"><h2>Curator today</h2><ButtonLink to={href('settings', 'curator')}>Change limits</ButtonLink></header>
      <dl className="wa-pairs">
        <Pair name="Wikis and nights">{budget.cap_usd === null ? `${money(budget.spent_usd)}, with no cap` : <>{money(budget.spent_usd)} of {money(budget.cap_usd)}<Meter value={budget.spent_usd ?? 0} max={budget.cap_usd} label="Spent of today’s cap" /></>}</Pair>
        <Pair name="Runs you start">{typeof ceiling === 'number' ? `Up to ${money(ceiling / 100)} a day between them, each with a limit of its own` : 'Each with a limit of its own'}</Pair>
      </dl>
      <Quiet>Each call is checked against the cap before it is sent. What doesn’t fit is left for another day.</Quiet></section>
  );
}

/** A day to pick. Typing one passes through other days, so it counts once the reader stops, or leaves the box. */
function DayBox({ value, onChange, ...limits }: { value: string; min?: string; max?: string; onChange: (day: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const settle = (): void => { if (text !== value) { if (text >= '2000') onChange(text); else setText(value); } };
  const latest = useRef(settle);
  latest.current = settle;
  useEffect(() => { const timer = setTimeout(() => latest.current(), 1200); return () => clearTimeout(timer); }, [text]);
  return <input className="wa-input" type="date" value={text} {...limits} onBlur={settle} onKeyDown={(event) => { if (event.key === 'Enter') settle(); }} onChange={(event) => setText(event.target.value)} />;
}

/** The Tally: what the models cost, and what for. */
export default function UsagePage() {
  const { query } = usePlace();
  const { session } = useVault();
  const range = useMemo(() => rangeOf(query.get('from'), query.get('to')), [query]);
  const by: By = BY.find((entry) => entry.id === query.get('by'))?.id ?? 'purpose';
  const [limit, setLimit] = useState(50);
  const [card, setCard] = useState<SpendCardSpec>({ kind: 'spend', title: 'Spend', range: '30d' });
  const change = (next: Record<string, string | undefined>): void => { setLimit(50); go(href('usage', { ...Object.fromEntries(query), ...next }), { replace: true }); };
  const read = useRead<UsageReport>(`usage:${JSON.stringify([range, by, limit])}`, async () => ({ data: await report(range, by, limit), warnings: [] }));
  const month = monthRange();
  const last = rangeOf(null, null);
  const isRange = (other: Range): boolean => other.from === range.from && other.to === range.to;
  const { busy: saving, run } = useAction();
  const all = (): void => { void run(() => report(range, by).then(({ groups }) => download(`usage-by-${by}-${range.from}-to-${range.to}.csv`, csv(groups, by)), sayTrouble)); };
  const chats = useTool<{ conversations: Array<{ id: string; title: string | null }> }>(engine, 'list-conversations', by === 'conversation' ? { include_archived: true } : null);
  const chatName = (id: string) => { const chat = chats.data?.conversations.find((entry) => entry.id === id); return chat ? <Link className="wa-link" to={href('chat', id)}>{chat.title ?? 'Untitled chat'}</Link> : <span className="wa-dim">{chats.data ? 'A chat that is gone' : 'A chat'}</span>; };
  const name = (group: UsageGroup) => (by === 'conversation' && group.conversation ? chatName(group.conversation) : by === 'day' ? dayText(group.day) : groupName(group, by));
  const totals = read.data?.totals;
  return (
    <div className="wa-page">
      <header className="wa-head"><h1>Usage</h1><span className="wa-dim">What models cost, and what for</span></header>
      <div className="wa-columns">
        <div className="wa-column is-wide"><div className="wa-spend"><SpendCard spec={card} onSpecChange={setCard} /></div></div>
        <div className="wa-column">{session.curator && <Budget />}
          <section className="wa-card"><header className="wa-card-head"><h2>Prices</h2><ButtonLink to={href('settings', 'models')}>Models and prices</ButtonLink></header><Quiet>A cost is what the provider billed where it says so, and is worked out from the model’s price where it doesn’t.</Quiet></section></div>
      </div>
      <div className="wa-bar">
        <Menu label="Which days" button={isRange(last) ? 'Last 30 days' : isRange(month) ? 'This month' : 'Other days'} items={[{ label: 'Last 30 days', checked: isRange(last), run: () => change({ from: undefined, to: undefined }) }, { label: 'This month', checked: isRange(month), run: () => change({ from: month.from, to: month.to }) }]} />
        <label className="wa-inline"><span className="wa-dim">From</span><DayBox value={range.from} max={range.to} onChange={(from) => change({ from, to: range.to })} /></label>
        <label className="wa-inline"><span className="wa-dim">to</span><DayBox value={range.to} min={range.from} onChange={(to) => change({ from: range.from, to })} /></label>
        <span className="wa-spring" /><Tabs label="Split by" value={by} tabs={BY} onChange={(next) => change({ by: next === 'purpose' ? undefined : next })} /><Button icon="download" disabled={saving || read.data?.groups.length === 0} onClick={all}>{saving ? 'Reading…' : 'Download'}</Button></div>
      {totals && <div className="wa-stats"><Stat label="Known cost" value={money(totals.cost_usd)} note={counted(totals.events, 'call')} /><Stat label="Billed by providers" value={money(totals.provider_reported_usd)} /><Stat label="Worked out from prices" value={money(totals.estimated_usd)} />{totals.unpriced_events > 0 && <Stat label="Without a price" value={count(totals.unpriced_events)} note="calls, not in the cost" to={href('settings', 'models')} />}</div>}
      <Shown read={read} empty={(data) => data.groups.length === 0 && 'No model was used on these days.'}>{(data) => (
        <>
          <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>{BY.find((entry) => entry.id === by)!.label}</th><th className="is-num">Calls</th><th className="is-num">Tokens in</th><th className="is-num">Tokens out</th><th className="is-num">Cost</th><th>How it is known</th></tr></thead><tbody>
            {data.groups.map((group, i) => <tr key={i}><td>{name(group)}</td><td className="is-num">{count(group.events)}</td><td className="is-num">{tokens(group.input_tokens)}</td><td className="is-num">{group.audio_seconds > 0 && group.output_tokens === 0 ? `${Math.round(group.audio_seconds / 60)} min heard` : tokens(group.output_tokens)}</td><td className="is-num">{group.events > 0 && group.unpriced_events === group.events ? '—' : money(group.cost_usd)}</td><td className="wa-dim">{certainty(group)}</td></tr>)}
          </tbody></table></div>
          {data.group_count > data.groups.length && (limit < PAGE ? <div className="wa-actions is-start wa-hits-foot"><Button look="outline" onClick={() => setLimit(PAGE)}>Show {data.group_count > PAGE ? `the first ${count(PAGE)}` : 'all'} of {count(data.group_count)}</Button></div>
            : <Quiet>These are the {count(data.groups.length)} that cost most, of {count(data.group_count)}. The download has them all.</Quiet>)}
        </>
      )}</Shown>
      <div className="wa-pad" />
      {read.data && read.data.totals.incomplete_usage_events > 0 && <Row title={`${counted(read.data.totals.incomplete_usage_events, 'call')} answered without saying what ${read.data.totals.incomplete_usage_events === 1 ? 'it' : 'they'} used`} note="Their cost is a lower bound." />}
    </div>
  );
}
