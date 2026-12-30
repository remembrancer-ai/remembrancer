import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { count, counted } from '../lib/format.js';
import { href } from '../lib/router.js';
import { usePhone } from '../lib/phone.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { Link } from '../ui/link.js';
import { Icon } from '../ui/icon.js';
import { Button, ButtonLink, Loading, Menu, Pill, Quiet, Row, Section, Trouble } from '../ui/parts.js';
import { FieldForm } from './field-form.js';
import { MergeInto } from './merge-field.js';
import { RemoveField } from './remove-field.js';
import { Rollups } from './rollups.js';
import { changedHere, kindWords, OVERRIDE_WORDS, schemaTrouble, useTypeDetail, valueText, withField, type Changed, type FieldType, type GlobalField, type TypeDetail, type TypeField } from './schema.js';
import { AddField, ClaimField, ConfirmChange, DeleteType, OverrideField, TypeForm } from './type-dialogs.js';
import { usedFor } from './used-for.js';

/** Notes of a type, as a table. */
export const ofType = (type: string): string => href('explore', { type });

/** A field notes of this type hold though the type doesn't have it. `used` says what Remembrancer itself uses it for, if it does. */
function Unclaimed({ type, field, notes, used }: { type: TypeDetail; field: string; notes: number; used: string | null }) {
  const [removing, setRemoving] = useState<{ claimedBy: string[] } | null>(null);
  const [adding, setAdding] = useState<{ type: FieldType; values: string[] } | 'claim' | null>(null);
  const [merging, setMerging] = useState(false);
  const phone = usePhone();
  const shared = useTool<Array<{ name: string }>>(engine, 'list-global-fields');
  const exists = shared.data?.some((row) => row.name === field) ?? false;
  const start = (): void => {
    if (exists) { setAdding('claim'); return; }
    // The Engine reads the values and says what kind of field they fit.
    engine.run<{ proposed_type: FieldType; evidence: { sample_values: unknown[] } }>('infer-field-type', { field_name: field })
      .then(({ data }) => setAdding({ type: data.proposed_type, values: data.proposed_type === 'enum' ? data.evidence.sample_values.map(String) : [] }), sayTrouble);
  };
  const remove = (): void => {
    if (!exists) { setRemoving({ claimedBy: [] }); return; }
    engine.run<GlobalField>('describe-global-field', { name: field }).then(({ data }) => setRemoving({ claimedBy: data.claimed_by_types }), sayTrouble);
  };
  // A field that others have can't go into another from here: the merge would take it from them too.
  const more = used ? [] : [
    ...(shared.data && !exists ? [{ label: 'Merge into…', disabled: false, run: () => setMerging(true) }] : []),
    { label: 'Remove…', danger: true, disabled: shared.data === undefined, run: remove },
  ];
  return (
    <Row title={<Link className="wa-link" to={withField(field, { of: type.name })}>{field}</Link>} note={`on ${counted(notes, 'node')}${used ? `. ${used}` : ''}`}>
      {phone && more.length > 0 ? <Menu icon="more" label={`${field}: more`} align="right" items={more} /> : more.map((item) => <Button key={item.label} disabled={item.disabled} onClick={item.run}>{item.label}</Button>)}
      {removing && <RemoveField type={type.name} field={field} claimedBy={removing.claimedBy} onClose={() => setRemoving(null)} />}
      {merging && <MergeInto field={field} own={type.fields.map((entry) => entry.name)} onClose={() => setMerging(false)} />}
      <Button look="outline" onClick={start}>{exists ? 'Add to this type…' : 'Make it a field…'}</Button>
      {adding === 'claim' && <ClaimField type={type} field={field} nothing="The values already there become part of the type." onClose={() => setAdding(null)} />}
      {adding !== null && adding !== 'claim' && <FieldForm name={field} type={adding.type} values={adding.values} onClose={() => setAdding(null)} onSaved={() => setAdding('claim')} />}
    </Row>
  );
}

/** What the type changed about a field for itself. The table has no column for choices: a click shows them. */
function OwnSettings({ field }: { field: TypeField }) {
  const [open, setOpen] = useState(false);
  const own = changedHere(field);
  if (own.length === 0) return null;
  const words = `own ${own.map((key) => OVERRIDE_WORDS[key]).join(', ')}`;
  if (!own.includes('enum_values')) return <> <Pill>{words}</Pill></>;
  return (
    <> <button type="button" className="wa-pill is-button" aria-expanded={open} title={open ? 'Hide the choices' : 'Show the choices'} onClick={() => setOpen(!open)}>{words}<Icon name={open ? 'down' : 'right'} size={12} /></button>
      {open && <div className="wa-dim">{valueText(field.enum_values)}</div>}</>
  );
}

