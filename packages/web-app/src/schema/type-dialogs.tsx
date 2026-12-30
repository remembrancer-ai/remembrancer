import { useMemo, useState, type FormEvent } from 'react';
import { counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { Button, Dialog, Trouble } from '../ui/parts.js';
import { Pick } from '../ui/pick.js';
import { Confirm, Lines } from './confirm.js';
import { linesOf } from './field-form.js';
import { FixValues, Refused, valueFixes, type Choices } from './refused.js';
import { hasChoices, heldBy, notAllowedHere, parseDefault, propagationWords, refusals, schemaTrouble, TYPE_WORDS, useField, useFieldNames, valueText, type Changed, type Propagation, type Refusal, type TypeDetail, type TypeField } from './schema.js';

/** A new type, or where one's notes are filed and how they are named. */
export function TypeForm({ type, name: named = '', onClose, onSaved }: { type?: TypeDetail; name?: string; onClose: () => void; onSaved?: (name: string) => void }) {
  const [name, setName] = useState(named);
  const [folder, setFolder] = useState(type?.default_directory ?? '');
  const [template, setTemplate] = useState(type?.filename_template ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    const about = { ...(folder.trim() || type ? { default_directory: folder.trim().replace(/^\/+|\/+$/g, '') } : {}), ...(template.trim() || type ? { filename_template: template.trim() } : {}) };
    engine.run<Changed>(type ? 'update-schema' : 'create-schema', { name: type?.name ?? name.trim(), ...about, ...(type ? {} : { field_claims: [] }) })
      .then(({ data }) => { wrote(type ? 'Type changed.' : `Type “${name.trim()}” added.`, data.operation_id); onClose(); onSaved?.(type?.name ?? name.trim()); }, (failure: unknown) => { setError(schemaTrouble(failure)); setBusy(false); });
  };
  return (
    <Dialog title={type ? `Change ${type.name}` : 'New type'} onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        {!type && <label><span>Name</span><input className="wa-input" required value={name} onChange={(event) => setName(event.target.value)} placeholder="recipe" /></label>}
        <label><span>Folder for new nodes</span><input className="wa-input" value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="The top of the vault" /></label>
        <label><span>File name</span><input className="wa-input" value={template} onChange={(event) => setTemplate(event.target.value)} placeholder="{title}.md" /><span>{'{title}, {date} and any field name in braces'}</span></label>
        {type && <p className="wa-dim">Existing nodes don’t move. Organize lists those in other folders.</p>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || (!type && !name.trim())}>{busy ? 'Saving…' : type ? 'Save' : 'Add type'}</Button></div>
      </form>
    </Dialog>
  );
}

interface DryRun { propagation: Propagation }
const dryRun = async (args: object): Promise<string[]> => propagationWords((await engine.run<DryRun>('update-schema', { ...args, dry_run: true })).data.propagation);
/** A change to a type, looked at first and made only on a yes. */
export function ConfirmChange({ title, action, args, field, said, danger, nothing, onClose, onDone }: { title: string; action: string; args: { name: string; [more: string]: unknown }; field?: TypeField; said: string; danger?: boolean; nothing: string; onClose: () => void; onDone?: () => void }) {
  return <Confirm title={title} action={action} {...(danger ? { danger } : {})} said={said} onClose={onClose} {...(onDone ? { onDone } : {})}
    look={async () => { const lines = await dryRun(args); return <Lines>{lines.length > 0 ? lines : [nothing]}</Lines>; }}
    act={async () => (await engine.run<Changed>('update-schema', { ...args, confirm_large_change: true })).data}
    refused={(error) => <Refused error={error} type={args.name} {...(field ? { field: { name: field.name, field_type: field.type } } : {})} />} />;
}

/** Makes a shared field one of a type's. Values in the way that aren't choices are put right in the same change. */
export function ClaimField({ type, field, onClose }: { type: TypeDetail; field: string; onClose: () => void }) {
  const about = useField(field);
  const [misfits, setMisfits] = useState<Refusal[]>([]);
  const [picks, setPicks] = useState<Readonly<Record<string, string>>>({});
  if (!about.data) return about.error ? <Dialog title={`Add ${field} to ${type.name}?`} onClose={onClose}><Trouble>{about.error}</Trouble></Dialog> : null;
  const shared = about.data;
  // A value in a field the type has already can be in the way too.
  const choices = new Map<string, Choices>([
    ...type.fields.filter((entry) => entry.type === 'enum').map((entry) => [entry.name, { choices: entry.enum_values ?? [], canAdd: entry.enum_values_override === null }] as const),
    ...(shared.field_type === 'enum' ? [[field, { choices: shared.enum_values ?? [], canAdd: true }] as const] : []),
  ]);
  const fixes = valueFixes(misfits, choices, picks);
  // A field whose choices are grouped joins a type only with the grouping that was looked at.
  const claim = { field, sort_order: type.fields.length, ...(shared.enum_groups ? { expected_global_enum_groups_hash: shared.enum_groups_hash } : {}) };
  const args = { name: type.name, add_field_claims: [claim] };
  const held = heldBy(type, field);
  const others = shared.claimed_by_types.filter((name) => name !== type.name);
  return (
    <Confirm title={`Add ${field} to ${type.name}?`} action="Add field" said={`${type.name} has ${field} now.`} ready={fixes !== null} onClose={onClose}
      known={held > 0 && <p>{counted(held, 'node has', 'nodes have')} a value in {field} already.</p>}
      look={async () => {
        try {
          const lines = await dryRun(args);
          return <Lines>{held > 0 ? ['Those values become part of the type.', ...lines] : lines.length > 0 ? lines : [`Every ${type.name} gets this field, empty for now. No nodes change.`]}</Lines>;
        } catch (failure) {
          const found = refusals(failure);
          if (found.length === 0 || !found.every((refusal) => refusal.reason === 'ENUM_INVALID' && refusal.invalid_values && choices.has(refusal.field))) throw failure;
          setMisfits(found);
          return <></>;
        }
      }}
      act={async () => (await engine.run<Changed>('update-schema', { ...args, confirm_large_change: true, ...(fixes?.length ? { value_fixes: fixes } : {}) })).data}
      refused={(error) => <Refused error={error} type={type.name} field={shared} />}>
      {misfits.length > 0 && <FixValues refused={misfits} choices={choices} picks={picks} type={type.name} onPick={setPicks}>
        {others.length > 0 && fixes?.some((fix) => fix.field === field && fix.action === 'add_choice') && <p className="wa-dim">{others.join(', ')} {others.length === 1 ? 'has' : 'have'} this field too, and {others.length === 1 ? 'gets' : 'get'} the added choices as well.</p>}
      </FixValues>}
    </Confirm>
  );
}

/** Gives a type a field that exists already. */
export function AddField({ type, onNew, onClose }: { type: TypeDetail; onNew: () => void; onClose: () => void }) {
  const fields = useFieldNames();
  const free = useMemo(() => (fields.data ?? []).filter((field) => !type.fields.some((claimed) => claimed.name === field.name)), [fields.data, type]);
  const [picked, setPicked] = useState('');
  const [sure, setSure] = useState(false);
  if (sure) return <ClaimField type={type} field={picked} onClose={onClose} />;
  return (
    <Dialog title={`Add a field to ${type.name}`} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); if (picked) setSure(true); }}>
        <label><span>Shared field</span><Pick label="Shared field" value={picked} onChange={setPicked} placeholder="Pick one" options={free.map((field) => ({ value: field.name, label: `${field.name} (${TYPE_WORDS[field.field_type].toLowerCase()})` }))} /></label>
        <p className="wa-dim">Types share their fields, so “due” means the same on a task and on an invoice.</p>
        <div className="wa-actions"><Button icon="plus" onClick={onNew}>A new field…</Button><span className="wa-spring" /><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={!picked}>Next</Button></div>
      </form>
    </Dialog>
  );
}

