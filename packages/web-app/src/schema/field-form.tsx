import { useState, type FormEvent, type ReactNode } from 'react';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { useTypes } from '../note/types.js';
import { Button, Dialog, Trouble } from '../ui/parts.js';
import { byName, none, Pick } from '../ui/pick.js';
import { Refused } from './refused.js';
import { FIELD_TYPES, hasChoices, OVERRIDE_WORDS, overridesInTheWay, parseDefault, TYPE_WORDS, typeOption, valueText, type Changed, type FieldType, type GlobalField, type Override, type TypeOverrides } from './schema.js';

/** One value per line, in order, without repeats. */
export const linesOf = (text: string): string[] => [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))];

const MAY: readonly Override[] = ['required', 'default_value', 'enum_values', 'ai_guessable'];

/** A new shared field, or everything about one but its name and kind of value, which have their own previews. */
export function FieldForm({ field, name: named = '', type: proposed = 'string', values: found = [], onClose, onSaved }: {
  field?: GlobalField; name?: string; type?: FieldType; values?: string[]; onClose: () => void; onSaved?: (name: string) => void;
}) {
  const [name, setName] = useState(named);
  const [type, setType] = useState<FieldType>(field?.field_type ?? proposed);
  const [item, setItem] = useState<FieldType>(field?.list_item_type ?? 'string');
  const [target, setTarget] = useState(field?.reference_target ?? '');
  const [values, setValues] = useState((field?.enum_values ?? found).join('\n'));
  const [description, setDescription] = useState(field?.description ?? '');
  const held = field && field.default_value !== null ? valueText(field.default_value) : '';
  const [fallback, setFallback] = useState(held);
  const [required, setRequired] = useState(field?.required ?? false);
  const [guess, setGuess] = useState(field?.ai_guessable ?? false);
  const [may, setMay] = useState<Partial<Record<Override, boolean>>>(field?.overrides_allowed ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  // Types whose own settings the change would no longer allow: cleared only once they were shown.
  const [clears, setClears] = useState<TypeOverrides[] | null>(null);
  const types = useTypes();
  const links = type === 'reference' || (type === 'list' && item === 'reference');
  const choice = hasChoices(type, item);
  const save = (event: FormEvent): void => {
    event.preventDefault();
    const value = parseDefault(fallback, type);
    if (value === undefined) { setError(`“${fallback}” isn’t a ${TYPE_WORDS[type].toLowerCase()}.`); return; }
    if (choice && linesOf(values).length === 0) { setError('Give it at least one choice.'); return; }
    // A list's default is typed, and the Engine takes any.
    const stray = choice && fallback !== held && Array.isArray(value) ? value.find((entry) => !linesOf(values).includes(String(entry))) : undefined;
    if (stray !== undefined) { setError(`The default “${stray}” isn’t one of the choices.`); return; }
    // The choices go in their own call: the Engine checks them against each type that changes them.
    const about = { description: description.trim() || (field ? '' : undefined), required, ai_guessable: guess, ...(fallback !== held ? { default_value: value } : {}), ...(links && target ? { reference_target: target } : {}), overrides_allowed: { ...field?.overrides_allowed, ...may } };
    setBusy(true);
    setError(null);
    (async () => {
      if (!field) return (await engine.run<Changed>('create-global-field', { name: name.trim(), field_type: type, ...about, ...(type === 'list' ? { list_item_type: item } : {}), ...(choice ? { enum_values: linesOf(values) } : {}) })).data.operation_id;
      const choices = choice && linesOf(values).join('\n') !== (field.enum_values ?? []).join('\n');
      return (await engine.run<Changed>('update-global-field', { name: field.name, expected_enum_groups_hash: field.enum_groups_hash, ...about, ...(choices ? { enum_values: linesOf(values) } : {}), ...(clears ? { clear_type_overrides: true } : {}) })).data.operation_id;
    })().then((operation) => { wrote(field ? 'Field changed.' : `Field “${name.trim()}” added.`, operation); onClose(); onSaved?.(field?.name ?? name.trim()); }, (failure: unknown) => { const own = overridesInTheWay(failure); if (own) setClears(own); else setError(<Refused error={failure} {...(field ? { field } : {})} />); setBusy(false); });
  };
  return (
    <Dialog title={field ? `Change ${field.name}` : 'New field'} onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        {!field && <label><span>Name</span><input className="wa-input" required value={name} onChange={(event) => setName(event.target.value)} placeholder="due" /></label>}
        {!field && <label><span>Field type</span><Pick label="Field type" value={type} onChange={setType} options={FIELD_TYPES.map(typeOption)} /></label>}
        {!field && type === 'list' && <label><span>Item type</span><Pick label="Item type" value={item} onChange={setItem} options={(['string', 'reference', 'enum', 'number', 'date'] as const).map(typeOption)} /></label>}
        {links && <label><span>Links to</span><Pick label="Links to" value={target} onChange={setTarget}
          options={[...(field?.reference_target ? [] : [none('Any node')]), ...byName(types.filter((row) => row.has_schema || row.name === target).map((row) => row.name))]} />{/* The Engine has no way back from one type of node to any. */}</label>}
        {choice && <label><span>Choices, one on each line</span><textarea className="wa-area" rows={5} value={values} onChange={(event) => setValues(event.target.value)} />{field && <span>Nodes keep a choice you remove here, marked as not a choice.</span>}</label>}
        <label><span>Description (read by chats and the Curator)</span><textarea className="wa-area" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
        {type === 'enum' ? <label><span>Default</span><Pick label="Default" value={fallback} onChange={setFallback} options={[none(), ...byName(linesOf(values))]} /></label>
          : !links && <label><span>Default{type === 'list' && ', separated by commas'}{type === 'boolean' && ', yes or no'}</span><input className="wa-input" value={fallback} onChange={(event) => setFallback(event.target.value)} placeholder="None" /></label>}
        <label className="wa-check"><input type="checkbox" checked={required} onChange={(event) => setRequired(event.target.checked)} /><span>Required<span className="wa-dim">Nodes without it are flagged, but still saved.</span></span></label>
        <label className="wa-check"><input type="checkbox" checked={guess} onChange={(event) => setGuess(event.target.checked)} /><span>AI may fill it<span className="wa-dim">The Curator can fill it overnight, if the node’s text gives the value.</span></span></label>
        <div className="wa-field"><span>Types can set their own</span><div className="wa-kinds">{MAY.filter((key) => key !== 'enum_values' || choice).map((key) => <label key={key} className="wa-check"><input type="checkbox" checked={may[key] ?? false} onChange={(event) => { setMay({ ...may, [key]: event.target.checked }); setClears(null); }} /><span>{OVERRIDE_WORDS[key]}</span></label>)}</div></div>
        {clears && <div role="alert"><p>Types with settings of their own that the shared field won’t allow: {clears.map((entry) => `${entry.type} (${entry.overrides.map((key) => OVERRIDE_WORDS[key]).join(', ')})`).join(', ')}.</p><p className="wa-dim">Saving clears those settings, and the shared field’s apply instead. You can undo this.</p></div>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || (!field && !name.trim())}>{busy ? 'Saving…' : clears ? 'Clear and save' : field ? 'Save' : 'Add field'}</Button></div>
      </form>
    </Dialog>
  );
}
