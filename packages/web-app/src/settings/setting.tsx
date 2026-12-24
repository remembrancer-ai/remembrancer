import { useEffect, useId, useState, type ReactNode } from 'react';
import { normalizeModelRef, type SettingDescriptor } from '@vault/settings-registry';
import { useAction, useTool } from '../lib/data.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { useVault } from '../lib/vault.js';
import { Button, Switch, Trouble } from '../ui/parts.js';
import { useTypes } from '../note/types.js';
import { fromText, inheritedModel, keyLabel, movedWords, plain, same, save, toText } from './settings.js';

const NONE = '\u0000none';

/** The names a vault-map setting can take: the vault's own types or fields. */
function useNames(kind: 'type' | 'field' | null): string[] | null {
  const types = useTypes();
  const fields = useTool<Array<{ name: string }>>(engine, 'list-global-fields', kind === 'field' ? {} : null);
  return kind === null ? null : kind === 'type' ? types.map((row) => row.name) : (fields.data ?? []).map((row) => row.name);
}

/** One setting: its name, what it does, and the control its kind of value takes. Saved as soon as it is chosen, or typed and confirmed. */
export function Setting({ descriptor, names: namesOf = null, label }: { descriptor: SettingDescriptor; /** For the vault map: a name of a type or of a field. */ names?: 'type' | 'field' | null; label?: string }) {
  const { settings } = useVault();
  const { key, domain, type } = descriptor;
  const about = settings.data?.domains[domain];
  const value = about?.effective[key];
  const id = useId();
  const names = useNames(namesOf);
  const [text, setText] = useState(toText(descriptor, value));
  const [problem, setProblem] = useState<string | null>(null);
  const { busy, error, clear, run } = useAction();
  const held = toText(descriptor, value);
  useEffect(() => { setText(held); setProblem(null); }, [held]);
  const store = (next: unknown): void => { clear(); setProblem(null); if (same(next, value)) return; void run(async () => { const answer = await save(domain, { [key]: next }); wrote(['Saved.', movedWords(answer)].filter(Boolean).join(' ')); }); };
  const confirm = (): void => { const parsed = fromText(descriptor, text); if ('problem' in parsed) setProblem(parsed.problem); else store(parsed.value); };
  const issue = about?.issues.find((entry) => typeof entry === 'object' && entry.key === key);
  // Null puts any other setting back; in the vault map, and where a note already says "none", its default is written out.
  const reset = (): void => store(domain === 'vault' || value === null ? descriptor.default : null);
  const changed = !same(value, descriptor.default);
  const waiting = busy || !about;

  let control: ReactNode;
  if (type.kind === 'bool') control = <Switch on={value === true} label={label ?? keyLabel(key)} disabled={waiting} onChange={store} />;
  else if (type.kind === 'enum') control = <select id={id} className="wa-select" disabled={waiting} value={String(value ?? '')} onChange={(event) => store(event.target.value)}>{type.values.map((option) => <option key={option} value={option}>{option.replaceAll('-', ' ')}</option>)}</select>;
  else if (type.kind === 'model-ref') {
    const catalog = settings.data?.domains.models?.catalog ?? [];
    const now = value === null || value === undefined ? NONE : normalizeModelRef(value);
    control = <select id={id} className="wa-select" disabled={waiting} value={now} onChange={(event) => store(event.target.value === NONE ? null : `[[${event.target.value}]]`)}>{type.nullable && <option value={NONE}>{descriptor.inheritsFrom ? `Same as ${inheritedModel(descriptor.inheritsFrom)}` : 'None'}</option>}{now !== NONE && !catalog.some((model) => model.title === now) && <option>{now}</option>}{catalog.map((model) => <option key={model.title} value={model.title} disabled={!model.enabled}>{model.title}{!model.enabled && ' (off)'}</option>)}</select>;
  } else if (names) control = <select id={id} className="wa-select" disabled={waiting} value={value === null || value === undefined || value === '' ? NONE : String(value)} onChange={(event) => store(event.target.value === NONE ? null : event.target.value)}><option value={NONE}>None</option>{typeof value === 'string' && value !== '' && !names.includes(value) && <option>{value}</option>}{names.map((name) => <option key={name}>{name}</option>)}</select>;
  else {
    const long = type.kind === 'text' || type.kind === 'string-list';
    // Where a list can be left unset, an empty box means that, so "none at all" is a choice of its own.
    const none = type.kind === 'string-list' && Array.isArray(value) && value.length === 0;
    const dirty = text !== held;
    control = (
      <form className={`wa-set-text${long ? ' is-long' : ''}`} onSubmit={(event) => { event.preventDefault(); confirm(); }}>
        {long ? <textarea id={id} className="wa-area" rows={type.kind === 'text' ? 6 : Math.min(8, Math.max(2, text.split('\n').length))} value={text} disabled={waiting} placeholder={type.kind === 'text' ? 'Built-in text' : type.nullable && none ? 'None at all' : 'One on each line'} onChange={(event) => setText(event.target.value)} />
          : <input id={id} className="wa-input" value={text} disabled={waiting} inputMode={type.kind === 'int' ? 'decimal' : undefined} placeholder={type.kind === 'timezone' ? 'This computer’s' : type.kind === 'cron-or-empty' ? 'Off' : type.kind === 'int' && type.nullable && (value === null || descriptor.default === null) ? 'No limit' : ''} onChange={(event) => setText(event.target.value)} />}
        {type.kind === 'string-list' && type.nullable && <label className="wa-check"><input type="checkbox" checked={none} disabled={waiting || dirty} onChange={(event) => store(event.target.checked ? [] : null)} /><span>None at all</span></label>}
        {key.endsWith('Cents') && <span className="wa-dim">dollars</span>}
        {dirty && <><Button submit look="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button><Button onClick={() => setText(held)}>Cancel</Button></>}
      </form>
    );
  }
  return (
    <div className="wa-setting">
      <div className="wa-setting-about"><label htmlFor={id}>{label ?? keyLabel(key)}</label><p>{plain(descriptor.description)}{descriptor.reload === 'restart' && ' Takes effect when the Engine restarts.'}</p>
        {descriptor.details && <details className="wa-more"><summary>More</summary><p>{plain(descriptor.details)}</p></details>}
        {changed && <button type="button" className="wa-link" disabled={waiting} onClick={reset}>Reset to default{type.kind !== 'text' && toText(descriptor, descriptor.default) !== '' && ` (${toText(descriptor, descriptor.default).split('\n').join(', ').replace(/^\[\[(.+)\]\]$/, '$1')})`}</button>}</div>
      <div className="wa-setting-control">{control}</div>
      {(problem ?? error ?? (typeof issue === 'object' ? issue.message : null)) && <Trouble>{problem ?? error ?? plain((issue as { message?: string }).message ?? '')}</Trouble>}
    </div>
  );
}
