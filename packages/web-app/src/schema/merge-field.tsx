import { useState, type ReactNode } from 'react';
import { count, counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Button, Dialog, Loading, Quiet, Row, Trouble } from '../ui/parts.js';
import { byName, Pick } from '../ui/pick.js';
import { Confirm, Lines } from './confirm.js';
import { kindWords, OVERRIDE_WORDS, useFieldNames, valueText, type Changed, type GlobalField, type Override } from './schema.js';
import { usedFor } from './used-for.js';

/** A node the merge changes, with the old field's value and what the kept one holds afterwards. */
interface Listed { node_id: string; title: string; from: unknown; to: unknown }
interface Merge {
  affected_nodes: number; moved: number; joined: number; already_there: number; empty: number; also_written: number; left_alone: number;
  differing: { count: number; nodes: Listed[] }; uncoercible: { count: number; nodes: Listed[] }; preview: Listed[];
  types: Array<{ type: string; had_both: boolean; dropped_settings: string[] }>;
  /** Saved figures that can't be worked out with the kept field. */
  stops_working: Array<{ type: string; saved: 'rollup' | 'relation'; name: string; label: string | null }>;
  old_name_used_by: { boards: Array<{ id: string; name: string }>; vault_map: string[] };
}

const SHOWN = 6;
function Nodes({ nodes, total, note }: { nodes: Listed[]; total: number; note: (node: Listed) => ReactNode }) {
  const [all, setAll] = useState(false);
  const shown = nodes.slice(0, all ? undefined : SHOWN);
  return (
    <div className="wa-card wa-choices">
      {shown.map((node) => <Row key={node.node_id} title={<Link className="wa-link" to={noteHref({ nodeId: node.node_id })}>{node.title}</Link>} note={note(node)} />)}
      {total > shown.length && <Quiet>And {count(total - shown.length)} more.{!all && nodes.length > SHOWN && <> <Button onClick={() => setAll(true)}>Show {nodes.length === total ? 'all' : `the first ${count(nodes.length)}`}</Button></>}</Quiet>}
    </div>
  );
}

const on = (nodes: number): string => `On ${counted(nodes, 'node')}`;
/** "a", "a and b", "a, b and c". */
const listed = (names: readonly string[]): string => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);
const holdsLinks = (field: GlobalField): boolean => field.field_type === 'reference' || field.list_item_type === 'reference';
const settingWords = (setting: string): string => OVERRIDE_WORDS[setting as Override] ?? setting;

/** What still uses the old name, as the start of a sentence; null when nothing does. */
function stillUsing({ boards, vault_map: map }: Merge['old_name_used_by']): { who: string; many: boolean } | null {
  const names = boards.map((board) => `“${board.name}”`);
  const who = [...(names.length > 0 ? [`the board${names.length > 1 ? 's' : ''} ${listed(names)}`] : []), ...(map.length > 0 ? ['the vault map'] : [])].join(' and ');
  return who ? { who: who[0]!.toUpperCase() + who.slice(1), many: names.length + (map.length > 0 ? 1 : 0) > 1 } : null;
}

/** Said where a view's own column was used to rename or merge a field. */
export const ONLY_THIS_VIEW = 'Only this view changes by itself.';

function Preview({ merge, from: old, into: field, becomesLinks, inView }: { merge: Merge; from: string; into: GlobalField; becomesLinks: boolean; inView: boolean }) {
  const { uncoercible, differing, types } = merge;
  const from = `“${old}”`, into = `“${field.name}”`;
  const gain = types.filter((entry) => !entry.had_both).map((entry) => entry.type), both = types.filter((entry) => entry.had_both).map((entry) => entry.type);
  const using = stillUsing(merge.old_name_used_by);
  return <>
    {uncoercible.count > 0 && <>
      <p>{counted(uncoercible.count, 'node has', 'nodes have')} a value that doesn’t fit {into} ({kindWords({ type: field.field_type, reference_target: field.reference_target, list_item_type: field.list_item_type, enum_values: field.enum_values })}):</p>
      <Nodes nodes={uncoercible.nodes} total={uncoercible.count} note={(node) => valueText(node.from)} />
    </>}
    {differing.count > 0 && <>
      <p>{counted(differing.count, 'node has', 'nodes have')} a different value in each field. {differing.count === 1 ? 'It keeps' : 'They keep'} the one in {into}, and the one in {from} is removed:</p>
      <Nodes nodes={differing.nodes} total={differing.count} note={(node) => `keeps ${valueText(node.to)}, loses ${valueText(node.from)}`} />
    </>}
    <Lines>{[
      merge.affected_nodes === 0 && 'No node has a value in it.',
      merge.moved > 0 && `${on(merge.moved)} the value moves to ${into}.`,
      merge.joined > 0 && `${on(merge.joined)} both fields have values: ${into} gets those it doesn’t have yet.`,
      becomesLinks && merge.moved + merge.joined > 0 && `${into} holds links, so each value becomes a link.`,
    ]}</Lines>
    {merge.preview.length > 0 && <Nodes nodes={merge.preview} total={merge.moved + merge.joined} note={(node) => valueText(node.to)} />}
    <Lines>{[
      merge.already_there > 0 && `${on(merge.already_there)} ${into} has the same value already.`,
      merge.empty > 0 && `${on(merge.empty)} ${from} is empty.`,
      gain.length > 0 && `${listed(gain)} ${gain.length === 1 ? 'gets' : 'get'} ${into} in place of ${from}.`,
      merge.also_written > 0 && `${counted(merge.also_written, 'more node')} ${merge.also_written === 1 ? 'has' : 'have'} only ${into}. It becomes a field of ${merge.also_written === 1 ? 'its' : 'their'} type${holdsLinks(field) ? ', so each value becomes a link' : ''}.`,
      both.length > 0 && `${listed(both)} ${both.length === 1 ? 'keeps' : 'keep'} ${into} and ${both.length === 1 ? 'loses' : 'lose'} ${from}.`,
      ...types.filter((entry) => entry.dropped_settings.length > 0).map((entry) => `${entry.type}’s own settings for ${from} are lost: ${entry.dropped_settings.map(settingWords).join(', ')}.`),
      ...merge.stops_working.filter((entry) => entry.saved === 'rollup').map((entry) => `The figure “${entry.label ?? entry.name}” of ${entry.type} stops working, because it can’t be worked out from ${into}.`),
      merge.left_alone > 0 && `${counted(merge.left_alone, 'node')} that Remembrancer writes itself ${merge.left_alone === 1 ? 'keeps' : 'keep'} ${from}.`,
      using && `${using.who} ${using.many ? 'keep' : 'keeps'} the old name until you change it there.${inView ? ` ${ONLY_THIS_VIEW}` : ''}`,
    ]}</Lines>
  </>;
}

