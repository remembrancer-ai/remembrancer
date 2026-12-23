import { useState } from 'react';
import { todayKey } from '@vault/viz-ui';
import { allNodes, useRead, useTool } from '../lib/data.js';
import { ago, bytes, changeText, count, counted, dayText, money, timeText } from '../lib/format.js';
import { href } from '../lib/router.js';
import { curator, engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import type { CleanupReport, CuratorStatus, DoctorReport, NodeRow, UndoOperation, VaultStats } from '../lib/types.js';
import { undoPast } from '../lib/undo.js';
import { noteHref, useVault } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Card, Loading, Pair, Pill, Quiet, Row, Shown, Stat, Trouble, type Tone } from '../ui/parts.js';

const plainField = (value: unknown): string =>
  (Array.isArray(value) ? value.map(String) : value === null || value === undefined ? [] : [String(value)])
    .map((text) => text.replace(/^\[\[|\]\]$/g, '').split('|')[0]!).join(', ');

function DueSoon() {
  const { map: { vault, timeZone } } = useVault();
  const { taskType, dueField, taskStatusField, taskBlockedStatuses, taskActiveStatuses } = vault;
  const projectField = vault.taskProjectField ?? 'project';
  const today = todayKey(timeZone);
  const open = [...taskActiveStatuses, ...taskBlockedStatuses];
  const query = taskType !== null && dueField !== null ? {
    types: [taskType], fields: { [dueField]: { lte: '$today+7d' }, ...(taskStatusField ? { [taskStatusField]: { one_of: open } } : {}) },
    include_fields: [dueField, projectField, ...(taskStatusField ? [taskStatusField] : [])],
  } : null;
  // The Engine can't sort by a field, so the most overdue can be on any page of the answer.
  const due = useRead(query && `due:${JSON.stringify(query)}`, () => allNodes(query!));
  const tone = (status: string): Tone => (taskBlockedStatuses.includes(status) ? 'blocked' : status !== taskActiveStatuses[0] && taskActiveStatuses.includes(status) ? 'progress' : 'todo');
  return (
    <Card title="Due this week" icon="list" actions={taskType ? <ButtonLink to={href('explore', { type: taskType })}>Open in Explore</ButtonLink> : undefined}>
      {taskType === null || dueField === null ? <Quiet>The vault map names no task kind or due field, so there is nothing to list. Set them in Settings/Vault.md.</Quiet> : (
        <Shown read={due} empty={(data) => data.nodes.length === 0 && 'Nothing is due in the next seven days.'}>{(data) => {
          const rows = [...data.nodes].sort((a, b) => plainField(a.fields?.[dueField]).localeCompare(plainField(b.fields?.[dueField])));
          return <>{rows.slice(0, 8).map((task) => {
            const status = taskStatusField ? plainField(task.fields?.[taskStatusField]) : '';
            const project = plainField(task.fields?.[projectField]);
            const day = plainField(task.fields?.[dueField]);
            return <Row key={task.id} title={<Link className="wa-link" to={noteHref({ nodeId: task.id })}>{task.title}</Link>}
              note={<>{project && `${project} · `}<span className={day < today ? 'wa-overdue' : ''}>{day < today ? 'overdue since' : 'due'} {dayText(day)}</span></>}>{status && <Pill tone={tone(status)}>{status}</Pill>}</Row>;
          })}{rows.length > 8 && <Quiet>{counted(data.total - 8, 'more task')} due.</Quiet>}</>;
        }}</Shown>
      )}
    </Card>
  );
}

/** What waits on the owner, from every service, most pressing first. */
function NeedsYou({ status, statusError }: { status: CuratorStatus | undefined; statusError: string | null }) {
  const report = useTool<CleanupReport>(engine, 'cleanup-report');
  const wikis = useTool<{ nodes: NodeRow[]; total: number }>(engine, 'query-nodes', { fields: { wiki_status: { one_of: ['behind', 'failed'] } }, include_fields: ['wiki_status'], limit: 20 });
  if (report.loading) return <Card title="Needs you" icon="alert"><Loading /></Card>;
  const rows = [
    ...(statusError ? [<Row key="curator" icon="alert" title="The Curator isn't answering" note={statusError} />] : []),
    ...(status?.fallbacks.needs_attention ? [<Row key="fallbacks" icon="alert" title={`${counted(status.fallbacks.needs_attention, 'quiet fallback')} won't fix ${status.fallbacks.needs_attention === 1 ? 'itself' : 'themselves'}`} note={status.fallbacks.groups.filter((group) => group.attention).map((group) => group.line ?? group.message).filter(Boolean).slice(0, 2).join(' ')}><ButtonLink look="outline" to={href('activity', 'health')}>See them</ButtonLink></Row>] : []),
    ...(wikis.data && wikis.data.total > 0 ? [<Row key="wikis" icon="book" title={`${counted(wikis.data.total, 'wiki')} ${wikis.data.total === 1 ? 'is' : 'are'} behind`} note={wikis.data.nodes.slice(0, 3).map((node) => node.title).join(', ')}><ButtonLink look="outline" to={href('wikis')}>Review</ButtonLink></Row>] : []),
    ...(report.data?.rows ?? []).slice(0, 4).map((row) => (
      <Row key={row.id} icon="sparkles" title={row.title} note={`${counted(row.notes, 'note')}${row.examples?.length ? ` · ${row.examples.slice(0, 3).map((example) => example.value ?? example.title).join(', ')}` : ''}`}>
        <ButtonLink look="outline" to={href('organize', { row: row.id })}>Organize</ButtonLink></Row>
    )),
  ];
  return (
    <Card title="Needs you" icon="alert" actions={<span className="wa-dim">{rows.length === 0 ? '' : counted(rows.length, 'item')}</span>}>
      {report.error && <Trouble retry={report.reload}>{report.error}</Trouble>}
      {rows.length === 0 ? <Quiet>Nothing is waiting on you.</Quiet> : rows}
    </Card>
  );
}

