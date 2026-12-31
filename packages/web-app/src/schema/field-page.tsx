import { useRef, useState, type FormEvent } from 'react';
import { useTool } from '../lib/data.js';
import { count, counted } from '../lib/format.js';
import { href } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Dialog, Loading, Menu, Pair, Pill, Quiet, Section, Shown, Trouble } from '../ui/parts.js';
import { Pick } from '../ui/pick.js';
import { Confirm, Lines } from './confirm.js';
import { FieldForm } from './field-form.js';
import { MergeField, ONLY_THIS_VIEW } from './merge-field.js';
import { DeleteField } from './remove-field.js';
import { FIELD_TYPES, kindWords, schemaTrouble, TYPE_WORDS, typeOption, useField, useFieldNames, valueText, withField, type Changed, type FieldType, type GlobalField } from './schema.js';

/** `inView`: asked for from a column of a view, which takes the new name itself. */
export function RenameField({ field, inView, onClose, onDone }: { field: GlobalField; inView?: boolean; onClose: () => void; onDone: (name: string) => void | (() => void) }) {
  const [name, setName] = useState(field.name);
  const [sure, setSure] = useState(false);
  const wanted = name.trim();
  const { claimed_by_types: types, node_count: notes } = field;
  const others = useFieldNames();
  const taken = wanted !== field.name && (others.data?.some((other) => other.name === wanted) ?? false);
  if (sure && taken) return <MergeField from={field.name} into={wanted} links={field.field_type === 'reference' || field.list_item_type === 'reference'} inView={inView} onClose={onClose} onDone={() => onDone(wanted)} />;
  if (sure) {
    return <Confirm title={`Rename ${field.name} to ${wanted}?`} action="Rename field" said={`“${field.name}” is now “${wanted}”.`} onClose={onClose} onDone={() => onDone(wanted)}
      look={async () => <Lines>{[notes > 0 ? `${counted(notes, 'node')} ${notes === 1 ? 'gets' : 'get'} the new name${types.length > 0 ? `, across ${types.join(', ')}` : ''}.` : 'No node has a value in it.', `The vault map and boards keep the old name until you change it there.${inView ? ` ${ONLY_THIS_VIEW}` : ''}`]}</Lines>}
      act={async () => (await engine.run<Changed>('rename-global-field', { old_name: field.name, new_name: wanted })).data} />;
  }
  return (
    <Dialog title={`Rename ${field.name}`} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); if (wanted && wanted !== field.name) setSure(true); }}>
        <label><span>New name</span><input className="wa-input" required value={name} onChange={(event) => setName(event.target.value)} /></label>
        {taken && <p>There is already a field with that name. Merge “{field.name}” into it?</p>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={!wanted || wanted === field.name || (!others.data && !others.error)}>{taken ? 'Merge into it…' : 'Next'}</Button></div>
      </form>
    </Dialog>
  );
}

interface TypeChange { affected_nodes: number; coercible: Array<{ node_id: string; old_value: unknown; new_value: unknown }>; uncoercible: Array<{ node_id: string; value: unknown; reason: string }>; would_orphan: number;
  /** The field's own default (no `type`) and those of types, when there are any. */
  defaults?: { coercible: Array<{ type: string | null; old_value: unknown; new_value: unknown }>; uncoercible: Array<{ type: string | null; value: unknown; reason: string }> } }

type Join = 'commas' | 'lines';
const hasSeveral = ({ old_value: old }: { old_value: unknown }): boolean => Array.isArray(old) && old.length > 1;

/** A few values as they will be, those of several items first: a count can't show whether they come out right. */
function Becomes({ found }: { found: TypeChange }) {
  const values = [...found.coercible].sort((a, b) => Number(hasSeveral(b)) - Number(hasSeveral(a))).flatMap(({ old_value: old, new_value: value }): Array<{ was: string | null; is: string }> => {
    if (value === null) return [];
    const [was, is] = [valueText(old), valueText(value)];
    // A list reads the same with commas as before, so only what it becomes is worth showing.
    return Array.isArray(old) ? [{ was: null, is }] : was === is ? [] : [{ was, is }];
  });
  const few = values.filter(({ is }, i) => values.findIndex((other) => other.is === is) === i).slice(0, 3);
  if (few.length === 0) return null;
  return <div className="wa-field"><span>For example</span><ul className="wa-becomes">{few.map(({ was, is }) => <li key={is}>{was !== null && <span className="wa-dim">{was} becomes </span>}{is}</li>)}</ul></div>;
}

/** The defaults that change with the type, and those that can't. */
function Defaults({ found }: { found: TypeChange }) {
  const { coercible = [], uncoercible = [] } = found.defaults ?? {};
  const whose = (type: string | null): string => (type === null ? 'The default' : `The default of ${type}`);
  const changed = coercible.filter(({ old_value: old, new_value: value }) => valueText(old) !== valueText(value));
  return <>
    {changed.map(({ type, old_value: old, new_value: value }) => <p key={type ?? ''}>{whose(type)}, {valueText(old)}, {value === null ? 'is removed' : `becomes ${valueText(value)}`}.</p>)}
    {uncoercible.map(({ type, value }) => <p key={type ?? ''}>{whose(type)}, {valueText(value)}, can’t be converted.</p>)}
  </>;
}

