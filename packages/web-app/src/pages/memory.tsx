import { Fragment, useEffect, useState } from 'react';
import { useTool } from '../lib/data.js';
import { count, counted, dayText, factDay } from '../lib/format.js';
import { usePhone } from '../lib/phone.js';
import { go, href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { say, sayTrouble } from '../lib/toasts.js';
import type { NodeRow } from '../lib/types.js';
import { noteHref, openNote } from '../lib/vault.js';
import { MemoryDetails } from '../memory/details.js';
import { NewMemory } from '../memory/dialogs.js';
import { CATEGORIES, marks, sourceText, useSubjectKinds, type Memory } from '../memory/memory.js';
import { TidyUp } from '../memory/tidy-up.js';
import { Icon } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { DayBox } from '../ui/day-box.js';
import { NotePicker } from '../ui/note-picker.js';
import { Head } from '../ui/head.js';
import { Button, FilterChip, Item, Pill, Popover, Shown, Tabs } from '../ui/parts.js';
import { none, Pick } from '../ui/pick.js';

type Tab = 'all' | 'tidy-up';
const TABS = [{ id: 'all', label: 'Memories', icon: 'layers' }, { id: 'tidy-up', label: 'Tidy up', icon: 'sparkles' }] as const;
const PAGE = 50;
const FROM = ['owner', 'chat', 'curator', 'claude'];

/** The dates a list can be held to, each kept in the address as `from..to`, with either side left empty. */
const RANGES = [
  { key: 'became', name: 'Became true', from: 'became_true_from', to: 'became_true_to' },
  { key: 'recorded', name: 'Recorded', from: 'recorded_from', to: 'recorded_to' },
  { key: 'ended', name: 'Ended', from: 'ended_from', to: 'ended_to' },
] as const;

function daysOf(value: string | null): { from: string; to: string } {
  const [from = '', to = ''] = (value ?? '').split('..');
  return { from, to };
}

/** The address keeps what is shown, so a list can be linked to and comes back as it was left. */
export function listArgs(query: URLSearchParams): Record<string, unknown> {
  const text = query.get('q')?.trim();
  const day = query.get('on');
  return {
    ...(text ? { query: text, search_mode: query.get('by') === 'text' ? 'fts' : 'semantic' } : {}),
    ...(query.get('about') ? { subject_of: query.get('about') } : {}),
    ...(query.get('kind') ? { category: query.get('kind') } : {}),
    ...(query.get('from') ? { source: query.get('from') } : {}),
    // What the owner said, where a newer source disagrees and they have not said which holds.
    ...(query.get('ask') ? { owner_word: 'open' } : {}),
    ...(query.get('always') ? { always_show: true } : {}),
    ...(day ? { true_on: day } : {}),
    ...Object.fromEntries(RANGES.flatMap(({ key, from, to }) => { const days = daysOf(query.get(key)); return [[from, days.from], [to, days.to]].filter(([, one]) => one); })),
    ...(query.get('over') ? { ended: true } : {}),
    ...(query.get('all') ? { include_superseded: true } : {}),
  };
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function rangeText(name: string, { from, to }: { from: string; to: string }): string {
  if (!to) return `${name} ${dayText(from)} or later`;
  if (!from) return `${name} ${dayText(to)} or earlier`;
  return from === to ? `${name} on ${dayText(from)}` : `${name} ${dayText(from)} to ${dayText(to)}`;
}

/** The filters that are on, as the address has them and `listArgs` reads them. */
export function filtersOn(query: URLSearchParams, about?: string): Array<{ key: string; text: string }> {
  const on = (key: string): string | null => query.get(key);
  const day = on('on');
  return [
    ...(on('about') ? [{ key: 'about', text: `About ${about ?? 'a node'}` }] : []),
    ...(on('kind') ? [{ key: 'kind', text: capital(on('kind')!) }] : []),
    ...(on('from') ? [{ key: 'from', text: `From ${on('from') === 'owner' ? 'you' : on('from') === 'chat' ? 'chats' : sourceText(on('from')!)}` }] : []),
    ...(day ? [{ key: 'on', text: `True on ${dayText(day)}` }] : []),
    ...RANGES.flatMap(({ key, name }) => { const days = daysOf(on(key)); return days.from || days.to ? [{ key, text: rangeText(name, days) }] : []; }),
    ...(on('q')?.trim() && on('by') === 'text' ? [{ key: 'by', text: 'Exact words' }] : []),
    ...(on('ask') ? [{ key: 'ask', text: 'Needs your answer' }] : []),
    ...(on('always') ? [{ key: 'always', text: 'Always shown' }] : []),
    ...(on('over') ? [{ key: 'over', text: 'Only ended facts' }] : []),
    ...(on('all') ? [{ key: 'all', text: 'With replaced and retired' }] : []),
  ];
}

const TICKS = [
  { key: 'ask', name: 'Needs your answer', note: 'Memories with a question for you' },
  { key: 'always', name: 'Always shown', note: 'Memories every chat sees' },
  { key: 'over', name: 'Only ended facts', note: 'Facts that used to be true' },
  { key: 'all', name: 'Include replaced and retired', note: '' },
];

function List() {
  const { query } = usePlace();
  const [typed, setTyped] = useState(query.get('q') ?? '');
  const [limit, setLimit] = useState(PAGE);
  const [picking, setPicking] = useState(false);
  const kinds = useSubjectKinds();
  const change = (next: Record<string, string | undefined>, options?: { replace?: boolean }): void => { setLimit(PAGE); go(href('memory', { ...Object.fromEntries(query), ...next }), options); };
  const asked = query.get('q') ?? '';
  useEffect(() => setTyped(asked), [asked]);
  useEffect(() => {
    if (typed === asked) return undefined;
    const timer = setTimeout(() => change({ q: typed }, { replace: true }), 250);
    return () => clearTimeout(timer);
  });
  const about = query.get('about');
  const subject = useTool<{ nodes: NodeRow[] }>(engine, 'query-nodes', about ? { node_ids: [about], limit: 1 } : null);
  const aboutTitle = subject.data?.nodes[0]?.title ?? undefined;
  const read = useTool<{ memories: Memory[]; total: number }>(engine, 'list-memories', { ...listArgs(query), limit });
  const id = Number(query.get('id')) || null;
  const show = (memory: number | null): void => go(href('memory', { ...Object.fromEntries(query), id: memory === null ? undefined : String(memory) }), { replace: id !== null });
  const on = filtersOn(query, aboutTitle);
  const phone = usePhone();
  return (
    <div className="wa-split">
      <div className="is-body" data-list>
        <div className="wa-bar">
          <label className="wa-bar-search"><Icon name="search" /><input className="wa-input" type="search" aria-label="Search memories" placeholder="Search memories" value={typed} onChange={(event) => setTyped(event.target.value)} /></label>
          <Popover button="Filter" label="Filter memories" icon="filter" badge={on.length}>{(close) => (
            <>
              <div className="wa-filters">
                <span>About</span><Button look="outline" caret onClick={() => { close(); setPicking(true); }}>{about ? aboutTitle ?? 'A node' : 'Any person or project'}</Button>
                <label htmlFor="memory-kind">Category</label><Pick id="memory-kind" label="Category" value={query.get('kind') ?? ''} onChange={(kind) => change({ kind: kind || undefined })} options={[none('Any category'), ...CATEGORIES.map((name) => ({ value: name, label: capital(name) }))]} />
                <label htmlFor="memory-from">Source</label><Pick id="memory-from" label="Source" value={query.get('from') ?? ''} onChange={(from) => change({ from: from || undefined })} options={[none('Any source'), ...FROM.map((name) => ({ value: name, label: sourceText(name) }))]} />
                <label htmlFor="memory-on">True on</label><DayBox id="memory-on" clears value={query.get('on') ?? ''} onChange={(day) => change({ on: day || undefined })} />
                {RANGES.map(({ key, name }) => {
                  const { from, to } = daysOf(query.get(key));
                  const set = (days: { from: string; to: string }): void => change({ [key]: days.from || days.to ? `${days.from}..${days.to}` : undefined });
                  return <Fragment key={key}><span>{name}</span><div className="wa-days"><DayBox aria-label={`${name} from`} clears value={from} max={to || undefined} onChange={(day) => set({ from: day, to })} /><span>to</span><DayBox aria-label={`${name} to`} clears value={to} min={from || undefined} onChange={(day) => set({ from, to: day })} /></div></Fragment>;
                })}
                <span>Search by</span><Tabs label="Search by" value={query.get('by') === 'text' ? 'text' : 'meaning'} onChange={(by) => change({ by: by === 'text' ? by : undefined })} tabs={[{ id: 'meaning', label: 'Meaning' }, { id: 'text', label: 'Exact words' }]} />
              </div>
              <div className="wa-filter-ticks">{TICKS.map(({ key, name, note }) => (
                <label key={key} className="wa-check"><input type="checkbox" checked={query.get(key) === '1'} onChange={(event) => change({ [key]: event.target.checked ? '1' : undefined })} /><span>{name}{note && <span className="wa-note">{note}</span>}</span></label>
              ))}</div>
              <div className="wa-filter-foot"><Button disabled={on.length === 0} onClick={() => change({ about: undefined, kind: undefined, from: undefined, on: undefined, became: undefined, recorded: undefined, ended: undefined, by: undefined, ask: undefined, always: undefined, over: undefined, all: undefined })}>Clear all</Button><Button look={phone ? 'primary' : 'outline'} onClick={close}>{phone && read.data ? `Show ${counted(read.data.total, 'memory', 'memories')}` : 'Done'}</Button></div>
            </>
          )}</Popover>
          {!phone && on.map(({ key, text }) => <FilterChip key={key} onRemove={() => change({ [key]: undefined })}>{text}</FilterChip>)}
          {!phone && <span className="wa-spring" />}{!phone && read.data && <span className="wa-dim">{counted(read.data.total, 'memory', 'memories')}</span>}
        </div>
        <Shown read={read} empty={(data) => data.memories.length === 0 && (asked || on.length > 0 ? 'No memories match.' : 'No memories yet. Chats save what you ask them to, and the Curator collects facts from your notes at night.')}>{(data) => (
          <>
            {phone ? data.memories.map((memory) => {
              const said = marks(memory);
              return <Item key={memory.id} title={memory.content} onClick={() => show(memory.id)}>{said.filter((mark) => mark.tone).map((mark) => <Pill key={mark.text} tone={mark.tone}>{mark.text}</Pill>)}
                <span>{[(memory.subjects ?? []).map((entry) => entry.title ?? entry.name).join(', '), factDay(memory.valid_at ?? memory.created_at), ...said.filter((mark) => !mark.tone).map((mark) => mark.text.toLowerCase())].filter(Boolean).join(' · ')}</span></Item>;
            }) : <div className="wa-scroll-x"><table className="wa-table is-rows"><thead><tr><th>Memory</th><th>About</th><th>True from</th><th>Source</th></tr></thead><tbody>
              {data.memories.map((memory) => (
                <tr key={memory.id} data-row-id={memory.id} className={memory.id === id ? 'is-on' : ''} onClick={() => show(memory.id)}>
                  <td><div className="wa-memory"><button type="button" className="wa-plain" onClick={(event) => { event.stopPropagation(); show(memory.id); }}>{memory.content}</button>{marks(memory).map((mark) => <Pill key={mark.text} tone={mark.tone}>{mark.text}</Pill>)}</div></td>
                  <td className="wa-dim">{(memory.subjects ?? []).length === 0 ? '—' : (memory.subjects ?? []).map((entry, i) => <span key={`${entry.node_id}:${entry.name}`}>{i > 0 && ', '}{entry.node_id ? <Link className="wa-link" to={noteHref({ nodeId: entry.node_id })} onClick={(event) => event.stopPropagation()}>{entry.title ?? entry.name}</Link> : entry.name}</span>)}</td>
                  <td className="wa-dim is-short">{factDay(memory.valid_at ?? memory.created_at)}</td><td className="wa-dim is-short">{sourceText(memory.source)}</td>
                </tr>
              ))}
            </tbody></table></div>}
            {data.memories.length < data.total && <div className="wa-actions is-start wa-hits-foot">{limit < 200 ? <><Button look="outline" disabled={read.busy} onClick={() => setLimit(Math.min(200, limit * 2))}>{read.busy ? 'Reading…' : 'Show more'}</Button><span className="wa-dim">{count(data.memories.length)} of {count(data.total)}</span></> : <span className="wa-dim">The first {count(data.memories.length)} are shown. Search or filter to see others.</span>}</div>}
          </>
        )}</Shown>
      </div>
      {id !== null && <aside className="is-side is-over" aria-label="Memory"><MemoryDetails key={id} id={id} onShow={show} onClose={() => show(null)} /></aside>}
      {picking && <NotePicker title="Memories about…" placeholder="A person, company or project" kinds={kinds} onPick={(note) => { setPicking(false); change({ about: note.id }); }} onClose={() => setPicking(false)} />}
    </div>
  );
}

/** Settings/Memories.md: every memory in one node, brought up to date and opened. */
async function openAllInOne(): Promise<void> {
  const { data } = await engine.run<{ file_path: string; node_id: string | null }>('refresh-memory-note', {});
  say(`${data.file_path} is up to date. Edits you make there change the memories.`);
  openNote(data.node_id ? { nodeId: data.node_id } : { title: 'Memories' });
}

export default function MemoryPage() {
  const { parts } = usePlace();
  // Its address before the page had this name.
  const tab: Tab = parts[1] === 'tidy-up' || parts[1] === 'upkeep' ? 'tidy-up' : 'all';
  const [adding, setAdding] = useState(false);
  const phone = usePhone();
  return (
    <div className="wa-page is-full">
      {phone && tab === 'tidy-up' ? <Head title="Tidy up" back={{ to: href('memory'), label: 'Memory' }} /> : (
        <Head title="Memory" note="Facts remembered from your notes and chats" row={phone ? undefined : <Tabs label="Memory" value={tab} tabs={TABS} onChange={(next) => go(next === 'all' ? href('memory') : href('memory', next))} />}
          more={[
            ...(phone ? [{ label: 'Tidy up', icon: 'sparkles' as const, run: () => go(href('memory', 'tidy-up')) }] : []),
            { label: 'Memory settings', icon: 'sliders', run: () => go(href('settings', 'memory')) },
            { label: 'All memories in one node', icon: 'file', run: () => { openAllInOne().catch(sayTrouble); } },
          ]} actions={[{ label: phone ? 'New memory' : 'New', icon: 'plus', look: 'primary', run: () => setAdding(true), keep: true }]} />
      )}
      {tab === 'all' ? <List /> : <div className="wa-scroll-y"><TidyUp /></div>}
      {adding && <NewMemory onClose={() => setAdding(false)} onMade={(id) => go(href('memory', { id: String(id) }))} />}
    </div>
  );
}
