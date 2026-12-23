import { useState } from 'react';
import { allNodes, useRead, useTool } from '../lib/data.js';
import { ago, count, noteTitle, timeText } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Button, Shown, Tabs } from '../ui/parts.js';

interface SyncRow { timestamp: number; time: string; file_path: string; event: string; source: string; details?: Record<string, unknown> }
interface EditRow { id: number; timestamp: number; time: string; node_id: string | null; event_type: string; details: Record<string, unknown> }

/** The events worth a line. The log also says each time a file turned out not to have changed. */
const EVENTS: Record<string, string> = { 'watcher-event': 'Changed on disk', 'file-written': 'Written', 'rename-detected': 'Moved or renamed', 'parse-retry': 'Could not be read, tried again' };
const SOURCES: Record<string, string> = { watcher: 'File watcher', tool: 'A tool', propagation: 'A type or field change', reconciler: 'Check at start', normalizer: 'Nightly tidy' };
const plain = (word: string): string => { const text = word.replaceAll(/[-_]+/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); };

function Sync() {
  const [limit, setLimit] = useState(100);
  const [find, setFind] = useState('');
  const read = useTool<{ rows: SyncRow[]; truncated: boolean }>(engine, 'query-sync-log', { limit, sort_order: 'desc', events: Object.keys(EVENTS) }, { pollMs: 10_000 });
  return (
    <>
      <div className="wa-bar"><input className="wa-input" type="search" aria-label="Find a file" placeholder="Find a file" value={find} onChange={(event) => setFind(event.target.value)} /><span className="wa-dim">What was read from and written to the vault’s files in the last day or so</span></div>
      <Shown read={read} empty={(data) => data.rows.length === 0 && 'Nothing yet.'}>{(data) => {
        const rows = data.rows.filter((row) => row.file_path.toLowerCase().includes(find.trim().toLowerCase()));
        return (
          <>
            <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>File</th><th>What happened</th><th>By</th><th>When</th></tr></thead><tbody>
              {rows.map((row, i) => <tr key={`${row.timestamp}:${i}`}><td title={row.file_path}>{noteTitle(row.file_path)}<span className="wa-faint"> · {row.file_path.split('/').slice(0, -1).join('/') || 'top folder'}</span></td><td>{EVENTS[row.event] ?? plain(row.event)}</td><td className="wa-dim">{SOURCES[row.source] ?? row.source}</td><td className="wa-dim is-short" title={timeText(row.time)}>{ago(row.time)}</td></tr>)}
            </tbody></table></div>
            {data.truncated && limit < 1000 && <div className="wa-actions is-start wa-hits-foot"><Button look="outline" onClick={() => setLimit(1000)}>Show up to 1,000</Button></div>}
          </>
        );
      }}</Shown>
    </>
  );
}

const show = (value: unknown): string => (value === null || value === undefined ? 'nothing' : Array.isArray(value) ? value.map(show).join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value));

/** What the Engine did to a value on the way in, in words. */
export function editWords({ event_type: event, details }: Pick<EditRow, 'event_type' | 'details'>): string {
  const field = typeof details['field'] === 'string' ? details['field'] : 'A field';
  switch (event) {
    case 'value-coerced': return `${field}: ${show(details['original_value'])} read as ${show(details['coerced_value'])}`;
    case 'value-rejected': return `${field}: ${show(details['rejected_value'])} doesn’t fit the field, so it holds ${show(details['retained_value'])}`;
    case 'value-removed': return `${field}: ${show(details['removed_value'])} taken out`;
    case 'field-defaulted': return `${field}: given its default, ${show(details['default_value'])}`;
    case 'fields-orphaned': return `No longer part of its type: ${show(details['orphaned_fields'])}`;
    case 'merge-conflict': return `${field}: two of its types disagree`;
    case 'bulk-mutate': return 'Changed with other notes';
    default: return plain(event);
  }
}

function Adjusted() {
  const [limit, setLimit] = useState(100);
  // Reading a date as a date is no news.
  const read = useTool<{ rows: EditRow[]; truncated: boolean }>(engine, 'query-edits-log', { limit, event_types: ['value-rejected', 'value-removed', 'field-defaulted', 'fields-orphaned', 'merge-conflict'] });
  const ids = [...new Set((read.data?.rows ?? []).flatMap((row) => (row.node_id ? [row.node_id] : [])))];
  const notes = useRead(ids.length > 0 ? `titles:${ids.join()}` : null, () => allNodes({ node_ids: ids }));
  const titleOf = new Map((notes.data?.nodes ?? []).map((note) => [note.id, note.title ?? note.file_path]));
  return (
    <>
      <div className="wa-bar"><span className="wa-dim">Values a type or field changed, refused or took out while a note was saved</span></div>
      <Shown read={read} empty={(data) => data.rows.length === 0 && 'Every value was kept as it was given.'}>{(data) => (
        <>
          <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>Note</th><th>What was done</th><th>When</th></tr></thead><tbody>
            {data.rows.map((row) => <tr key={row.id}><td>{row.node_id && titleOf.has(row.node_id) ? <Link className="wa-link" to={noteHref({ nodeId: row.node_id })}>{titleOf.get(row.node_id)}</Link> : <span className="wa-dim">{notes.data || !row.node_id ? 'A note that is gone' : 'A note'}</span>}</td><td>{editWords(row)}</td><td className="wa-dim is-short" title={timeText(row.time)}>{ago(row.time)}</td></tr>)}
          </tbody></table></div>
          {data.truncated && limit < 1000 && <div className="wa-actions is-start wa-hits-foot"><Button look="outline" onClick={() => setLimit(1000)}>Show up to {count(1000)}</Button></div>}
        </>
      )}</Shown>
    </>
  );
}

/** What went between the vault's files and the Engine. */
export function Files() {
  const [what, setWhat] = useState<'sync' | 'adjusted'>('sync');
  return <><div className="wa-bar"><Tabs label="Which log" value={what} onChange={setWhat} tabs={[{ id: 'sync', label: 'Reads and writes' }, { id: 'adjusted', label: 'Adjusted values' }]} /></div>{what === 'sync' ? <Sync /> : <Adjusted />}</>;
}
