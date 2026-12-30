import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { compareCompleted, compareTasks, groupByType, taskGroup, type SortableTask } from '@vault/client-core/related';
import { isTask, TaskChip, TaskChipProvider, todayKey, typeGlyph, type NoteType } from '@vault/viz-ui';
import { chips } from '../lib/chips.js';
import { Icon } from '../ui/icon.js';
import { Button, Quiet, Section } from '../ui/parts.js';
import type { FullNote, LinkEnd } from './note.js';
import type { OpenRef } from './panels.js';

interface Neighbour {
  id: string | null;
  title: string;
  /** The fields of the other node that link here; empty when only its text does, null when nothing there does. */
  from: string[] | null;
  /** The same of this node's links to it. */
  to: string[] | null;
  /** The other node's text around its link: this one's own is on screen already. */
  context: string;
}
type Linked = Neighbour & { id: string };

/** A node's links gathered by the node at the other end: one linked three ways, or both ways, is one line. */
export function neighbours({ incoming, outgoing }: FullNote['relationships']): Neighbour[] {
  const found = new Map<string, Neighbour>();
  const gather = (groups: Record<string, LinkEnd[]>, way: 'from' | 'to'): void => {
    for (const [relation, links] of Object.entries(groups)) {
      for (const link of links) {
        const id = (way === 'from' ? link.source_id : link.target_id) ?? null;
        const title = (way === 'from' ? link.source_title : link.target_title) ?? 'Untitled';
        const key = id ?? `?${title}`;
        const entry = found.get(key) ?? { id, title, from: null, to: null, context: '' };
        const fields = entry[way] ??= [];
        if (relation !== 'wiki-link' && !fields.includes(relation)) fields.push(relation);
        if (relation === 'wiki-link' && way === 'from' && !entry.context && link.context) entry.context = link.context;
        found.set(key, entry);
      }
    }
  };
  gather(incoming, 'from');
  gather(outgoing, 'to');
  return [...found.values()];
}

/** How many rows a group shows at first: of tasks, and of any other type. A node can have a thousand links to it. */
const TASKS_SHOWN = 10;
const NODES_SHOWN = 6;
const MORE_SHOWN = 50;
/** An embedded file, which no note stands for. */
const FILE = /\.(?!md$)[a-z0-9]{2,5}$/i;

const plain = (text: string): string => text.replace(/\[\[(?:[^\]|]*\|)?([^\]|]*)\]\]/g, '$1');

/** The fields that link two nodes, whichever of the two has them. */
const fieldsOf = ({ from, to }: Neighbour): string => [...new Set([...(from ?? []), ...(to ?? [])])].join(', ');

/** The fields all of a group are linked by, to say once and not on every row; none when they differ. */
const sharedBy = (items: readonly Neighbour[]): string => {
  const [first, ...rest] = items.map(fieldsOf);
  return first !== undefined && rest.every((other) => other === first) ? first : '';
};

/** Which way the link goes, seen from the node on screen: an arrow away from the row's name is a link here. */
function Way({ from, to }: Neighbour) {
  const by = (fields: string[]): string => (fields.length > 0 ? ` (${fields.join(', ')})` : '');
  const words = from === null ? `Linked from here${by(to ?? [])}` : `Links here${by(from)}${to === null ? '' : `, and is linked from here${by(to)}`}`;
  return <span className="wa-linked-way" role="img" aria-label={words} title={words}><Icon name={from === null ? 'arrow-right' : to === null ? 'arrow-left' : 'arrow-both'} size={14} /></span>;
}

function LinkRow({ item, shared, onOpen }: { item: Linked; shared: string; onOpen: OpenRef }) {
  // The node's own title: a link may be written as a path, or name a heading in it.
  const title = chips.node(item.id, true)?.title ?? item.title;
  const source = useMemo(() => chips.of(item.id, title), [item.id, title]);
  const open = (): void => onOpen({ nodeId: item.id });
  const by = fieldsOf(item);
  // What another node says about this one, where only its text links here: a field of this node's own is on screen already.
  const why = item.from?.length === 0 && item.context !== '' ? plain(item.context) : by === shared ? '' : by;
  return (
    <li className="wa-linked">
      <Way {...item} />
      <div>
        <TaskChipProvider source={source}>
          <TaskChip link={title} label={title} onOpen={open} fallback={<button type="button" className="wa-link" onClick={open}>{title}</button>} />
        </TaskChipProvider>
        {why !== '' && <span className="wa-linked-why">{why}</span>}
      </div>
    </li>
  );
}

/** The first `shown` of a list, and a button for more. */
function Rows<T>({ items, shown, children }: { items: readonly T[]; shown: number; children: (item: T) => ReactNode }) {
  const [more, setMore] = useState(0);
  const left = items.length - shown - more;
  return (
    <>
      <ul className="vz-note-list wa-linked-list">{items.slice(0, shown + more).map(children)}</ul>
      {left > 0 && <Button onClick={() => setMore(more + MORE_SHOWN)}>{left > MORE_SHOWN ? `Show ${MORE_SHOWN} more of ${left.toLocaleString('en-US')}` : `Show ${left} more`}</Button>}
    </>
  );
}

