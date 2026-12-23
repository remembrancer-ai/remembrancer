import { useEffect, useState } from 'react';
import { useTool } from '../lib/data.js';
import { count, factDay } from '../lib/format.js';
import { go, href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import type { NodeRow } from '../lib/types.js';
import { MemoryDetails } from '../memory/details.js';
import { NewMemory } from '../memory/dialogs.js';
import { CATEGORIES, sourceText, standing, useSubjectKinds, type Memory } from '../memory/memory.js';
import { Upkeep } from '../memory/upkeep.js';
import { Icon } from '../ui/icon.js';
import { NotePicker } from '../ui/note-picker.js';
import { Button, ButtonLink, Menu, Pill, Shown, Tabs } from '../ui/parts.js';

type Tab = 'all' | 'upkeep';
const TABS = [{ id: 'all', label: 'Memories', icon: 'layers' }, { id: 'upkeep', label: 'Upkeep', icon: 'rotate' }] as const;
const PAGE = 50;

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
    ...(query.get('ask') && !day ? { owner_word: 'open' } : {}),
    ...(query.get('always') && !day ? { always_show: true } : {}),
    // Up to the end of that day where the reader is: what was noted that evening was known then.
    ...(day ? { as_of: new Date(`${day}T23:59:59.999`).toISOString() } : query.get('all') ? { include_superseded: true } : {}),
  };
}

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
  const read = useTool<{ memories: Memory[]; total: number }>(engine, 'list-memories', { ...listArgs(query), limit });
  const id = Number(query.get('id')) || null;
  const show = (memory: number | null): void => go(href('memory', { ...Object.fromEntries(query), id: memory === null ? undefined : String(memory) }), { replace: id !== null });
  const from = query.get('from');
  const kind = query.get('kind');
  const day = query.get('on') ?? '';
  return (
    <div className="wa-split">
      <div className="is-body">
        <div className="wa-bar">
          <input className="wa-input wa-spring" type="search" aria-label="Search memories" placeholder="Search what is remembered" value={typed} onChange={(event) => setTyped(event.target.value)} />
          {typed && <Tabs label="Search by" value={query.get('by') === 'text' ? 'text' : 'meaning'} onChange={(by) => change({ by })} tabs={[{ id: 'meaning', label: 'By meaning' }, { id: 'text', label: 'By text' }]} />}
          <Button icon="user" look={about ? 'outline' : 'ghost'} onClick={() => (about ? change({ about: undefined }) : setPicking(true))}>{about ? <>About {subject.data?.nodes[0]?.title ?? 'a note'}<Icon name="close" size={13} /></> : 'About…'}</Button>
          <Menu label="Kind" button={kind ?? 'Any kind'} items={[{ label: 'Any kind', checked: !kind, run: () => change({ kind: undefined }) }, ...CATEGORIES.map((name) => ({ label: name, checked: kind === name, run: () => change({ kind: name }) }))]} />
          <Menu label="Source" button={from ? sourceText(from) : 'Any source'} items={[{ label: 'Any source', checked: !from, run: () => change({ from: undefined }) }, ...['owner', 'chat', 'curator', 'claude'].map((name) => ({ label: sourceText(name), checked: from === name, run: () => change({ from: name }) }))]} />
          <label className="wa-inline" title="What was known, and held true, on a day"><span className="wa-dim">As of</span><input className="wa-input" type="date" aria-label="What held on this day" value={day} onChange={(event) => change({ on: event.target.value || undefined })} /></label>
          {!day && <Button pressed={query.get('ask') === '1'} title="What only you can settle" onClick={() => change({ ask: query.get('ask') ? undefined : '1' })}>To settle</Button>}
          {!day && <Button pressed={query.get('always') === '1'} title="What every chat sees, whatever is asked" onClick={() => change({ always: query.get('always') ? undefined : '1' })}>Always shown</Button>}
          {!day && <Button pressed={query.get('all') === '1'} onClick={() => change({ all: query.get('all') ? undefined : '1' })}>Replaced ones too</Button>}
        </div>
        <Shown read={read} empty={(data) => data.memories.length === 0 && (asked || about || kind || from || day || query.get('ask') || query.get('always') ? 'No memory fits that.' : 'Nothing is remembered yet. Chat keeps what you ask it to, and the Curator collects facts from your notes at night.')}>{(data) => (
          <>
            <div className="wa-scroll-x"><table className="wa-table is-rows"><thead><tr><th>Memory</th><th>About</th><th>True from</th><th>Source</th><th>State</th></tr></thead><tbody>
              {data.memories.map((memory) => {
                const state = standing(memory);
                return (
                  <tr key={memory.id} className={memory.id === id ? 'is-on' : ''} onClick={() => show(memory.id)}>
                    <td><button type="button" className="wa-plain" onClick={(event) => { event.stopPropagation(); show(memory.id); }}>{memory.content}</button></td>
                    <td className="wa-dim">{(memory.subjects ?? []).map((entry) => entry.title ?? entry.name).join(', ') || '—'}</td>
                    <td className="wa-dim is-short">{factDay(memory.valid_at ?? memory.created_at)}</td><td className="wa-dim is-short">{sourceText(memory.source)}</td><td><Pill tone={state.tone}>{state.text}</Pill></td>
                  </tr>
                );
              })}
            </tbody></table></div>
            <div className="wa-actions is-start wa-hits-foot"><span className="wa-dim">{count(data.memories.length)} of {count(data.total)}</span>{data.memories.length < data.total && limit < 200 && <Button look="outline" disabled={read.busy} onClick={() => setLimit(Math.min(200, limit * 2))}>{read.busy ? 'Reading…' : 'Show more'}</Button>}
              {data.total > 200 && limit >= 200 && <span className="wa-dim">Search or narrow it down to see the rest.</span>}</div>
          </>
        )}</Shown>
      </div>
      {id !== null && <aside className="is-side" aria-label="Memory"><MemoryDetails key={id} id={id} onShow={show} onClose={() => show(null)} /></aside>}
      {picking && <NotePicker title="Whose memories?" placeholder="A person, company or project" kinds={kinds} onPick={(note) => { setPicking(false); change({ about: note.id }); }} onClose={() => setPicking(false)} />}
    </div>
  );
}

export default function MemoryPage() {
  const { parts } = usePlace();
  const tab: Tab = parts[1] === 'upkeep' ? parts[1] : 'all';
  const [adding, setAdding] = useState(false);
  return (
    <div className="wa-page is-full">
      <header className="wa-head"><h1>Memory</h1><span className="wa-dim">Facts with dates. An old one is replaced, not erased</span><span className="wa-spring" />
        <Tabs label="Memory" value={tab} tabs={TABS} onChange={(next) => go(next === 'all' ? href('memory') : href('memory', next))} />
        <ButtonLink icon="sliders" label="Memory settings" to={href('settings', 'memory')} /><Button icon="plus" look="primary" onClick={() => setAdding(true)}>New</Button></header>
      {tab === 'all' ? <List /> : <div className="wa-scroll-y"><Upkeep /></div>}
      {adding && <NewMemory onClose={() => setAdding(false)} onMade={(id) => go(href('memory', { id: String(id) }))} />}
    </div>
  );
}
