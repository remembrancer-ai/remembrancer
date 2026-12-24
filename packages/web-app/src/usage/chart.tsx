import { useState } from 'react';
import { counted, dayText, money } from '../lib/format.js';
import { barsOf, topOf, type Bar, type Range, type UsageGroup } from './report.js';

const daysOf = (bar: Bar): string => (bar.from === bar.to ? dayText(bar.from) : `${dayText(bar.from)} to ${dayText(bar.to)}`);

/** Spend over a range, a bar for each day, or each week, month or year of a long one. The Day split below has the same numbers as a table. */
export function SpendChart({ range, days }: { range: Range; days: readonly UsageGroup[] }) {
  const [over, setOver] = useState<number | null>(null);
  const { every, bars } = barsOf(range, days);
  const peak = bars.reduce((most, bar, i) => (bar.cost > bars[most]!.cost ? i : most), 0);
  const top = topOf(bars[peak]!.cost);
  const at = over !== null && over < bars.length ? over : null;
  const middle = Math.floor((bars.length - 1) / 2);
  const place = (i: number): number => ((i + 0.5) / bars.length) * 100;
  return (
    <figure className="wa-chart">
      <div className="wa-chart-main">
        <div className="wa-chart-scale" aria-hidden="true"><span>{money(top)}</span><span>{money(top / 2)}</span><span>$0</span></div>
        <div className="wa-chart-plot" role="img" aria-label={`Spend per ${every}. The highest is ${money(bars[peak]!.cost)}, ${daysOf(bars[peak]!)}.`} onPointerLeave={() => setOver(null)}>
          {bars.map((bar, i) => (
            <div key={bar.from} className="wa-chart-slot" onPointerEnter={() => setOver(i)} onPointerDown={() => setOver(i)}>
              {i === peak && at === null && <span className="wa-chart-peak" style={{ bottom: `${(bar.cost / top) * 100}%` }}>{money(bar.cost)}</span>}
              <div className="wa-chart-bar" style={{ height: `${(bar.cost / top) * 100}%`, ...(bar.cost > 0 ? { minHeight: 2 } : {}) }} />
            </div>
          ))}
          {at !== null && <div className="wa-chart-tip" style={place(at) > 60 ? { right: `${100 - place(at)}%` } : { left: `${place(at)}%` }}><strong>{money(bars[at]!.cost)}</strong><span>{daysOf(bars[at]!)}</span><span>{counted(bars[at]!.calls, 'call')}</span></div>}
        </div>
      </div>
      <div className="wa-chart-days" aria-hidden="true">{[...new Set([0, middle, bars.length - 1])].map((i) => <span key={i}>{dayText(bars[i]!.from)}</span>)}</div>
    </figure>
  );
}
