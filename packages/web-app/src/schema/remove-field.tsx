import { useEffect, useState } from 'react';
import { count, counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { noteHref, useVault } from '../lib/vault.js';
import { changeAll, failedWords, lookAt } from '../organize/bulk.js';
import { Link } from '../ui/link.js';
import { Button, Dialog, Loading, Quiet, Row, Trouble } from '../ui/parts.js';
import { Confirm, Lines } from './confirm.js';
import { schemaTrouble, valueText, type Changed, type GlobalField } from './schema.js';
import { ON_TRANSCRIPTS, OWN_NODE, TRANSCRIPT, usedFor } from './used-for.js';

/**
 * The nodes that hold a field though none of their types has it. The types that have it are named, since a
 * node of two types may hold it for the other one. Remembrancer's own nodes and settings stay out.
 */
const leftOver = (field: string, claimedBy: readonly string[], settingsDir: string): object => ({
  fields: { [field]: { exists: true } }, without_path_prefix: `${settingsDir}/`,
  without_fields: [OWN_NODE, ...(ON_TRANSCRIPTS.includes(field) ? [TRANSCRIPT] : [])],
  ...(claimedBy.length > 0 ? { without_types: claimedBy } : {}),
});

const SHOWN = 6;
type Look = Awaited<ReturnType<typeof lookAt>>;

/** Takes a leftover field off the nodes that hold it: all of them, or only those of the type at hand. */
export function RemoveField({ type, field, claimedBy, onClose }: { type: string; field: string; claimedBy: readonly string[]; onClose: () => void }) {
  const { map } = useVault();
  const [found, setFound] = useState<{ all: Look; here: Look; kept: number } | null>(null);
  const [only, setOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = { set_fields: { [field]: null } };
  const all = leftOver(field, claimedBy, map.settingsDir);
  const here = { ...all, types: [type] };
  useEffect(() => {
    let live = true;
    const { without_types: _, ...held } = here as { without_types?: unknown };
    Promise.all([lookAt({ query: all }, change), lookAt({ query: here }, change),
      claimedBy.length === 0 ? null : engine.run<{ total: number }>('query-nodes', { ...held, select: ['id'], limit: 1 })])
      .then(([everywhere, ofType, holding]) => { if (live) setFound({ all: everywhere, here: ofType, kept: holding ? holding.data.total - ofType.matched : 0 }); },
        (failure: unknown) => { if (live) setError(schemaTrouble(failure)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- looked at once, when the dialog opens
  }, []);
  const look = found && (only ? found.here : found.all);
  const withIt = (nodes: number): string => (claimedBy.length > 0 ? `${counted(nodes, 'node')} whose type doesn’t have this field` : `${counted(nodes, 'node')} that ${nodes === 1 ? 'has' : 'have'} it`);
  const go = (): void => {
    setBusy(true);
    setError(null);
    changeAll({ query: only ? here : all }, change).then((done) => {
      wrote(`${field} removed from ${counted(done.updated, 'node')}.`, done.operations);
      if (done.failed.length > 0) sayTrouble(failedWords(done.failed));
      onClose();
    }, (failure: unknown) => { setError(schemaTrouble(failure)); setBusy(false); });
  };
  return (
    <Dialog title={`Remove ${field} from its nodes?`} onClose={onClose} keep={busy}>
      <div className="wa-form">
        {!found || !look ? !error && <Loading>Looking for the nodes that have it…</Loading> : <>
          <p>The field and its value are taken out of each node. The rest of the node stays as it is.</p>
          {found.all.matched > found.here.matched ? <>
            <label className="wa-check"><input type="radio" name="which" checked={!only} onChange={() => setOnly(false)} /><span>All {withIt(found.all.matched)}</span></label>
            <label className="wa-check"><input type="radio" name="which" checked={only} disabled={found.here.matched === 0} onChange={() => setOnly(true)} /><span>Only the {count(found.here.matched)} of type {type}</span></label>
          </> : <p>{look.matched === 0 ? 'There is no node to take it from.' : `This is about ${withIt(look.matched)}.`}</p>}
          {found.kept > 0 && <p className="wa-dim">{found.kept === 1 ? `One node of type ${type} keeps it, because its other type has this field.` : `${count(found.kept)} nodes of type ${type} keep it, because their other type has this field.`}</p>}
          {look.would_fail > 0 && <p>{count(look.would_fail)} can’t be changed.</p>}
          {look.preview.length > 0 && <div className="wa-card wa-choices">
            {look.preview.slice(0, SHOWN).map((node) => <Row key={node.node_id} title={<Link className="wa-link" to={noteHref({ nodeId: node.node_id })}>{node.title ?? node.file_path}</Link>} note={valueText(node.changes.fields_set?.[field]?.from)} />)}
            {look.matched > SHOWN && <Quiet>And {count(look.matched - Math.min(SHOWN, look.preview.length))} more.</Quiet>}
          </div>}
          <p className="wa-dim">You can undo this.</p>
        </>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="danger" disabled={busy || !look || look.would_update === 0} onClick={go}>{busy ? 'Removing…' : look && look.would_update > 0 ? `Remove from ${counted(look.would_update, 'node')}` : 'Remove'}</Button></div>
      </div>
    </Dialog>
  );
}

/** Deletes a shared field. Its values stay on the nodes as text, or go with it. */
export function DeleteField({ field, onClose, onDone }: { field: GlobalField; onClose: () => void; onDone: () => void }) {
  const { map } = useVault();
  const [values, setValues] = useState<'keep' | 'remove'>('keep');
  const { name, claimed_by_types: types, node_count: nodes } = field;
  const choice = nodes > 0 && usedFor(name) === null;
  const act = async (): Promise<Changed> => {
    const which = { query: leftOver(name, [], map.settingsDir) }, change = { set_fields: { [name]: null } };
    // Refused here, such as for a node saved a moment ago, nothing is deleted yet.
    if (values === 'remove') await lookAt(which, change);
    const { data } = await engine.run<Changed>('delete-global-field', { name });
    if (values === 'keep') return data;
    const undo = [data.operation_id].flat();
    try {
      // Only now: a value a type requires can't be taken off its nodes.
      const { failed, operations, stopped } = await changeAll(which, change);
      if (stopped) throw stopped;
      if (failed.length > 0) sayTrouble(failedWords(failed));
      return { operation_id: [...undo, ...operations].filter((id) => id !== undefined) };
    } catch (error) {
      sayTrouble(`The field is deleted, but the nodes still have its values. ${schemaTrouble(error)}`);
      return data;
    }
  };
  return (
    <Confirm title={`Delete the field ${name}?`} action="Delete field" danger said={`Field “${name}” deleted.`} onClose={onClose} onDone={onDone} act={act}
      look={async () => <Lines>{[types.length > 0 && `${types.join(', ')} ${types.length === 1 ? 'loses' : 'lose'} it.`, nodes === 0 ? 'No node has a value in it.' : !choice && `${counted(nodes, 'node keeps', 'nodes keep')} the value as plain text.`]}</Lines>}>
      {choice && <>
        <p>{counted(nodes, 'node has', 'nodes have')} a value in it.</p>
        <label className="wa-check"><input type="radio" name="values" checked={values === 'keep'} onChange={() => setValues('keep')} /><span>Keep the {nodes === 1 ? 'value' : 'values'}, as plain text</span></label>
        <label className="wa-check"><input type="radio" name="values" checked={values === 'remove'} onChange={() => setValues('remove')} /><span>Remove {nodes === 1 ? 'it from the node' : 'them from the nodes'} too</span></label>
      </>}
      <p className="wa-dim">You can undo this.</p>
    </Confirm>
  );
}