/** Moves one field's values into another field that is there already. `links` is true when the old field holds links itself. */
export function MergeField({ from, into, links = false, inView = false, onClose, onDone }: { from: string; into: string; links?: boolean; inView?: boolean; onClose: () => void; onDone?: () => void | (() => void) }) {
  /** How many values the merge removes: those the field can't hold, and those of nodes that keep another. */
  const [{ misfits, others }, setLost] = useState({ misfits: 0, others: 0 });
  const [drop, setDrop] = useState(false);
  const args = { old_name: from, new_name: into, merge: true };
  return (
    <Confirm title={`Merge ${from} into ${into}?`} action="Merge fields" danger={misfits + others > 0} ready={misfits === 0 || drop} said={`${from} merged into ${into}.`} onClose={onClose} onDone={onDone}
      look={async () => {
        const [{ data: merge }, { data: field }] = await Promise.all([engine.run<Merge>('rename-global-field', { ...args, dry_run: true }), engine.run<GlobalField>('describe-global-field', { name: into })]);
        setLost({ misfits: merge.uncoercible.count, others: merge.differing.count });
        return <Preview merge={merge} from={from} into={field} becomesLinks={!links && holdsLinks(field)} inView={inView} />;
      }}
      act={async () => (await engine.run<Changed>('rename-global-field', { ...args, dry_run: false, ...(drop ? { discard_uncoercible: true } : {}) })).data}>
      {misfits > 0 && <label className="wa-check"><input type="checkbox" checked={drop} onChange={(event) => setDrop(event.target.checked)} /><span>Remove the {misfits === 1 ? 'value that doesn’t' : `${count(misfits)} values that don’t`} fit</span></label>}
      <p className="wa-dim">The field “{from}” is gone afterwards. You can undo this.</p>
    </Confirm>
  );
}

/** Picks the field another one goes into: `own` are the type's own fields, listed first. */
export function MergeInto({ field, own = [], links, inView, onClose, onDone }: { field: string; own?: readonly string[]; links?: boolean; inView?: boolean; onClose: () => void; onDone?: (into: string) => void | (() => void) }) {
  const [into, setInto] = useState('');
  const [sure, setSure] = useState(false);
  const read = useFieldNames();
  if (sure) return <MergeField from={field} into={into} links={links} inView={inView} onClose={onClose} onDone={() => onDone?.(into)} />;
  const others = (read.data ?? []).map((entry) => entry.name).filter((name) => name !== field && !own.includes(name) && usedFor(name) === null);
  return (
    <Dialog title={`Merge ${field} into another field`} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); if (into) setSure(true); }}>
        <p>Each node’s value in “{field}” moves to the field you pick.</p>
        {read.error ? <Trouble retry={read.reload}>{read.error}</Trouble> : !read.data ? <Loading /> : (
          <label><span>Merge into</span><Pick label="Merge into" value={into} onChange={setInto} placeholder="Pick a field"
            options={own.length > 0 ? [...byName(own).map((one) => ({ ...one, group: 'Fields of this type' })), ...byName(others).map((one) => ({ ...one, group: 'Other fields' }))] : byName(others)} /></label>
        )}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={!into}>Next</Button></div>
      </form>
    </Dialog>
  );
}
