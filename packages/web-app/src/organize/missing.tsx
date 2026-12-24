import { useState } from 'react';
import { useAction, useTool } from '../lib/data.js';
import { count } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { noteHref } from '../lib/vault.js';
import { useTypes } from '../note/types.js';
import { Link } from '../ui/link.js';
import { Button, Pager, Shown, Trouble } from '../ui/parts.js';

interface Ref { id: string; title: string }
interface Missing { name: string; other_spellings: string[]; notes: number; likely_type: string | null; examples: Ref[]; existing_note?: Ref; create?: { title: string; directory?: string; types?: string[] }; create_note?: string }

const PAGE = 100;

/** Names notes point at that have no note yet. */
export function MissingNotes() {
  const [offset, setOffset] = useState(0);
  const read = useTool<{ total_names: number; names: Missing[] }>(engine, 'find-missing-nodes', { limit: PAGE, offset });
  const types = useTypes().filter((row) => row.has_schema);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [given, setGiven] = useState<Record<string, string>>({});
  const { busy, error, run } = useAction();
  const typeOf = (entry: Missing): string => given[entry.name] ?? entry.create?.types?.[0] ?? '';
  const make = (names: Missing[]): void => void run(async () => {
    const operations = names.map((entry) => { const { types: _, ...place } = entry.create!; const type = typeOf(entry); return { op: 'create', params: { ...place, types: type ? [type] : [] } }; });
    const { data } = await engine.run<{ operation_id?: string }>('batch-mutate', { operations });
    wrote(names.length === 1 ? `Created “${names[0]!.name}”.` : `${count(names.length)} nodes created. The links to them work now.`, data.operation_id);
    setTicked(new Set());
  });
  return (
    <Shown read={read} empty={(data) => data.total_names === 0 && 'Every link in your notes goes to a node.'}>{(data) => {
      const free = data.names.filter((entry) => entry.create);
      const chosen = free.filter((entry) => ticked.has(entry.name));
      return (
        <section className="wa-card">
          <header className="wa-card-head"><h2>{count(data.total_names)} linked {data.total_names === 1 ? 'name' : 'names'} without a node</h2>
            <Button onClick={() => setTicked(new Set(chosen.length === free.length ? [] : free.map((entry) => entry.name)))}>{chosen.length === free.length ? 'Select none' : 'Select all'}</Button><Button look="primary" disabled={busy || chosen.length === 0} onClick={() => make(chosen)}>{busy ? 'Creating…' : chosen.length === 0 ? 'Create nodes' : `Create ${count(chosen.length)}`}</Button></header>
          {error && <Trouble>{error}</Trouble>}
          <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th /><th>Name</th><th className="is-num">Linked from</th><th>Examples</th><th>Type for the new node</th></tr></thead><tbody>
            {data.names.map((entry) => (
              <tr key={entry.name}>
                <td>{entry.create && <input type="checkbox" aria-label={`Create ${entry.name}`} checked={ticked.has(entry.name)} onChange={(event) => { const next = new Set(ticked); if (event.target.checked) next.add(entry.name); else next.delete(entry.name); setTicked(next); }} />}</td>
                <td>{entry.name}{entry.other_spellings.length > 0 && <span className="wa-faint"> · also {entry.other_spellings.slice(0, 3).join(', ')}</span>}{entry.create_note && <div className="wa-note">{entry.create_note}</div>}</td>
                <td className="is-num">{count(entry.notes)}</td>
                <td className="wa-dim">{entry.examples.slice(0, 2).map((note, i) => <span key={note.id}>{i > 0 && ', '}<Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title}</Link></span>)}</td>
                <td>{entry.existing_note ? <span className="wa-dim">Probably <Link className="wa-link" to={noteHref({ nodeId: entry.existing_note.id })}>{entry.existing_note.title}</Link>, spelled another way</span>
                  : <select className="wa-select" aria-label={`Type for ${entry.name}`} value={typeOf(entry)} onChange={(event) => setGiven({ ...given, [entry.name]: event.target.value })}><option value="">None</option>{types.map((row) => <option key={row.name}>{row.name}</option>)}</select>}</td>
              </tr>
            ))}
          </tbody></table></div>
          <Pager offset={offset} page={PAGE} total={data.total_names} onChange={setOffset} />
        </section>
      );
    }}</Shown>
  );
}