function Changes() {
  const history = useTool<{ operations: UndoOperation[] }>(engine, 'list-undo-history', { limit: 8 });
  return (
    <Card title="What changed" icon="clock" actions=<ButtonLink to={href('activity')}>All activity</ButtonLink>>
      <Shown read={history} empty={(data) => data.operations.length === 0 && 'No changes in the last day.'}>{(data) => (
        <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>What changed</th><th className="is-num">Notes</th><th>When</th><th><span className="wa-hidden">Undo</span></th></tr></thead>
          <tbody>{data.operations.map((operation) => (
            <tr key={operation.operation_id}><td>{changeText(operation.description, operation.source_tool)}</td><td className="is-num">{operation.node_count || ''}</td><td className="wa-dim is-short" title={timeText(operation.timestamp)}>{ago(operation.timestamp)}</td>
              <td className="is-end">{operation.status === 'active' ? <Button icon="undo" onClick={() => { undoPast([operation]).catch(sayTrouble); }}>Undo</Button> : <span className="wa-dim">{operation.status === 'undone' ? 'Undone' : 'Expired'}</span>}</td></tr>
          ))}</tbody></table></div>
      )}</Shown>
    </Card>
  );
}

function Health({ stats, status }: { stats: VaultStats | undefined; status: CuratorStatus | undefined }) {
  // The report reads the whole database and compares every memory with every other, so it runs when asked.
  const [checking, setChecking] = useState(false);
  const doctor = useTool<DoctorReport>(engine, 'vault-doctor', checking ? {} : null, { quiet: true });
  const failed = [...(doctor.data?.integrity.ok === false ? ['database integrity'] : []), ...(doctor.data?.invariants ?? []).filter((check) => !check.ok).map((check) => check.name.replaceAll('_', ' '))];
  return (
    <Card title="Vault health" icon="activity" actions={<Button icon="refresh" onClick={() => (checking ? doctor.reload() : setChecking(true))} disabled={doctor.busy}>{doctor.busy ? 'Checking…' : checking ? 'Check again' : 'Run checks'}</Button>}>
      {doctor.error && <Trouble retry={doctor.reload}>{doctor.error}</Trouble>}
      <dl className="wa-pairs">
        <Pair name="File watcher">{stats ? <><Pill tone={stats.watcher.state === 'active' ? 'done' : 'todo'}>{stats.watcher.state === 'active' ? 'Active' : 'Idle'}</Pill>{stats.watcher.last_event_at && <span className="wa-dim"> last file read {ago(stats.watcher.last_event_at)}</span>}</> : '…'}</Pair>
        <Pair name="Database">{stats ? bytes(stats.db_bytes) : '…'}</Pair>
        {status && <Pair name="Nightly sweep">{status.server.next_sweep_at ? timeText(status.server.next_sweep_at) : 'Not scheduled'}<span className="wa-dim"> · wiki builds {status.server.wiki_reconciliation_mode === 'live' ? 'on' : 'off'}</span></Pair>}
        {doctor.data && <>
          <Pair name="Last backup">{doctor.data.backup.last_backup_at ? `${timeText(doctor.data.backup.last_backup_at)}${doctor.data.backup.last_backup_ok ? '' : ' · failed'}` : 'None yet'}</Pair>
          <Pair name="Checks">{failed.length === 0 ? 'All passed' : `${counted(failed.length, 'check')} to look at: ${failed.join(', ')}`}</Pair>
        </>}
      </dl>
    </Card>
  );
}

export default function Home() {
  const { session } = useVault();
  const stats = useTool<VaultStats>(engine, 'vault-stats');
  const status = useTool<CuratorStatus>(curator, 'curator-status', session.curator ? {} : null);
  const memories = useTool<{ total: number }>(engine, 'list-memories', { limit: 1 });
  const month = useTool<{ totals: { cost_usd: number; provider_reported_usd: number } }>(engine, 'usage-report', { since: new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString() });
  const budget = status.data?.daily_budget;
  const wikis = status.data ? status.data.project_wikis.length + status.data.topics.length : undefined;
  return (
    <div className="wa-page">
      <header className="wa-head"><h1>Home</h1><span className="wa-dim">{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span></header>
      {stats.error && <Trouble retry={stats.reload}>{stats.error}</Trouble>}
      <div className="wa-stats">
        <Stat label="Notes" value={stats.data ? count(stats.data.node_count) : '…'} note={stats.data && counted(stats.data.type_counts.length, 'kind')} />
        <Stat label="Memories" value={memories.data ? count(memories.data.total) : '…'} note="Facts with dates" />
        {session.curator && <Stat label="Wikis" value={wikis ?? '…'} note={status.data?.queue.running ? 'One building now' : 'Kept by the Curator'} />}
        {session.curator && <Stat label="Curator today" value={budget ? budget.cap_usd === null ? money(budget.spent_usd) : `${money(budget.spent_usd)} of ${money(budget.cap_usd)}` : '…'} note={budget?.cap_usd === null ? 'No daily cap' : 'Resets at midnight'} />}
        <Stat label="Spend this month" value={month.data ? money(month.data.totals.cost_usd) : '…'} note={month.data && `${money(month.data.totals.provider_reported_usd)} provider-reported`} />
      </div>
      <div className="wa-columns">
        <div className="wa-column is-wide"><NeedsYou status={status.data} statusError={status.error} /><Changes /></div>
        <div className="wa-column"><DueSoon /><Health stats={stats.data} status={status.data} /></div>
      </div>
    </div>
  );
}
