import { useState, type FormEvent } from 'react';
import { useTool } from '../lib/data.js';
import { count, counted } from '../lib/format.js';
import { href } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Dialog, Loading, Menu, Pair, Pill, Quiet, Section, Shown, Trouble } from '../ui/parts.js';
import { Confirm, Lines } from './confirm.js';
import { FieldForm } from './field-form.js';
import { kindWords, schemaTrouble, TYPE_WORDS, useField, valueText, type Changed, type FieldType, type GlobalField } from './schema.js';

/** Notes with a value in a field, as a table to look through. */
export const withField = (field: string, value?: unknown): string => href('explore', { view: JSON.stringify({ kind: 'table', title: '', query: { fields: { [field]: value === undefined ? { exists: true } : { eq: value } }, limit: 50 }, display_fields: [field] }) });

function RenameField({ field, onClose, onDone }: { field: GlobalField; onClose: () => void; onDone: (name: string) => void }) {
  const [name, setName] = useState(field.name);
  const [sure, setSure] = useState(false);
  const wanted = name.trim();
  const { claimed_by_types: types, node_count: notes } = field;
  if (sure) {
    return <Confirm title={`Rename ${field.name} to ${wanted}?`} action="Rename field" said={`“${field.name}” is now “${wanted}”.`} onClose={onClose} onDone={() => onDone(wanted)}
      look={async () => <Lines>{[notes > 0 ? `${counted(notes, 'note')} ${notes === 1 ? 'is' : 'are'} rewritten with the new name${types.length > 0 ? `, across ${types.join(', ')}` : ''}.` : 'No note has a value in it.', 'The vault map and boards that name the field keep the old name until you change them there.']}</Lines>}
      act={async () => (await engine.run<Changed>('rename-global-field', { old_name: field.name, new_name: wanted })).data} />;
  }
  return (
    <Dialog title={`Rename ${field.name}`} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); if (wanted && wanted !== field.name) setSure(true); }}>
        <label><span>New name</span><input className="wa-input" required value={name} onChange={(event) => setName(event.target.value)} /></label>
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={!wanted || wanted === field.name}>Next</Button></div>
      </form>
    </Dialog>
  );
}

interface TypeChange { affected_nodes: number; coercible: Array<{ node_id: string; old_value: unknown; new_value: unknown }>; uncoercible: Array<{ node_id: string; value: unknown; reason: string }>; would_orphan: number }

