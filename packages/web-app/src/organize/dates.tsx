import { useState } from 'react';
import { useAction, useTool } from '../lib/data.js';
import { count, counted, dayText } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Button, Pager, Pill, Quiet, Shown, Switch, Trouble } from '../ui/parts.js';

interface Proposal { id: string; title: string; path: string; date: string | null; /** Both ways to read a date that could be either. */ readings?: string[]; from: string; field?: string; where: string; sure: boolean; writable: boolean; doubts?: string[] }
interface Dates { date_field: string | null; scope: { notes: number; undated: number; sure: number; unsure: number; unreadable: number; none: number }; would_write: number; total: number; proposals: Proposal[] }
interface Written { written: number; skipped_count: number; remaining: number; operation_id?: string }

const FROM: Record<string, string> = { title: 'title', body: 'first lines', file_time: 'the file’s own date', date_field: 'date field' };
const DOUBT: Record<string, string> = {
  day_or_month: 'day or month?', two_digit_year: 'two-digit year', date_range: 'first of several days', body_line: 'from the text', last_edited: 'last edit, not the start',
  file_time: 'may be the day of the export', replaces_text: 'replaces a value', file_only_text: 'replaces text in the file', sources_disagree: 'the node has two dates',
};
const words = (key: string): string => DOUBT[key] ?? key.replaceAll('_', ' ');

const PAGE = 100;

/** Dates found in notes that have none the vault can read. */
export function FindDates() {
  const [files, setFiles] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const args = files ? { use_file_time: true } : {};
  const [offset, setOffset] = useState(0);
  const read = useTool<Dates>(engine, 'recover-dates', { ...args, limit: PAGE, offset });
  const { busy, error, run } = useAction();
  const write = (which: object): void => void run(async () => {
    const { data } = await engine.run<Written>('recover-dates', { ...args, ...which, dry_run: false });
    wrote(`${counted(data.written, 'node has', 'nodes have')} a date now.${data.skipped_count > 0 ? ` ${counted(data.skipped_count, 'node')} could not be changed.` : ''}${data.remaining > 0 ? ` ${count(data.remaining)} are left: run it again to continue.` : ''}`, data.operation_id);
    setTicked(new Set());
  });
  return (
    <Shown read={read}>{(data) => {
      const unsure = data.proposals.filter((entry) => !entry.sure && entry.writable && entry.date !== null);
      const chosen = unsure.filter((entry) => ticked.has(entry.id));
      return (
        <section className="wa-card">
          <header className="wa-card-head"><h2>{data.total === 0 ? 'No dates found' : `${count(data.total)} ${data.total === 1 ? 'date' : 'dates'} found`}</h2>
            <label className="wa-inline"><Switch on={files} onChange={(on) => { setFiles(on); setOffset(0); }} label="Also use the file’s own date" /><span className="wa-dim">Also use the file’s own date</span></label>
            {data.would_write > 0 && <Button look={chosen.length > 0 ? 'outline' : 'primary'} disabled={busy} onClick={() => write({})}>Add the {count(data.would_write)} certain {data.would_write === 1 ? 'date' : 'dates'}</Button>}
            {unsure.length > 0 && <Button look={chosen.length > 0 ? 'primary' : 'outline'} disabled={busy || chosen.length === 0} onClick={() => write({ node_ids: chosen.map((entry) => entry.id), include_unsure: true })}>{chosen.length === 0 ? 'Add selected' : `Add ${count(chosen.length)} selected`}</Button>}</header>
          {data.date_field === null && <Quiet>Choose a date field in Settings, Vault map first.</Quiet>}
          {error && <Trouble>{error}</Trouble>}
          {data.proposals.length > 0 && <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>{unsure.length > 0 && <input type="checkbox" aria-label="Select every uncertain date" checked={chosen.length === unsure.length} onChange={(event) => setTicked(new Set(event.target.checked ? unsure.map((entry) => entry.id) : []))} />}</th><th>Node</th><th>Date</th><th>Read from</th><th /></tr></thead><tbody>
            {data.proposals.map((entry) => (
              <tr key={entry.id}><td>{!entry.sure && entry.writable && entry.date !== null && <input type="checkbox" aria-label={`Add the date to ${entry.title}`} checked={ticked.has(entry.id)} onChange={(event) => { const next = new Set(ticked); if (event.target.checked) next.add(entry.id); else next.delete(entry.id); setTicked(next); }} />}</td>
                <td><Link className="wa-link" to={noteHref({ nodeId: entry.id })}>{entry.title}</Link></td><td className="is-short">{entry.date ? dayText(entry.date) : (entry.readings ?? []).map((reading) => dayText(reading)).join(' or ')}</td><td className="wa-dim">{entry.field ?? FROM[entry.from] ?? entry.from}: “{entry.where}”</td>
                <td>{entry.sure ? <Pill tone="done">certain</Pill> : <Pill tone="progress">{(entry.doubts ?? []).map(words).join(', ') || 'check it'}</Pill>}</td></tr>
            ))}
          </tbody></table></div>}
          <Quiet>{data.scope.none > 0 ? `${counted(data.scope.none, 'node has', 'nodes have')} no date, and no text that gives one.` : 'Every other node has a date.'}</Quiet>
          <Pager offset={offset} page={PAGE} total={data.total} onChange={setOffset} />
        </section>
      );
    }}</Shown>
  );
}
