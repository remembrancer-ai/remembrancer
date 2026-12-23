import { useState, type FormEvent } from 'react';
import { useTool } from '../lib/data.js';
import { count, counted } from '../lib/format.js';
import { go, href } from '../lib/router.js';
import { engine } from '../lib/server.js';
import type { CleanupReport, CleanupRow } from '../lib/types.js';
import { noteHref, useVault } from '../lib/vault.js';
import { parseDefault, valueText, type GlobalField } from '../schema/schema.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Card, Dialog, Pager, Quiet, Row, Shown, Trouble } from '../ui/parts.js';
import { ChangeAll } from './bulk.js';
import { FillFields } from './fill.js';

type Args = Record<string, unknown>;
interface Fix { query: Args; field: string }

/** The notes a row counts and the field it wants set on them, as the report's own suggestion has them. */
export function fixOf(row: CleanupRow): Fix | null {
  const call = row.next?.find((next) => next.tool === 'update-node' && next.arguments['query'] !== undefined);
  const field = Object.keys((call?.arguments['set_fields'] ?? {}) as Args)[0];
  return call && field ? { query: call.arguments['query'] as Args, field } : null;
}

/** One value on every note a row counts. */
function SetOnAll({ row, fix, from, onClose }: { row: CleanupRow; fix: Fix; /** The value to replace, out of those the row lists. */ from?: string; onClose: () => void }) {
  const about = useTool<GlobalField>(engine, 'describe-global-field', { name: fix.field });
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [value, setValue] = useState<unknown>(undefined);
  const query = from === undefined ? fix.query : { ...fix.query, fields: { [fix.field]: { eq: from } } };
  if (value !== undefined) return <ChangeAll title={`Set ${fix.field} to ${valueText(value)}?`} action="Set it" which={{ query }} change={{ set_fields: { [fix.field]: value } }} said={(notes) => `${fix.field} set on ${notes}.`} onClose={onClose} />;
  const next = (event: FormEvent): void => {
    event.preventDefault();
    const parsed = parseDefault(typed, about.data?.field_type ?? 'string');
    if (parsed === undefined || parsed === null) { setError('That isn’t a value this field can hold.'); return; }
    setValue(parsed);
  };
  const choices = about.data?.enum_values;
  return (
    <Dialog title={from === undefined ? row.title : `Change “${from}” to…`} onClose={onClose}>
      <form className="wa-form" onSubmit={next}>
        <label><span>{fix.field}</span>{choices ? <select className="wa-select" value={typed} onChange={(event) => setTyped(event.target.value)}><option value="">Pick one</option>{choices.map((choice) => <option key={choice}>{choice}</option>)}</select> : <input className="wa-input" value={typed} onChange={(event) => setTyped(event.target.value)} />}</label>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={!typed.trim()}>Look first</Button></div>
      </form>
    </Dialog>
  );
}

const PAGE = 100;

/** Exactly the notes a row counts. */
function RowNotes({ row }: { row: string }) {
  const [offset, setOffset] = useState(0);
  const read = useTool<{ total: number; notes: Array<{ id: string; title: string; path: string }> }>(engine, 'cleanup-report', { row, limit: PAGE, offset });
  return (
    <Shown read={read}>{(data) => (
      <div className="wa-choices">{data.notes.map((note) => <Row key={note.id} title={<Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title}</Link>} note={note.path} />)}
        <Pager offset={offset} page={PAGE} total={data.total} onChange={setOffset} /></div>
    )}</Shown>
  );
}

/** Where a row is worked on, when a tab of its own does that. */
const TAB: Record<string, { tab: string; label: string }> = {
  untyped: { tab: 'types', label: 'Give them types' }, 'no-date': { tab: 'dates', label: 'Find dates' }, 'missing-notes': { tab: 'missing', label: 'Create notes' }, duplicates: { tab: 'alike', label: 'Compare them' },
};

function ReportRow({ row, open }: { row: CleanupRow; open: boolean }) {
  const { session } = useVault();
  const [notes, setNotes] = useState(open);
  const [dialog, setDialog] = useState<'set' | 'fill' | { from: string } | null>(null);
  const fix = fixOf(row);
  const tab = TAB[row.id];
  const type = Array.isArray(fix?.query['types']) ? String((fix.query['types'] as unknown[])[0]) : undefined;
  const values = (row.examples ?? []).filter((example) => example.value !== undefined);
  // A value no map or list knows is rewritten one value at a time; an empty field can take one for all.
  const unknown = row.id.endsWith('-unknown');
  return (
    <Card title={row.title} className={open ? 'is-target' : ''} actions={<><span className="wa-dim">{counted(row.notes, 'note')}{row.out_of !== undefined && ` of ${count(row.out_of)}`}</span><Button pressed={notes} onClick={() => setNotes(!notes)}>{notes ? 'Hide notes' : 'Notes'}</Button>
      {tab && <Button look="primary" onClick={() => go(href('organize', tab.tab))}>{tab.label}</Button>}
      {fix && !unknown && <Button look="outline" onClick={() => setDialog('set')}>Set on all…</Button>}{fix && !unknown && session.curator && <Button look="primary" onClick={() => setDialog('fill')}>Fill from the text…</Button>}
      {unknown && <ButtonLink look="primary" to={href('settings', 'vault')}>Say what they mean</ButtonLink>}</>}>
      <p className="wa-lede">{row.why}</p>
      {values.map((example) => (
        <Row key={example.value} title={example.value} note={<>{counted(example.notes, 'note')}{example.mostly_on && ` · mostly ${example.mostly_on}`}</>}>
          {row.id === 'unclaimed-fields' && example.mostly_on && <ButtonLink look="outline" to={href('schema', 'type', example.mostly_on)}>Open {example.mostly_on}</ButtonLink>}
          {unknown && fix && <Button look="outline" onClick={() => setDialog({ from: String(example.value) })}>Change it to…</Button>}
        </Row>
      ))}
      {notes && <RowNotes row={row.id} />}
      {dialog === 'set' && fix && <SetOnAll row={row} fix={fix} onClose={() => setDialog(null)} />}
      {dialog !== null && typeof dialog === 'object' && fix && <SetOnAll row={row} fix={fix} from={dialog.from} onClose={() => setDialog(null)} />}
      {dialog === 'fill' && fix && <FillFields {...(type ? { type } : {})} fields={[fix.field]} onClose={() => setDialog(null)} />}
    </Card>
  );
}

/** What is still out of order, most notes first, each with a way to start on it. */
export function Report({ row }: { row: string | null }) {
  const read = useTool<CleanupReport>(engine, 'cleanup-report', { examples: 8 });
  return (
    <Shown read={read}>{(report) => (
      <div className="wa-stack">
        {report.rows.length === 0 && <Quiet>Everything it checks is in order.</Quiet>}
        {[...report.rows].sort((a, b) => Number(b.id === row) - Number(a.id === row)).map((entry) => <ReportRow key={entry.id} row={entry} open={entry.id === row} />)}
        {(report.clear?.length ?? 0) > 0 && <details className="wa-more"><summary>{counted(report.clear!.length, 'thing')} in order</summary>{report.clear!.map((entry) => <Row key={entry.id} icon="check" title={entry.title} />)}</details>}
        {(report.not_checked?.length ?? 0) > 0 && <details className="wa-more"><summary>{counted(report.not_checked!.length, 'thing')} not checked</summary>{report.not_checked!.map((entry) => <Row key={entry.id} title={entry.title} note={entry.reason} />)}</details>}
      </div>
    )}</Shown>
  );
}