/** Another kind of value: what each note's value becomes, and which can't be read that way. */
function ChangeKind({ field, onClose }: { field: GlobalField; onClose: () => void }) {
  const [type, setType] = useState<FieldType | ''>('');
  const [found, setFound] = useState<TypeChange | null>(null);
  const [drop, setDrop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const values = useTool<{ values: Array<{ value: unknown; count: number }> }>(engine, 'list-field-values', type === 'enum' ? { field_name: field.name, limit: 200 } : null);
  const args = { name: field.name, field_type: type, expected_enum_groups_hash: field.enum_groups_hash, ...(type === 'enum' ? { enum_values: field.enum_values ?? (values.data?.values ?? []).map(({ value }) => String(value)) } : {}), ...(field.enum_groups && type !== 'enum' ? { enum_groups: null } : {}), ...(type === 'list' ? { list_item_type: field.field_type === 'reference' ? 'reference' : 'string' } : {}) };
  const look = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    engine.run<TypeChange>('update-global-field', args).then(({ data }) => setFound(data), (failure: unknown) => setError(schemaTrouble(failure))).finally(() => setBusy(false));
  };
  const apply = (): void => {
    setBusy(true);
    setError(null);
    engine.run<Changed>('update-global-field', { ...args, confirm: true, ...(drop ? { discard_uncoercible: true } : {}) })
      .then(({ data }) => { wrote(`${field.name} holds ${TYPE_WORDS[type as FieldType].toLowerCase()} now.`, data.operation_id); onClose(); }, (failure: unknown) => { setError(schemaTrouble(failure)); setBusy(false); });
  };
  const lost = found?.uncoercible.length ?? 0;
  return (
    <Dialog title={`What ${field.name} holds`} onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={look}>
        <label><span>{TYPE_WORDS[field.field_type]} now, and after the change</span><select className="wa-select" value={type} onChange={(event) => { setType(event.target.value as FieldType); setFound(null); setDrop(false); }}><option value="">Pick one</option>{(Object.keys(TYPE_WORDS) as FieldType[]).filter((key) => key !== field.field_type).map((key) => <option key={key} value={key}>{TYPE_WORDS[key]}</option>)}</select></label>
        {type === 'enum' && !field.enum_values && <p className="wa-dim">Its choices will be the values your notes hold now.</p>}
        {field.enum_groups && type !== '' && type !== 'enum' && <p className="wa-dim">The groups of its choices go too.</p>}
        {found && <>
          <p>{found.affected_nodes === 0 ? 'No note has a value in it.' : `${counted(found.coercible.length, 'value')} of ${count(found.affected_nodes)} can be read as ${TYPE_WORDS[type as FieldType].toLowerCase()}.`}</p>
          {lost > 0 && <><p>{lost === 1 ? 'This one can’t:' : `These ${count(lost)} can’t:`} {[...new Set(found.uncoercible.map((entry) => valueText(entry.value)))].slice(0, 6).join(', ')}</p>
            <label className="wa-check"><input type="checkbox" checked={drop} onChange={(event) => setDrop(event.target.checked)} /><span>Take {lost === 1 ? 'it' : 'them'} out of the {lost === 1 ? 'note' : 'notes'}<span className="wa-dim">Undo brings {lost === 1 ? 'it' : 'them'} back.</span></span></label></>}
        </>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button>{found ? <Button look="primary" disabled={busy || (lost > 0 && !drop)} onClick={apply}>{busy ? 'Changing…' : 'Change it'}</Button> : <Button submit look="primary" disabled={busy || !type || (type === 'enum' && !field.enum_values && !values.data)}>{busy ? 'Looking…' : 'Look first'}</Button>}</div>
      </form>
    </Dialog>
  );
}

/** Choices gathered under names a query can use: "open" for the ones that still need work. */
function GroupChoices({ field, onClose }: { field: GlobalField; onClose: () => void }) {
  const [of, setOf] = useState<Record<string, string>>(() => Object.fromEntries((field.enum_groups?.groups ?? []).flatMap((group) => group.values.map((value) => [value, group.name]))));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (event: FormEvent): void => {
    event.preventDefault();
    const names = [...new Set((field.enum_values ?? []).flatMap((value) => (of[value]?.trim() ? [of[value]!.trim()] : [])))];
    const kept = new Map((field.enum_groups?.groups ?? []).map((group) => [group.name, group]));
    const groups = names.map((name) => ({ ...kept.get(name), name, values: (field.enum_values ?? []).filter((value) => of[value]?.trim() === name) }));
    setBusy(true);
    engine.run<Changed>('update-global-field', { name: field.name, enum_groups: groups.length > 0 ? { version: 1, groups } : null, expected_enum_groups_hash: field.enum_groups_hash })
      .then(({ data }) => { wrote('Groups saved.', data.operation_id); onClose(); }, (failure: unknown) => { setError(schemaTrouble(failure)); setBusy(false); });
  };
  return (
    <Dialog title={`Group the choices of ${field.name}`} onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        <p className="wa-dim">Give choices that mean the same kind of thing one name, such as “active”. Queries can then ask for the group. Letters, digits, - and _, starting with a letter.</p>
        <datalist id="wa-groups">{[...new Set(Object.values(of).filter(Boolean))].map((name) => <option key={name} value={name} />)}</datalist>
        {(field.enum_values ?? []).map((value) => <label key={value}><span>{value}</span><input className="wa-input" list="wa-groups" pattern="[A-Za-z][A-Za-z0-9_\-]*" value={of[value] ?? ''} onChange={(event) => setOf({ ...of, [value]: event.target.value })} placeholder="No group" /></label>)}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy}>{busy ? 'Saving…' : 'Save groups'}</Button></div>
      </form>
    </Dialog>
  );
}

/** Values asked for, and values shown before the rest is wanted. */
const MOST = 1000;
const SHOWN = 40;

