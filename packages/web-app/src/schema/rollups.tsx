import { useMemo, useState, type FormEvent } from 'react';
import { useAction, useTool } from '../lib/data.js';
import { dayText } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { useTypes } from '../note/types.js';
import { Button, Dialog, Quiet, Row, Section, Shown, Trouble } from '../ui/parts.js';
import { ConfirmChange } from './type-dialogs.js';
import { schemaTrouble, useTypeDetail, type Changed, type Metric, type Relation, type Rollup, type TypeDetail } from './schema.js';

/** A label as the short name the Engine wants, unlike any in use. */
export function shortName(label: string, taken: readonly string[]): string {
  const base = label.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^[^A-Za-z]+|_+$/g, '').toLowerCase().slice(0, 56) || 'figure';
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base}_${n}`;
  return name;
}

/** What a figure counts, in words. */
export function rollupWords(rollup: Rollup, relation: Relation | undefined): string {
  const of = relation ? `${relation.filter?.types?.join(' or ') ?? 'notes'} ${relation.direction === 'incoming' ? `whose ${relation.field} is this note` : `named in ${relation.field}`}` : rollup.relation;
  const { metric } = rollup;
  if (metric.op === 'count') return `How many ${of}`;
  if (metric.op === 'percentage') {
    const [field, condition] = Object.entries(metric.matching_filter.fields ?? {})[0] ?? [];
    return `Share of ${of}${field ? `, with ${field} ${Object.values(condition ?? {}).flat().map(String).join(' or ')}` : ''}`;
  }
  return `${metric.op === 'min' ? 'First' : 'Last'} ${metric.field} among ${of}`;
}

interface Rows { rows: Array<{ node: { id: string; title: string }; rollups: Record<string, number | string | null>; rollup_details?: Record<string, { numerator_count?: number; denominator_count?: number }> }>; total?: number }

function Figures({ type, rollup, unit }: { type: string; rollup: Rollup; unit?: string | undefined }) {
  const read = useTool<Rows>(engine, 'read-rollups', { schema: type, rollups: [rollup.name], limit: 25, sort: { by: 'rollup', name: rollup.name, order: 'desc' } });
  return (
    <Shown read={read} empty={(data) => data.rows.length === 0 && `There is no ${type} yet.`}>{(data) => (
      <table className="wa-table"><tbody>{data.rows.map((row) => {
        const value = row.rollups[rollup.name];
        const parts = row.rollup_details?.[rollup.name];
        return <tr key={row.node.id}><td><Link className="wa-link" to={noteHref({ nodeId: row.node.id })}>{row.node.title}</Link></td><td className="is-num">{value === null || value === undefined ? '—' : unit === 'percent' ? `${Math.round(Number(value))}%` : typeof value === 'string' ? dayText(value) : value}{parts?.denominator_count !== undefined && unit === 'percent' && <span className="wa-faint"> · {parts.numerator_count} of {parts.denominator_count}</span>}</td></tr>;
      })}</tbody></table>
    )}</Shown>
  );
}

type What = 'count' | 'percentage' | 'min' | 'max';

/** A figure over the notes that point at each note of a type. */
function NewRollup({ type, onClose }: { type: TypeDetail; onClose: () => void }) {
  const rows = useTypes();
  const [other, setOther] = useState('');
  const from = useTypeDetail(other || null);
  const pointing = useMemo(() => (from.data?.fields ?? []).filter((field) => (field.type === 'reference' || (field.type === 'list' && field.list_item_type === 'reference')) && (!field.reference_target || field.reference_target === type.name)), [from.data, type.name]);
  const [via, setVia] = useState('');
  const [what, setWhat] = useState<What>('count');
  const [field, setField] = useState('');
  const [value, setValue] = useState('');
  const [label, setLabel] = useState('');
  const { busy, error, run } = useAction();
  const link = via || pointing[0]?.name || '';
  const choices = (from.data?.fields ?? []).filter((candidate) => (what === 'percentage' ? candidate.type === 'enum' || candidate.type === 'boolean' : candidate.type === 'date'));
  const chosen = choices.find((candidate) => candidate.name === field) ?? choices[0];
  const values = chosen?.type === 'boolean' ? ['true', 'false'] : chosen?.enum_values ?? [];
  const wanted = values.includes(value) ? value : values[0] ?? '';
  const ready = link !== '' && label.trim() !== '' && (what === 'count' || chosen !== undefined);
  const save = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready) return;
    void run(async () => {
      const relations = type.relationship_views.relations.map(({ definition }) => definition);
      const rollups = type.relationship_views.rollups.map(({ definition }) => definition);
      const same = relations.find((relation) => relation.direction === 'incoming' && relation.field === link && JSON.stringify(relation.filter ?? {}) === JSON.stringify({ types: [other] }));
      const relation: Relation = same ?? { name: shortName(`${other}_by_${link}`, relations.map(({ name }) => name)), direction: 'incoming', field: link, filter: { types: [other] } };
      const metric: Metric = what === 'count' ? { op: 'count' } : what === 'percentage' ? { op: 'percentage', matching_filter: { fields: { [chosen!.name]: { eq: chosen!.type === 'boolean' ? wanted === 'true' : wanted } } } } : { op: what, field: chosen!.name, date_mode: 'calendar_date' };
      const rollup: Rollup = { name: shortName(label, rollups.map(({ name }) => name)), relation: relation.name, label: label.trim(), metric };
      const { data } = await engine.run<Changed>('update-schema', { name: type.name, expected_relationship_views_hash: type.relationship_views_hash, relationship_views: { version: 1, relations: same ? relations : [...relations, relation], rollups: [...rollups, rollup] } }).catch((failure: unknown) => { throw new Error(schemaTrouble(failure)); });
      wrote(`“${label.trim()}” is worked out for every ${type.name} now.`, data.operation_id);
      onClose();
    });
  };
  return (
    <Dialog title={`A figure for each ${type.name}`} onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        <label><span>Look at notes of the type</span><select className="wa-select" value={other} onChange={(event) => { setOther(event.target.value); setVia(''); setField(''); }}><option value="">Pick one</option>{rows.filter((row) => row.has_schema && (row.claim_count ?? 0) > 0).map((row) => <option key={row.name}>{row.name}</option>)}</select></label>
        {other && from.data && (pointing.length === 0 ? <p>No field of {other} links to a {type.name}.</p> : <label><span>That name this {type.name} in</span><select className="wa-select" value={link} onChange={(event) => setVia(event.target.value)}>{pointing.map((candidate) => <option key={candidate.name}>{candidate.name}</option>)}</select></label>)}
        <label><span>And show</span><select className="wa-select" value={what} onChange={(event) => { setWhat(event.target.value as What); setField(''); }}><option value="count">How many there are</option><option value="percentage">What share has a value</option><option value="min">The first date</option><option value="max">The last date</option></select></label>
        {what !== 'count' && other && from.data && (choices.length === 0 ? <p>{other} has no {what === 'percentage' ? 'field with choices' : 'date field'}.</p> : <label><span>Of the field</span><select className="wa-select" value={chosen?.name ?? ''} onChange={(event) => setField(event.target.value)}>{choices.map((candidate) => <option key={candidate.name}>{candidate.name}</option>)}</select></label>)}
        {what === 'percentage' && values.length > 0 && <label><span>With the value</span><select className="wa-select" value={wanted} onChange={(event) => setValue(event.target.value)}>{values.map((option) => <option key={option}>{option}</option>)}</select></label>}
        <label><span>Call it</span><input className="wa-input" required maxLength={80} value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Tasks done" /></label>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !ready}>{busy ? 'Saving…' : 'Add figure'}</Button></div>
      </form>
    </Dialog>
  );
}

/** Figures the Engine works out for each note of a type: how many tasks a project has, or what share is done. */
export function Rollups({ type }: { type: TypeDetail }) {
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Rollup | null>(null);
  const { relations, rollups } = type.relationship_views;
  // The relation stays: others may have saved it, and it can be read by itself.
  const without = (gone: Rollup): object => ({
    name: type.name, expected_relationship_views_hash: type.relationship_views_hash,
    relationship_views: { version: 1, relations: relations.map(({ definition }) => definition), rollups: rollups.map(({ definition }) => definition).filter((rollup) => rollup.name !== gone.name) },
  });
  return (
    <Section title="Figures from linked notes" actions={<Button icon="plus" onClick={() => setAdding(true)}>Add…</Button>}>
      {rollups.length === 0 && <Quiet>None. A figure looks at the notes that point at each {type.name}, such as how many there are or what share is done. Chat and boards can use it.</Quiet>}
      {rollups.map(({ definition, state, unit }) => (
        <div key={definition.name}>
          <Row title={definition.label || definition.name} note={<>{rollupWords(definition, relations.find((relation) => relation.definition.name === definition.relation)?.definition)}{state !== 'valid' && ' · names a field or type that is gone'}</>}>
            {state === 'valid' && <Button pressed={open === definition.name} onClick={() => setOpen(open === definition.name ? null : definition.name)}>{open === definition.name ? 'Hide' : 'Show'}</Button>}<Button icon="trash" label="Remove" onClick={() => setRemoving(definition)} /></Row>
          {open === definition.name && <Figures type={type.name} rollup={definition} unit={unit} />}
        </div>
      ))}
      {adding && <NewRollup type={type} onClose={() => setAdding(false)} />}
      {removing && <ConfirmChange title={`Remove “${removing.label || removing.name}”?`} action="Remove" said="Figure removed." nothing="No note changes. Boards that show it stop doing so." args={without(removing)} onClose={() => setRemoving(null)} />}
    </Section>
  );
}