function Group({ title, icon, count, by, children }: { title: string; icon?: string; count: number; by?: string; children: ReactNode }) {
  return <div role="group" aria-label={title}><h4 className="wa-linked-head">{icon !== undefined && <span aria-hidden="true">{icon} </span>}{title} <span className="wa-dim">{count.toLocaleString('en-US')}{by ? ` · ${by}` : ''}</span></h4>{children}</div>;
}

/** The nodes linked with one: tasks first, then each type, as in the plugin's panel of related notes. */
function LinkList({ items, onOpen }: { items: Neighbour[]; onOpen: OpenRef }) {
  const version = useSyncExternalStore(chips.subscribe, chips.version);
  const lists = useMemo(() => {
    const linked = items.filter((item): item is Linked => item.id !== null);
    const byId = new Map(linked.map((item) => [item.id, item]));
    const v = chips.vocabulary();
    const zone = chips.timeZone();
    const read = new Map(linked.map((item) => [item.id, chips.node(item.id, false)]));
    const facts = (id: string) => read.get(id)?.facts ?? null;
    const titleOf = (id: string): string => read.get(id)?.title ?? byId.get(id)!.title;
    const of = (ids: readonly string[]): Linked[] => ids.map((id) => byId.get(id)!);
    // Until every type is known they are one plain list, rather than groups that move about.
    if ([...read.values()].includes(undefined)) return { waiting: linked };
    const ids = linked.map((item) => item.id);
    const tasks = ids.flatMap((id) => { const held = facts(id); return held && isTask(held, v) ? [{ id, title: titleOf(id), facts: held }] : []; });
    type Task = SortableTask & { id: string };
    // The tasks filed under this node before those that only mention it.
    const filed = (task: Task): number => Number(v.taskProjectField !== null && byId.get(task.id)!.from?.includes(v.taskProjectField) === true);
    const list = (group: ReturnType<typeof taskGroup>, compare: (a: Task, b: Task) => number): Linked[] =>
      of(tasks.filter((task) => taskGroup(task.facts, v) === group).sort((a, b) => filed(b) - filed(a) || compare(a, b)).map((task) => task.id));
    const today = todayKey(zone);
    const taskIds = new Set(tasks.map((task) => task.id));
    return {
      waiting: null, count: tasks.length, type: v.taskType === null ? undefined : chips.types().get(v.taskType),
      open: list('open', (a, b) => compareTasks(a, b, v, today, zone)), backlog: list('backlog', (a, b) => compareTasks(a, b, v, today, zone)), closed: list('closed', (a, b) => compareCompleted(a, b, v, zone)),
      groups: groupByType(ids.filter((id) => !taskIds.has(id)), facts, titleOf, chips.types(), v, zone).map(({ type, keys }) => ({ type, items: of(keys) })),
    };
  }, [items, version]);
  const row = (shared: string) => (item: Linked) => <LinkRow key={item.id} item={item} shared={shared} onOpen={onOpen} />;
  const tasksBy = lists.waiting === null ? sharedBy([...lists.open, ...lists.backlog, ...lists.closed]) : '';
  const unwritten = items.filter((item) => item.id === null);
  const files = unwritten.filter((item) => FILE.test(item.title));
  const missing = unwritten.filter((item) => !FILE.test(item.title));
  const names = (group: string, of: Neighbour[]) => of.length > 0 && (
    <Group title={group} count={of.length}><Rows items={of} shown={NODES_SHOWN}>{(item) => <li key={item.title} className="wa-linked wa-dim">{item.title}</li>}</Rows></Group>
  );
  const head = (type: NoteType | null) => ({ title: type?.label ?? 'Other', ...(type ? { icon: typeGlyph(type.icon) } : {}) });
  return (
    <Section title={`Linked nodes · ${(items.length - unwritten.length).toLocaleString('en-US')}`}>
      {items.length === 0 && <Quiet>None.</Quiet>}
      <div className="wa-linked-groups">
        {lists.waiting !== null ? <Rows items={lists.waiting} shown={NODES_SHOWN}>{row('')}</Rows> : (
          <>
            {lists.count > 0 && (
              <Group title="Tasks" {...(lists.type ? { icon: typeGlyph(lists.type.icon) } : {})} count={lists.count} by={tasksBy}>
                {lists.open.length > 0 && <Rows items={lists.open} shown={TASKS_SHOWN}>{row(tasksBy)}</Rows>}
                {lists.backlog.length > 0 && <><h5 className="wa-linked-sub">Later</h5><Rows items={lists.backlog} shown={TASKS_SHOWN}>{row(tasksBy)}</Rows></>}
                {lists.closed.length > 0 && <details><summary className="wa-linked-sub">Done and dropped {lists.closed.length.toLocaleString('en-US')}</summary><Rows items={lists.closed} shown={TASKS_SHOWN}>{row(tasksBy)}</Rows></details>}
              </Group>
            )}
            {lists.groups.map(({ type, items: of }) => <Group key={type?.name ?? ''} {...head(type)} count={of.length} by={sharedBy(of)}><Rows items={of} shown={NODES_SHOWN}>{row(sharedBy(of))}</Rows></Group>)}
          </>
        )}
        {names('No node yet', missing)}
        {names('Files', files)}
      </div>
    </Section>
  );
}

export function Links({ note, onOpen }: { note: FullNote; onOpen: OpenRef }) {
  const items = useMemo(() => neighbours(note.relationships), [note.relationships]);
  // Another node starts with its list as short as it comes.
  return <LinkList key={note.id} items={items} onOpen={onOpen} />;
}