/** Another kind of value: what each note's value becomes, and which can't be read that way. */
function ChangeKind({ field, onClose }: { field: GlobalField; onClose: () => void }) {
  const [type, setType] = useState<FieldType | ''>('');
  const [found, setFound] = useState<TypeChange | null>(null);
  const [join, setJoin] = useState<Join>('commas');
  /** Counts the looks, so that one asked for before another says nothing any more. */
  const looks = useRef(0);
  const [drop, setDrop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const values = useTool<{ values: Array<{ value: unknown; count: number }> }>(engine, 'list-field-values', type === 'enum' ? { field_name: field.name, limit: 200 } : null);
  const none = values.data?.values.length === 0;
  const args = { name: field.name, field_type: type, expected_enum_groups_hash: field.enum_groups_hash, ...(type === 'enum' ? { enum_values: field.enum_values ?? (values.data?.values ?? []).map(({ value }) => String(value)) } : {}), ...(field.enum_groups && type !== 'enum' ? { enum_groups: null } : {}), ...(type === 'list' ? { list_item_type: field.field_type === 'reference' ? 'reference' : 'string' } : {}) };
  const joins = (how: Join) => (field.field_type === 'list' && type === 'string' ? { join_lists: how } : {});
  const look = (how: Join): void => {
    setJoin(how);
    setBusy(true);
    setError(null);
    const mine = ++looks.current;
    const now = (then: () => void): void => { if (looks.current === mine) { then(); setBusy(false); } };
    engine.run<TypeChange>('update-global-field', { ...args, ...joins(how) }).then(({ data }) => now(() => setFound(data)), (failure: unknown) => now(() => setError(schemaTrouble(failure))));
  };
  const apply = (): void => {
    setBusy(true);
    setError(null);
    engine.run<Changed>('update-global-field', { ...args, ...joins(join), confirm: true, ...(drop ? { discard_uncoercible: true } : {}) })
      .then(({ data }) => { wrote(`Field type of ${field.name} changed to ${TYPE_WORDS[type as FieldType].toLowerCase()}.`, data.operation_id); onClose(); }, (failure: unknown) => { setError(schemaTrouble(failure)); setBusy(false); });
  };
  const lost = found?.uncoercible.length ?? 0;
  const lostDefaults = found?.defaults?.uncoercible.length ?? 0;
  return (
    <Dialog title={`Field type of ${field.name}`} onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={(event: FormEvent) => { event.preventDefault(); if (!found) look(join); }}>
        <label><span>New field type (now {TYPE_WORDS[field.field_type].toLowerCase()})</span><Pick label="New field type" value={type} disabled={busy} onChange={(next) => { setType(next); setFound(null); setDrop(false); }} placeholder="Pick one" options={FIELD_TYPES.filter((key) => key !== field.field_type).map(typeOption)} /></label>
        {type === 'enum' && !field.enum_values && <p className="wa-dim">{none ? 'Its choices would be the values already in your nodes, and no node has one yet. Give a node a value first.' : 'Its choices will be the values already in your nodes.'}</p>}
        {field.enum_groups && type !== '' && type !== 'enum' && <p className="wa-dim">Its choice groups are removed too.</p>}
        {found && <>
          <p>{found.affected_nodes === 0 ? 'No node has a value in it.' : `${counted(found.coercible.length, 'value')} of ${count(found.affected_nodes)} can be converted to ${TYPE_WORDS[type as FieldType].toLowerCase()}.`}</p>
          {type === 'string' && [...found.coercible, ...(found.defaults?.coercible ?? [])].some(hasSeveral) && <fieldset className="wa-join"><legend>How to join several items into one text</legend>
            <label className="wa-check"><input type="radio" name="join" checked={join === 'commas'} onChange={() => look('commas')} /><span>With commas between them</span></label>
            <label className="wa-check"><input type="radio" name="join" checked={join === 'lines'} onChange={() => look('lines')} /><span>Each on a line of its own</span></label>
          </fieldset>}
          <Becomes found={found} />
          <Defaults found={found} />
          {lost > 0 && <p>{lost === 1 ? 'This one can’t:' : `These ${count(lost)} can’t:`} {[...new Set(found.uncoercible.map((entry) => valueText(entry.value)))].slice(0, 6).join(found.uncoercible.some(({ value }) => Array.isArray(value)) ? '; ' : ', ')}</p>}
          {lost + lostDefaults > 0 && <label className="wa-check"><input type="checkbox" checked={drop} onChange={(event) => setDrop(event.target.checked)} /><span>{[...(lost > 0 ? [`Remove ${lost === 1 ? 'it from the node' : 'them from the nodes'}`] : []), ...(lostDefaults > 0 ? [`${lost > 0 ? 'remove' : 'Remove'} the ${lostDefaults === 1 ? 'default' : 'defaults'} that can’t be converted`] : [])].join(', and ')}<span className="wa-dim">You can undo this.</span></span></label>}
        </>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button>{found ? <Button look="primary" disabled={busy || (lost + lostDefaults > 0 && !drop)} onClick={apply}>{busy ? 'Changing…' : 'Change it'}</Button> : <Button submit look="primary" disabled={busy || !type || (type === 'enum' && !field.enum_values && (!values.data || none))}>{busy ? 'Checking…' : 'Preview'}</Button>}</div>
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
        <p className="wa-dim">Group similar choices under one name, such as “active”, to search for them together. A name starts with a letter and has only letters, digits, - and _.</p>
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
  const read = useTool<{ values: Array<{ value: unknown; count: number; item?: true }>; total_nodes: number; total_distinct: number }>(engine, 'list-field-values', { field_name: field.name, limit: MOST, list_items: true });
  const [all, setAll] = useState(false);
  const complete = read.data !== undefined && read.data.total_distinct <= read.data.values.length;
  const groupOf = new Map((field.enum_groups?.groups ?? []).flatMap((group) => group.values.map((value) => [value, group.label ?? group.name] as const)));
  // Only a full list can say that nothing holds a choice.
  const unused = (field.enum_values ?? []).filter((choice) => complete && !read.data!.values.some(({ value }) => value === choice));
  const max = Math.max(1, ...(read.data?.values ?? []).map((entry) => entry.count));
  return (
    <Section title="Values in your notes">
      <Shown read={read} empty={(data) => data.values.length === 0 && 'No node has a value in it.'}>{(data) => (
        <table className="wa-table"><tbody>
          {data.values.slice(0, all ? undefined : SHOWN).map((entry) => {
            const known = !field.enum_values || field.enum_values.includes(String(entry.value));
            return <tr key={`${entry.item ? 'item' : 'value'}:${valueText(entry.value)}`}><td><Link className="wa-link" to={withField(field.name, { is: entry })}>{valueText(entry.value)}</Link>{groupOf.has(String(entry.value)) && <span className="wa-faint"> · {groupOf.get(String(entry.value))}</span>}{!known && <> <Pill tone="blocked">not a choice</Pill></>}</td><td className="wa-bar-cell"><div style={{ width: `${(entry.count / max) * 100}%` }} /></td><td className="is-num">{count(entry.count)}</td></tr>;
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
      <div className="wa-bar"><strong>{field.name}</strong><span className="wa-dim">{counted(field.node_count, 'node')}</span><span className="wa-spring" />
        <ButtonLink icon="table" to={withField(field.name)}>Nodes</ButtonLink><Button icon="pencil" onClick={() => setDialog('edit')}>Change…</Button>
        <Menu icon="more" label="More" align="right" items={[{ label: 'Rename…', icon: 'pencil', run: () => setDialog('rename') }, { label: 'Change the field type…', icon: 'rotate', run: () => setDialog('kind') }, ...(field.enum_values ? [{ label: 'Group its choices…', icon: 'layers' as const, run: () => setDialog('groups') }] : []), { label: 'Delete field…', icon: 'trash', danger: true, run: () => setDialog('delete') }]} /></div>
      {field.description && <p className="wa-lede">{field.description}</p>}
      <dl className="wa-pairs">
        <Pair name="Field type">{kindWords({ type: field.field_type, reference_target: field.reference_target, list_item_type: field.list_item_type, enum_values: field.enum_values })}</Pair>
        <Pair name="Used by">{field.claimed_by_types.length === 0 ? 'No type' : field.claimed_by_types.map((type, i) => <span key={type}>{i > 0 && ', '}<Link className="wa-link" to={href('schema', 'type', type)}>{type}</Link></span>)}</Pair>
        <Pair name="Required">{field.required ? 'Yes' : 'No'}</Pair>
        <Pair name="Default">{valueText(field.default_value)}</Pair>
        <Pair name="AI may fill it">{field.ai_guessable ? 'Yes' : 'No'}</Pair>
        {field.orphan_count > 0 && <Pair name="On other nodes">{counted(field.orphan_count, 'node')} whose type doesn’t have this field</Pair>}
      </dl>
      <Values field={field} />
      {dialog === 'edit' && <FieldForm field={field} onClose={close} />}
      {dialog === 'rename' && <RenameField field={field} onClose={close} onDone={onMoved} />}
      {dialog === 'kind' && <ChangeKind field={field} onClose={close} />}
      {dialog === 'groups' && <GroupChoices field={field} onClose={close} />}
      {dialog === 'delete' && <DeleteField field={field} onClose={close} onDone={onGone} />}
    </>
  );
}