/** What the type and the shared field each say, for a setting the type may no longer have. */
function bothSay(field: TypeField, setting: ReturnType<typeof notAllowedHere>[number]): string {
  const shared = field.global_field;
  const words = (label: string, own: unknown, theirs: unknown): string => `${label} on this type: ${valueText(own)}. On the shared field: ${valueText(theirs)}.`;
  switch (setting) {
    case 'required': return words('Required', field.required, shared.required);
    case 'default_value': return words('Default', field.default_value, shared.default_value);
    case 'enum_values': return words('Choices', field.enum_values, shared.enum_values);
    case 'ai_guessable': return words('AI may fill it', field.ai_guessable, shared.ai_guessable);
  }
}

/** What this type alone does differently with a shared field, as far as the field allows it. */
export function OverrideField({ type, field, onClose, onShared }: { type: TypeDetail; field: TypeField; onClose: () => void; onShared: () => void }) {
  const allowed = field.global_field.overrides_allowed;
  const grouped = type.classification?.fields[field.name];
  const [required, setRequired] = useState(field.required);
  const [guess, setGuess] = useState(field.ai_guessable);
  const [own, setOwn] = useState(field.default_value_override.overridden);
  const held = field.default_value === null ? '' : valueText(field.default_value);
  const [fallback, setFallback] = useState(held);
  const [values, setValues] = useState((field.enum_values ?? []).join('\n'));
  const [sure, setSure] = useState<object | null>(null);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stuck = notAllowedHere(field);
  // Choices that are grouped change only against the grouping that was looked at.
  const seen = grouped?.global_definition_hash ? { expected_enum_groups_hash: grouped.definition_hash, expected_global_enum_groups_hash: grouped.global_definition_hash } : {};
  const mayChoose = allowed.enum_values && hasChoices(field.type, field.list_item_type);
  const any = allowed.required || allowed.default_value || mayChoose || allowed.ai_guessable;
  if (sure) return <ConfirmChange title={`Change ${field.name} on ${type.name} only?`} action="Change it" said="Changed for this type only." nothing="No nodes change." field={field} args={{ name: type.name, update_field_claims: [sure] }} onClose={onClose} />;
  if (clearing) {
    const cleared = { field: field.name, ...(stuck.includes('required') ? { required: null } : {}), ...(stuck.includes('default_value') ? { default_value_overridden: false } : {}), ...(stuck.includes('enum_values') ? { enum_values_override: null, ...seen } : {}), ...(stuck.includes('ai_guessable') ? { ai_guessable: null } : {}) };
    return <ConfirmChange title={`Use the shared settings for ${field.name} on ${type.name}?`} action="Use the shared settings" said={`${type.name} uses the shared settings for ${field.name} now.`} nothing="No nodes change." field={field} args={{ name: type.name, update_field_claims: [cleared] }} onClose={onClose} />;
  }
  const next = (event: FormEvent): void => {
    event.preventDefault();
    const value = own ? parseDefault(fallback, field.type) : null;
    if (value === undefined) { setError(`“${fallback}” isn’t a ${TYPE_WORDS[field.type].toLowerCase()}.`); return; }
    const choices = linesOf(values);
    if (mayChoose && choices.length === 0) { setError('Give it at least one choice.'); return; }
    setSure({
      // Set back to what the shared field says, a setting is no longer this type's own (null).
      field: field.name, ...(allowed.required && required !== field.required ? { required: required === field.global_field.required ? null : required } : {}),
      ...(allowed.ai_guessable && guess !== field.ai_guessable ? { ai_guessable: guess === field.global_field.ai_guessable ? null : guess } : {}),
      ...(allowed.default_value ? (own ? (fallback === held && field.default_value_override.overridden ? {} : { default_value: value, default_value_overridden: true }) : { default_value_overridden: false }) : {}),
      ...(mayChoose && choices.join('\n') !== (field.enum_values ?? []).join('\n') ? { enum_values_override: choices.join('\n') === (field.global_field.enum_values ?? []).join('\n') ? null : choices, ...seen } : {}),
    });
  };
  return (
    <Dialog title={`${field.name} on ${type.name} only`} onClose={onClose}>
      <form className="wa-form" onSubmit={next}>
        {stuck.length > 0 && <div className="wa-field"><span>Settings of its own that the shared field no longer allows</span>
          {stuck.map((setting) => <p key={setting}>{bothSay(field, setting)}</p>)}
          <div><Button look="outline" onClick={() => setClearing(true)}>Use the shared settings…</Button></div></div>}
        {!any && stuck.length === 0 && <p>This field is the same on every type. To let types differ, change the shared field first.</p>}
        {allowed.required && <label className="wa-check"><input type="checkbox" checked={required} onChange={(event) => setRequired(event.target.checked)} /><span>Required</span></label>}
        {allowed.ai_guessable && <label className="wa-check"><input type="checkbox" checked={guess} onChange={(event) => setGuess(event.target.checked)} /><span>AI may fill it</span></label>}
        {allowed.default_value && <><label className="wa-check"><input type="checkbox" checked={own} onChange={(event) => setOwn(event.target.checked)} /><span>Its own default<span className="wa-dim">The shared default is {valueText(field.global_field.default_value).toLowerCase()}.</span></span></label>
          {own && <label><span>Default</span><input className="wa-input" value={fallback} onChange={(event) => setFallback(event.target.value)} placeholder="None" /></label>}</>}
        {mayChoose && <label><span>Choices, one on each line</span><textarea className="wa-area" rows={5} value={values} onChange={(event) => setValues(event.target.value)} /></label>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onShared}>Change the shared field…</Button><span className="wa-spring" /><Button onClick={onClose}>Cancel</Button>{any && <Button submit look="primary">Next</Button>}</div>
      </form>
    </Dialog>
  );
}

export function DeleteType({ type, onClose, onDone }: { type: TypeDetail; onClose: () => void; onDone: () => void }) {
  return <Confirm title={`Delete the type ${type.name}?`} action="Delete type" danger said={`Type “${type.name}” deleted.`} onClose={onClose} onDone={onDone}
    look={async () => <Lines>{[type.node_count > 0 ? `${counted(type.node_count, 'node')} ${type.node_count === 1 ? 'keeps' : 'keep'} “${type.name}” and ${type.node_count === 1 ? 'its' : 'their'} values, but the type and its list of fields are gone.` : 'No node has this type.', 'The shared fields stay. You can undo this.']}</Lines>}
    act={async () => (await engine.run<Changed>('delete-schema', { name: type.name })).data} />;
}
