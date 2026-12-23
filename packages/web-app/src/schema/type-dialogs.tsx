import { useMemo, useState, type FormEvent } from 'react';
import { counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { Button, Dialog, Trouble } from '../ui/parts.js';
import { Confirm, Lines } from './confirm.js';
import { linesOf } from './field-form.js';
import { parseDefault, propagationWords, schemaTrouble, TYPE_WORDS, useField, useFieldNames, valueText, type Changed, type Propagation, type TypeDetail, type TypeField } from './schema.js';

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
        <label><span>New notes are filed in</span><input className="wa-input" value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="The top of the vault" /></label>
        <label><span>File name</span><input className="wa-input" value={template} onChange={(event) => setTemplate(event.target.value)} placeholder="{title}.md" /><span>{'{title}, {date} and any field name in braces'}</span></label>
        {type && <p className="wa-dim">Notes that exist already stay where they are. Organize shows the ones filed elsewhere.</p>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || (!type && !name.trim())}>{busy ? 'Saving…' : type ? 'Save' : 'Add type'}</Button></div>
      </form>
    </Dialog>
  );
}

interface DryRun { propagation: Propagation }
const dryRun = async (args: object): Promise<string[]> => propagationWords((await engine.run<DryRun>('update-schema', { ...args, dry_run: true })).data.propagation);
/** A change to a type, looked at first and made only on a yes. */
export function ConfirmChange({ title, action, args, said, danger, nothing, onClose, onDone }: { title: string; action: string; args: object; said: string; danger?: boolean; nothing: string; onClose: () => void; onDone?: () => void }) {
  return <Confirm title={title} action={action} {...(danger ? { danger } : {})} said={said} onClose={onClose} {...(onDone ? { onDone } : {})}
    look={async () => { const lines = await dryRun(args); return <Lines>{lines.length > 0 ? lines : [nothing]}</Lines>; }}
    act={async () => (await engine.run<Changed>('update-schema', { ...args, confirm_large_change: true })).data} />;
}

/** Makes a shared field one of a type's. */
export function ClaimField({ type, field, nothing, onClose }: { type: TypeDetail; field: string; nothing?: string; onClose: () => void }) {
  const about = useField(field);
  if (!about.data) return about.error ? <Dialog title={`Add ${field} to ${type.name}?`} onClose={onClose}><Trouble>{about.error}</Trouble></Dialog> : null;
  // A field whose choices are grouped joins a type only with the grouping that was looked at.
  const claim = { field, sort_order: type.fields.length, ...(about.data.enum_groups ? { expected_global_enum_groups_hash: about.data.enum_groups_hash } : {}) };
  return <ConfirmChange title={`Add ${field} to ${type.name}?`} action="Add field" said={`${type.name} has ${field} now.`} nothing={nothing ?? `Every ${type.name} offers it from now on. No note changes.`} args={{ name: type.name, add_field_claims: [claim] }} onClose={onClose} />;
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
        <label><span>Shared field</span><select className="wa-select" value={picked} onChange={(event) => setPicked(event.target.value)}><option value="">Pick one</option>{free.map((field) => <option key={field.name} value={field.name}>{field.name} ({TYPE_WORDS[field.field_type].toLowerCase()})</option>)}</select></label>
        <p className="wa-dim">Types share their fields, so “due” means the same on a task and on an invoice.</p>
        <div className="wa-actions"><Button icon="plus" onClick={onNew}>A new field…</Button><span className="wa-spring" /><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={!picked}>Next</Button></div>
      </form>
    </Dialog>
  );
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
  const [error, setError] = useState<string | null>(null);
  const any = allowed.required || allowed.default_value || allowed.enum_values || allowed.ai_guessable;
  if (sure) return <ConfirmChange title={`Change ${field.name} on ${type.name} only?`} action="Change it" said="Changed for this type only." nothing="No note changes." args={{ name: type.name, update_field_claims: [sure] }} onClose={onClose} />;
  const next = (event: FormEvent): void => {
    event.preventDefault();
    const value = own ? parseDefault(fallback, field.type) : null;
    if (value === undefined) { setError(`“${fallback}” isn’t a ${TYPE_WORDS[field.type].toLowerCase()}.`); return; }
    const choices = linesOf(values);
    if (allowed.enum_values && field.type === 'enum' && choices.length === 0) { setError('Give it at least one choice.'); return; }
    setSure({
      field: field.name, ...(allowed.required ? { required } : {}), ...(allowed.ai_guessable ? { ai_guessable: guess } : {}),
      ...(allowed.default_value ? (own ? (fallback === held && field.default_value_override.overridden ? {} : { default_value: value, default_value_overridden: true }) : { default_value_overridden: false }) : {}),
      // Choices that are grouped change only against the grouping that was looked at.
      ...(allowed.enum_values && field.type === 'enum' && choices.join('\n') !== (field.enum_values ?? []).join('\n') ? { enum_values_override: choices, ...(grouped?.global_definition_hash ? { expected_enum_groups_hash: grouped.definition_hash, expected_global_enum_groups_hash: grouped.global_definition_hash } : {}) } : {}),
    });
  };
  return (
    <Dialog title={`${field.name} on ${type.name} only`} onClose={onClose}>
      <form className="wa-form" onSubmit={next}>
        {!any && <p>This field is the same on every type. To let a type differ, change the shared field and say what one type may change.</p>}
        {allowed.required && <label className="wa-check"><input type="checkbox" checked={required} onChange={(event) => setRequired(event.target.checked)} /><span>Required</span></label>}
        {allowed.ai_guessable && <label className="wa-check"><input type="checkbox" checked={guess} onChange={(event) => setGuess(event.target.checked)} /><span>AI may fill it</span></label>}
        {allowed.default_value && <><label className="wa-check"><input type="checkbox" checked={own} onChange={(event) => setOwn(event.target.checked)} /><span>A default of its own<span className="wa-dim">Otherwise {valueText(field.global_field.default_value).toLowerCase()}, as on the shared field.</span></span></label>
          {own && <label><span>Default</span><input className="wa-input" value={fallback} onChange={(event) => setFallback(event.target.value)} placeholder="None" /></label>}</>}
        {allowed.enum_values && field.type === 'enum' && <label><span>Choices, one on each line</span><textarea className="wa-area" rows={5} value={values} onChange={(event) => setValues(event.target.value)} /></label>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onShared}>Change the shared field…</Button><span className="wa-spring" /><Button onClick={onClose}>Cancel</Button>{any && <Button submit look="primary">Next</Button>}</div>
      </form>
    </Dialog>
  );
}

export function DeleteType({ type, onClose, onDone }: { type: TypeDetail; onClose: () => void; onDone: () => void }) {
  return <Confirm title={`Delete the type ${type.name}?`} action="Delete type" danger said={`Type “${type.name}” deleted.`} onClose={onClose} onDone={onDone}
    look={async () => <Lines>{[type.node_count > 0 ? `${counted(type.node_count, 'note')} ${type.node_count === 1 ? 'keeps' : 'keep'} the word “${type.name}” and ${type.node_count === 1 ? 'its' : 'their'} values, but nothing checks or offers them any more.` : 'No note has this type.', 'The shared fields stay. You can undo this.']}</Lines>}
    act={async () => (await engine.run<Changed>('delete-schema', { name: type.name })).data} />;
}