/** One type: its notes, its fields in order, what is out of place, and the figures worked out for it. */
export function TypePage({ name, onGone }: { name: string; onGone: () => void }) {
  const read = useTypeDetail(name);
  const [dialog, setDialog] = useState<'edit' | 'add' | 'new-field' | 'delete' | null>(null);
  const [field, setField] = useState<{ what: 'here' | 'shared' | 'remove'; field: TypeField } | null>(null);
  const [claim, setClaim] = useState<string | null>(null);
  const type = read.data;
  if (!type) return read.error ? <Trouble retry={read.reload}>{read.error}</Trouble> : <Loading />;
  const move = (index: number, by: number): void => {
    const order = type.fields.map((entry) => entry.name);
    const [moved] = order.splice(index, 1);
    order.splice(index + by, 0, moved!);
    engine.run<Changed>('update-schema', { name: type.name, update_field_claims: order.map((entry, i) => ({ field: entry, sort_order: i })) }).then(({ data }) => wrote('Order changed.', data.operation_id), (error: unknown) => sayTrouble(schemaTrouble(error)));
  };
  const orphans = type.orphan_field_names.flatMap((entry) => (typeof entry === 'string' ? [{ field: entry, count: 0 }] : [{ field: entry.field, count: entry.count ?? 0 }]));
  return (
    <>
      <div className="wa-bar"><strong>{type.name}</strong><span className="wa-dim">{counted(type.node_count, 'node')} · {type.default_directory ? `in ${type.default_directory}/` : 'in any folder'}{type.filename_template && ` · named ${type.filename_template}`}</span><span className="wa-spring" />
        <ButtonLink icon="table" to={ofType(type.name)}>Nodes</ButtonLink><Button icon="pencil" onClick={() => setDialog('edit')}>Change…</Button>
        <Menu icon="more" label="More" align="right" items={[{ label: 'Delete type…', icon: 'trash', danger: true, run: () => setDialog('delete') }]} /></div>
      <Section title="Fields" actions={<Button icon="plus" onClick={() => setDialog('add')}>Add a field…</Button>}>
        {type.fields.length === 0 ? <Quiet>None yet. A field is a named value, such as a due date, that every {type.name} can have.</Quiet> : (
          <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>Field</th><th>Field type</th><th>Required</th><th>Default</th><th className="is-num">Filled in</th><th>AI may fill it</th><th /></tr></thead><tbody>
            {type.fields.map((entry, i) => {
              const filled = type.field_coverage[entry.name];
              return (
                <tr key={entry.name}>
                  <td><Link className="wa-link" to={href('schema', 'field', entry.name)}>{entry.name}</Link><OwnSettings field={entry} /></td>
                  <td className="wa-dim">{kindWords(entry)}</td><td className="wa-dim">{entry.required ? 'Yes' : 'No'}</td><td className="wa-dim">{valueText(entry.default_value)}</td>
                  <td className="is-num" title={filled && `${count(filled.have_value)} of ${count(filled.total)}`}>{filled && filled.total > 0 ? `${Math.round((filled.have_value / filled.total) * 100)}%` : '—'}</td><td className="wa-dim">{entry.ai_guessable ? 'Yes' : 'No'}</td>
                  <td className="is-end"><Menu icon="more" label={`${entry.name}: more`} align="right" items={[
                    { label: `Change on ${type.name} only…`, icon: 'sliders', run: () => setField({ what: 'here', field: entry }) },
                    { label: 'Change the shared field…', icon: 'pencil', run: () => setField({ what: 'shared', field: entry }) },
                    { label: 'Move up', icon: 'sort', disabled: i === 0, run: () => move(i, -1) }, { label: 'Move down', icon: 'sort', disabled: i === type.fields.length - 1, run: () => move(i, 1) },
                    { label: `Remove from ${type.name}…`, icon: 'close', danger: true, run: () => setField({ what: 'remove', field: entry }) },
                  ]} /></td>
                </tr>
              );
            })}
          </tbody></table></div>
        )}
      </Section>
      {orphans.length > 0 && <Section title="Other fields on its nodes">{orphans.map((entry) => <Unclaimed key={entry.field} type={type} field={entry.field} notes={entry.count} used={usedFor(entry.field, orphans.map((other) => other.field))} />)}</Section>}
      <Rollups type={type} />
      <Section title="Empty fields"><Row title="Fill them from the text of each node" note="The Curator reads the nodes and fills in only what they say. You see a sample and the cost first."><ButtonLink look="outline" to={href('organize', { fill: type.name })}>Fill fields…</ButtonLink></Row></Section>
      {dialog === 'edit' && <TypeForm type={type} onClose={() => setDialog(null)} />}
      {dialog === 'add' && <AddField type={type} onNew={() => setDialog('new-field')} onClose={() => setDialog(null)} />}
      {dialog === 'new-field' && <FieldForm onClose={() => setDialog(null)} onSaved={setClaim} />}
      {claim !== null && <ClaimField type={type} field={claim} onClose={() => setClaim(null)} />}
      {dialog === 'delete' && <DeleteType type={type} onClose={() => setDialog(null)} onDone={onGone} />}
      {field?.what === 'here' && <OverrideField type={type} field={field.field} onClose={() => setField(null)} onShared={() => setField({ ...field, what: 'shared' })} />}
      {field?.what === 'shared' && <SharedField name={field.field.name} onClose={() => setField(null)} />}
      {field?.what === 'remove' && <ConfirmChange title={`Remove ${field.field.name} from ${type.name}?`} action="Remove field" danger said={`${type.name} no longer has ${field.field.name}.`} nothing="No node has a value in it." args={{ name: type.name, remove_field_claims: [field.field.name] }} onClose={() => setField(null)} />}
    </>
  );
}

function SharedField({ name, onClose }: { name: string; onClose: () => void }) {
  const read = useTool<Parameters<typeof FieldForm>[0]['field'] & object>(engine, 'describe-global-field', { name });
  return read.data ? <FieldForm field={read.data} onClose={onClose} /> : null;
}
