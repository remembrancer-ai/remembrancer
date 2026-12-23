import { useEffect, useState } from 'react';
import { useTool } from '../lib/data.js';
import { engine } from '../lib/server.js';
import { useTypes } from '../note/types.js';
import { RunDialog } from '../runs/run-dialog.js';
import { ChooseNotes, chosenQuery, EVERY_NOTE } from '../runs/scope.js';
import type { TypeField } from '../schema/schema.js';

/** Fills chosen fields of one type from the notes' own text. */
export function FillFields({ type: given = '', fields: wanted, onClose }: { type?: string; fields?: string[]; onClose: () => void }) {
  const types = useTypes().filter((row) => (row.claim_count ?? 0) > 0);
  const [type, setType] = useState(given);
  const [folder, setFolder] = useState('');
  const [replace, setReplace] = useState(false);
  const [picked, setPicked] = useState<string[]>(wanted ?? []);
  const schema = useTool<{ fields: TypeField[] }>(engine, 'describe-schema', type ? { name: type } : null);
  const fields = schema.data?.fields ?? [];
  // Starts with the ones the owner said AI may fill.
  useEffect(() => { if (schema.data && !wanted) setPicked(schema.data.fields.filter((field) => field.ai_guessable).map((field) => field.name)); }, [schema.data, wanted]);
  return (
    <RunDialog job="fill-fields" ready={type !== '' && picked.length > 0} args={{ fields: picked, ...chosenQuery({ kind: type, folder }), ...(replace ? { replace_invalid: true } : {}) }} onClose={onClose}>
      <label><span>On notes of the type</span><select className="wa-select" value={type} onChange={(event) => { setType(event.target.value); setPicked([]); }}><option value="">Pick one</option>{types.map((row) => <option key={row.name}>{row.name}</option>)}</select></label>
      <ChooseNotes withKind={false} value={{ kind: type, folder }} onChange={(next) => setFolder(next.folder)} />
      {fields.length > 0 && <div className="wa-field"><span>Fields to fill</span><div className="wa-kinds">{fields.map(({ name }) => <label key={name} className="wa-check"><input type="checkbox" checked={picked.includes(name)} onChange={(event) => setPicked(event.target.checked ? [...picked, name] : picked.filter((entry) => entry !== name))} /><span>{name}</span></label>)}</div></div>}
      <label className="wa-check"><input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} /><span>Also replace values that don’t fit the field<span className="wa-dim">A date that says “TBD”, a status that isn’t on the list. Undo brings them back.</span></span></label>
    </RunDialog>
  );
}

/** Has a model give untyped notes one of the owner's types. */
export function TypeNotes({ onClose }: { onClose: () => void }) {
  const types = useTypes().filter((row) => row.has_schema);
  const [chosen, setChosen] = useState(EVERY_NOTE);
  const [offered, setOffered] = useState<string[]>([]);
  return (
    <RunDialog job="type-notes" args={{ ...chosenQuery(chosen), ...(offered.length > 0 ? { types: offered } : {}) }} onClose={onClose}>
      <ChooseNotes withKind={false} value={chosen} onChange={setChosen} />
      <div className="wa-field"><span>Types to choose from (all of them when none is ticked; fewer make a surer choice)</span><div className="wa-kinds">{types.map(({ name }) => <label key={name} className="wa-check"><input type="checkbox" checked={offered.includes(name)} onChange={(event) => setOffered(event.target.checked ? [...offered, name] : offered.filter((entry) => entry !== name))} /><span>{name}</span></label>)}</div></div>
    </RunDialog>
  );
}
