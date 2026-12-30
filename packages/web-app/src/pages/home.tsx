import { useContext, useState } from 'react';
import { namedFields, todayKey } from '@vault/viz-ui';
import { allNodes, useRead, useTool } from '../lib/data.js';
import { byAndWhen, ChangeLine, isJournal } from '../lib/changes.js';
import { count, counted, dayText, money, timeText } from '../lib/format.js';
import { usePhone } from '../lib/phone.js';
import { href } from '../lib/router.js';
import { curator, engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import type { CleanupReport, CuratorStatus, Fallback, NodeRow, UndoOperation, VaultStats } from '../lib/types.js';
import { undoPast } from '../lib/undo.js';
import { noteHref, useVault } from '../lib/vault.js';
import type { Memory } from '../memory/memory.js';
import { Link } from '../ui/link.js';
import { homesThatAre } from '../wiki/runs.js';
import { Frame, Head } from '../ui/head.js';
import { Button, ButtonLink, Card, Item, Loading, Pill, Quiet, Row, Shown, Trouble, type Tone } from '../ui/parts.js';

const plainField = (value: unknown): string =>
  (Array.isArray(value) ? value.map(String) : value === null || value === undefined ? [] : [String(value)])
    .map((text) => text.replace(/^\[\[|\]\]$/g, '').split('|')[0]!).join(', ');

/** "Fri, Dec 18" for a due day; a time after the day is left out. */
const dueText = (day: string): string => { const at = new Date(`${day.slice(0, 10)}T12:00:00`); return Number.isNaN(at.getTime()) ? day : `${at.toLocaleDateString('en-US', { weekday: 'short' })}, ${dayText(day.slice(0, 10))}`; };
const dayAfter = (key: string): string => { const at = new Date(`${key}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + 1); return at.toISOString().slice(0, 10); };

/** How many tasks each group lists: a long tail of old overdue tasks must not push today's off the card. */
const DUE_LISTED = 8, DUE_LISTED_ON_A_PHONE = 3;

function Due() {
  const { map: { vault, timeZone } } = useVault();
  const phone = usePhone();
  const [whole, setWhole] = useState<readonly string[]>([]);
  const most = phone ? DUE_LISTED_ON_A_PHONE : DUE_LISTED;
  const { taskType, dueField, priorityField, taskStatusField, taskBlockedStatuses, taskActiveStatuses } = vault;
  const projectField = vault.taskProjectField ?? 'project';
  const today = todayKey(timeZone);
  const tomorrow = dayAfter(today);
  const open = [...taskActiveStatuses, ...taskBlockedStatuses];
  const query = taskType !== null && dueField !== null ? {
    types: [taskType], fields: { [dueField]: { lte: '$today+7d' }, ...(taskStatusField ? { [taskStatusField]: { one_of: open } } : {}) },
    include_fields: [dueField, projectField, ...(taskStatusField ? [taskStatusField] : [])],
  } : null;
  // The very query of this card, so that Explore finds as many as it lists.
  const table = query && { kind: 'table', title: '', query: { types: query.types, fields: query.fields, sort_by: dueField, sort_order: 'asc', limit: 50 },
    column_sort: { field: dueField, order: 'asc' }, display_fields: namedFields(taskStatusField, priorityField, dueField, projectField) };
  const due = useRead(query && `due:${JSON.stringify(query)}`, () => allNodes(query!));
  const tone = (status: string): Tone => (taskBlockedStatuses.includes(status) ? 'blocked' : status !== taskActiveStatuses[0] && taskActiveStatuses.includes(status) ? 'progress' : 'todo');
  const groupOf = (day: string): string => (day < today ? 'Overdue' : day === today ? 'Today' : day === tomorrow ? 'Tomorrow' : 'Next 7 days');
  return (
    <Card title="Due" icon="calendar" className="is-due" actions={table && !phone ? <ButtonLink to={href('explore', { view: JSON.stringify(table) })}>Open in Explore</ButtonLink> : undefined}>
      {taskType === null || dueField === null ? <Quiet>The vault map names no task type or due field, so there is nothing to list. Set them in Settings/Vault.md.</Quiet> : (
        <Shown read={due} empty={(data) => data.nodes.length === 0 && 'Nothing is due in the next seven days.'}>{(data) => {
          const tasks = data.nodes.map((task) => ({ ...task, day: plainField(task.fields?.[dueField]) })).sort((a, b) => a.day.localeCompare(b.day));
          return <>{['Overdue', 'Today', 'Tomorrow', 'Next 7 days'].map((group) => {
            const inGroup = tasks.filter((task) => groupOf(task.day.slice(0, 10)) === group);
            // One left over is shown, not counted.
            const listed = whole.includes(group) || inGroup.length === most + 1 ? inGroup : inGroup.slice(0, most);
            return inGroup.length > 0 && <section key={group} className={`wa-due${group === 'Overdue' ? ' is-late' : ''}`}><h3>{group}</h3>
              {listed.map((task) => {
                const status = taskStatusField ? plainField(task.fields?.[taskStatusField]) : '';
                const project = plainField(task.fields?.[projectField]);
                if (phone) return <Item key={task.id} title={task.title} to={noteHref({ nodeId: task.id })}>{status && <Pill tone={tone(status)}>{status}</Pill>}<span className="wa-due-day">{dueText(task.day)}</span></Item>;
                return <div key={task.id} className="wa-due-row"><div><Link className="wa-link" to={noteHref({ nodeId: task.id })}>{task.title}</Link>{project && <div className="wa-note">{project}</div>}</div>
                  <span className="wa-due-day">{dueText(task.day)}</span><span className="wa-due-state">{status && <Pill tone={tone(status)}>{status}</Pill>}</span></div>;
              })}
              {inGroup.length > listed.length && <Button onClick={() => setWhole([...whole, group])}>{count(inGroup.length - listed.length)} more</Button>}</section>;
          })}</>;
        }}</Shown>
      )}
    </Card>
  );
}

/** What waits on the owner, from every service, most pressing first. */
function NeedsYou({ status, statusError, fallbacks }: { status: CuratorStatus | undefined; statusError: string | null; fallbacks: readonly Fallback[] }) {
  const report = useTool<CleanupReport>(engine, 'cleanup-report');
  const wikis = useTool<{ nodes: NodeRow[]; total: number }>(engine, 'query-nodes', { fields: { wiki_status: { one_of: ['behind', 'failed'] } }, include_fields: ['wiki_status', 'wiki_for'], limit: 100 });
  const questions = useTool<{ memories: Memory[]; total: number }>(engine, 'list-memories', { owner_word: 'open', limit: 1 });
  const asking = questions.data?.memories[0];
  const troubled = fallbacks.filter((group) => group.attention);
  // A failed wiki isn't "out of date": it needs another try, not a wait for the night (#951).
  const wikiRow = (state: 'failed' | 'behind', title: (count: number) => string) => {
    const nodes = homesThatAre(state, wikis.data?.nodes ?? [], status);
    return nodes.length === 0 ? [] : [<Row key={`wikis-${state}`} icon="book" title={title(nodes.length)} note={nodes.slice(0, 3).map((node) => node.title).join(', ')} to={href('wikis')} action="Review" />];
  };
  if (report.loading) return <Card title="Needs you" icon="alert"><Loading /></Card>;
  const rows = [
    ...(statusError ? [<Row key="curator" icon="alert" title="The Curator isn't answering" note={statusError} />] : []),
    ...(troubled.length ? [<Row key="fallbacks" icon="alert" title={`${counted(troubled.length, 'fallback needs', 'fallbacks need')} your attention`} note={troubled.map((group) => group.line ?? group.message).filter(Boolean).slice(0, 2).join(' ')} to={href('activity', 'health')} action="Review" />] : []),
    ...(asking ? [<Row key="memories" icon="layers" title={`${counted(questions.data!.total, 'memory has', 'memories have')} a question for you`} note={`${asking.open_question?.ask ?? asking.content}${questions.data!.total > 1 ? ` and ${count(questions.data!.total - 1)} more` : ''}`}
      to={href('memory', { ask: '1', ...(questions.data!.total === 1 ? { id: String(asking.id) } : {}) })} action="Answer" />] : []),
    ...wikiRow('failed', (n) => `The last build of ${n === 1 ? 'a wiki' : `${n} wikis`} failed`),
    ...wikiRow('behind', (n) => `${counted(n, 'wiki')} ${n === 1 ? 'is' : 'are'} out of date`),
    ...(report.data?.rows ?? []).slice(0, 4).map((row) => (
      <Row key={row.id} icon="sparkles" title={row.title} note={`${counted(row.notes, 'node')}${row.examples?.length ? ` · ${row.examples.slice(0, 3).map((example) => example.value ?? example.title).join(', ')}` : ''}`} to={href('organize', { row: row.id })} action="Organize" />
    )),
  ];
  return (
    <Card title="Needs you" icon="alert" actions={<span className="wa-dim">{rows.length === 0 ? '' : counted(rows.length, 'item')}</span>}>
      {report.error && <Trouble retry={report.reload}>{report.error}</Trouble>}
      {questions.error && <Trouble retry={questions.reload}>{questions.error}</Trouble>}
      {rows.length === 0 ? <Quiet>Nothing needs you right now.</Quiet> : rows}
    </Card>
  );
}

/** How many changes Home reads to find its few: a night's work can put many journal lines on top. */
const READ = 100, LISTED = 5;

function Changes() {
  const history = useTool<{ operations: UndoOperation[] }>(engine, 'list-undo-history', { limit: READ });
  return (
    <Card title="Recent changes" icon="clock" actions={<ButtonLink to={href('activity')}>All activity</ButtonLink>}>
      <Shown read={history} empty={(data) => data.operations.every(isJournal) && 'No recent changes.'}>{(data) => (
        <>{data.operations.filter((operation) => !isJournal(operation)).slice(0, LISTED).map((operation) => (
          <Row key={operation.operation_id} title={<ChangeLine operation={operation} />} note={<span title={timeText(operation.timestamp)}>{byAndWhen(operation)}</span>}>
            {operation.status === 'active' ? <Button icon="undo" onClick={() => { undoPast([operation]).catch(sayTrouble); }}>Undo</Button> : <span className="wa-dim">{operation.status === 'undone' ? 'Undone' : 'Expired'}</span>}</Row>
        ))}</>
      )}</Shown>
    </Card>
  );
}

export default function Home() {
  const { session, map: { vault } } = useVault();
  const phone = usePhone();
  const { find } = useContext(Frame);
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const stats = useTool<VaultStats>(engine, 'vault-stats');
  const status = useTool<CuratorStatus>(curator, 'curator-status', session.curator ? {} : null);
  const memories = useTool<{ total: number }>(engine, 'list-memories', { limit: 1 });
  const month = useTool<{ totals: { cost_usd: number } }>(engine, 'usage-report', { since: new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString() });
  // With no Curator to ask, the Engine's own of the last week, as the Curator counts them: the month above may have begun yesterday.
  const [weekAgo] = useState(() => new Date(Date.now() - 7 * 86_400_000).toISOString());
  const week = useTool<{ fallbacks?: Fallback[] }>(engine, 'usage-report', session.curator ? null : { since: weekAgo, limit: 1 });
  // Every home page, so a dossier counts too, as it does on the Wikis page.
  const wikis = useTool<{ total: number }>(engine, 'query-nodes', session.curator && vault.wikiType ? { types: [vault.wikiType], fields: { wiki_for: { exists: true }, wiki_parent: { exists: false } }, limit: 1 } : null);
  return (
    <div className="wa-page wa-home" data-list>
      <Head title="Home" note={today}>{phone ? <Button icon="search" label="Find a node" onClick={find} /> : (
        <nav className="wa-facts" aria-label="Totals">
          {stats.data && <Link to={href('note')}><strong>{count(stats.data.node_count)}</strong> {stats.data.node_count === 1 ? 'node' : 'nodes'}</Link>}
          {memories.data && <Link to={href('memory')}><strong>{count(memories.data.total)}</strong> {memories.data.total === 1 ? 'memory' : 'memories'}</Link>}
          {session.curator && wikis.data && <Link to={href('wikis')}><strong>{count(wikis.data.total)}</strong> {wikis.data.total === 1 ? 'wiki' : 'wikis'}</Link>}
          {month.data && <Link to={href('usage')}><strong>{money(month.data.totals.cost_usd)}</strong> spent this month</Link>}
        </nav>
      )}</Head>
      {phone && <p className="wa-note">{today}</p>}
      {stats.error && <Trouble retry={stats.reload}>{stats.error}</Trouble>}
      <div className="wa-columns">
        <div className="wa-column is-wide"><Due /></div>
        <div className="wa-column"><NeedsYou status={status.data} statusError={status.error} fallbacks={status.data?.fallbacks.groups ?? week.data?.fallbacks ?? []} /><Changes /></div>
      </div>
    </div>
  );
}