function Values({ field }: { field: GlobalField }) {
  const read = useTool<{ values: Array<{ value: unknown; count: number }>; total_nodes: number; total_distinct: number }>(engine, 'list-field-values', { field_name: field.name, limit: MOST });
  const [all, setAll] = useState(false);
  const complete = read.data !== undefined && read.data.total_distinct <= read.data.values.length;
  const groupOf = new Map((field.enum_groups?.groups ?? []).flatMap((group) => group.values.map((value) => [value, group.label ?? group.name] as const)));
  // Only a full list can say that nothing holds a choice.
  const unused = (field.enum_values ?? []).filter((choice) => complete && !read.data!.values.some(({ value }) => value === choice));
  const max = Math.max(1, ...(read.data?.values ?? []).map((entry) => entry.count));
  return (
    <Section title="Values in your notes">
      <Shown read={read} empty={(data) => data.values.length === 0 && 'No note has a value in it.'}>{(data) => (
        <table className="wa-table"><tbody>
          {data.values.slice(0, all ? undefined : SHOWN).map((entry) => {
            const known = !field.enum_values || field.enum_values.includes(String(entry.value));
            return <tr key={valueText(entry.value)}><td><Link className="wa-link" to={withField(field.name, entry.value)}>{valueText(entry.value)}</Link>{groupOf.has(String(entry.value)) && <span className="wa-faint"> · {groupOf.get(String(entry.value))}</span>}{!known && <> <Pill tone="blocked">not a choice</Pill></>}</td><td className="wa-bar-cell"><div style={{ width: `${(entry.count / max) * 100}%` }} /></td><td className="is-num">{count(entry.count)}</td></tr>;
          })}
          {unused.map((choice) => <tr key={`unused:${choice}`}><td className="wa-dim">{choice}</td><td className="wa-bar-cell" /><td className="is-num wa-dim">0</td></tr>)}
        </tbody></table>
      )}</Shown>
      {read.data && !all && read.data.values.length > SHOWN && <div className="wa-actions is-start"><Button onClick={() => setAll(true)}>Show {complete ? `all ${count(read.data.total_distinct)}` : `the ${count(MOST)} most used`}</Button></div>}
      {read.data && !complete && <Quiet>{count(read.data.total_distinct)} different values in all.</Quiet>}
    </Section>
  );
}

/** One shared field: what it holds, which types use it, and its values across the vault. */
export function FieldPage({ name, onMoved, onGone }: { name: string; onMoved: (name: string) => void; onGone: () => void }) {
  const read = useField(name);
  const [dialog, setDialog] = useState<'edit' | 'rename' | 'kind' | 'groups' | 'delete' | null>(null);
  const field = read.data;
  if (!field) return read.error ? <Trouble retry={read.reload}>{read.error}</Trouble> : <Loading />;
  const close = (): void => setDialog(null);
  return (
    <>
      <div className="wa-bar"><strong>{field.name}</strong><span className="wa-dim">{counted(field.node_count, 'note')}</span><span className="wa-spring" />
        <ButtonLink icon="table" to={withField(field.name)}>Notes</ButtonLink><Button icon="pencil" onClick={() => setDialog('edit')}>Change…</Button>
        <Menu icon="more" label="More" align="right" items={[{ label: 'Rename…', icon: 'pencil', run: () => setDialog('rename') }, { label: 'Hold another kind of value…', icon: 'rotate', run: () => setDialog('kind') }, ...(field.enum_values ? [{ label: 'Group its choices…', icon: 'layers' as const, run: () => setDialog('groups') }] : []), { label: 'Delete field…', icon: 'trash', danger: true, run: () => setDialog('delete') }]} /></div>
      {field.description && <p className="wa-lede">{field.description}</p>}
      <dl className="wa-pairs">
        <Pair name="Holds">{kindWords({ type: field.field_type, reference_target: field.reference_target, list_item_type: field.list_item_type, enum_values: field.enum_values })}</Pair>
        <Pair name="Used by">{field.claimed_by_types.length === 0 ? 'No type' : field.claimed_by_types.map((type, i) => <span key={type}>{i > 0 && ', '}<Link className="wa-link" to={href('schema', 'type', type)}>{type}</Link></span>)}</Pair>
        <Pair name="Required">{field.required ? 'Yes' : 'No'}</Pair>
        <Pair name="Default">{valueText(field.default_value)}</Pair>
        <Pair name="AI may fill it">{field.ai_guessable ? 'Yes' : 'No'}</Pair>
        {field.orphan_count > 0 && <Pair name="Out of place">{counted(field.orphan_count, 'note has', 'notes have')} it though {field.orphan_count === 1 ? 'its type doesn’t' : 'their types don’t'}</Pair>}
      </dl>
      <Values field={field} />
      {dialog === 'edit' && <FieldForm field={field} onClose={close} />}
      {dialog === 'rename' && <RenameField field={field} onClose={close} onDone={onMoved} />}
      {dialog === 'kind' && <ChangeKind field={field} onClose={close} />}
      {dialog === 'groups' && <GroupChoices field={field} onClose={close} />}
      {dialog === 'delete' && <Confirm title={`Delete the field ${field.name}?`} action="Delete field" danger said={`Field “${field.name}” deleted.`} onClose={close} onDone={onGone}
        look={async () => <Lines>{[field.claimed_by_types.length > 0 && `${field.claimed_by_types.join(', ')} ${field.claimed_by_types.length === 1 ? 'loses' : 'lose'} it.`, field.node_count > 0 ? `${counted(field.node_count, 'note keeps', 'notes keep')} the value, as plain text nothing checks.` : 'No note has a value in it.', 'You can undo this.']}</Lines>}
        act={async () => (await engine.run<Changed>('delete-global-field', { name: field.name })).data} />}
    </>
  );
}
