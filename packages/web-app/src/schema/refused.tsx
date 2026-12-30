import type { ReactNode } from 'react';
import { count, counted } from '../lib/format.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Pick } from '../ui/pick.js';
import { namedValueText, refusals, refusalWords, schemaTrouble, withField, type FieldType, type NamedValue, type Refusal } from './schema.js';

/** The nodes behind a refusal, to open: the first few by name, the rest as a table. */
function NodesOf({ refusal, type }: { refusal: Refusal; type?: string | undefined }) {
  const named = refusal.sample_nodes ?? [];
  const more = refusal.count - named.length;
  if (named.length === 0) return null;
  // One filter looks for texts only.
  const among = refusal.invalid_values?.every((entry) => !entry.stored_as) ? refusal.invalid_values.map((entry) => entry.value) : undefined;
  return (
    <span>{named.map((node, i) => <span key={node.id}>{i > 0 && ', '}<Link className="wa-link" to={noteHref({ nodeId: node.id })}>{node.title}</Link></span>)}
      {more > 0 && <> and <Link className="wa-link" to={withField(refusal.field, { ...(type ? { of: type } : {}), ...(among ? { among } : {}) })}>{count(more)} more</Link></>}</span>
  );
}

/** Why a change to a type or a field was refused, in words, with links to the nodes in the way. */
export function Refused({ error, type, field }: { error: unknown; type?: string; field?: { name: string; field_type: FieldType } }) {
  const found = refusals(error);
  if (found.length === 0) return <>{schemaTrouble(error)}</>;
  return <span className="wa-refused">{found.map((refusal) => <span key={`${refusal.reason}:${refusal.field}`}><span>{refusalWords(refusal, field)}</span><NodesOf refusal={refusal} type={type} /></span>)}</span>;
}

/** The choices one of a type's fields has, and whether a value can be added to them from here. */
export interface Choices { choices: string[]; canAdd: boolean }
export interface ValueFix { field: string; value: string; action: 'add_choice' | 'change' | 'clear'; to?: string }
type Picks = Readonly<Record<string, string>>;
const keyOf = (field: string, value: string): string => `${field}\n${value}`;

/** What can be done with a value that isn't a choice. A list, or nothing but blanks, can't become one. */
function waysOut(refusal: Refusal, entry: NamedValue, { choices, canAdd }: Choices, picks: Picks): Array<{ pick: string; words: string }> {
  // A value that becomes a choice can take in another spelling of it.
  const { value } = entry;
  const added = (refusal.invalid_values ?? []).filter((other) => other.value !== value && picked(refusal, other, picks, canAdd) === 'add').map((other) => other.value);
  return [
    ...(canAdd && mayBeChoice(entry) ? [{ pick: 'add', words: `Add “${value}” to the choices` }] : []),
    ...[...choices, ...added].map((choice) => ({ pick: `to:${choice}`, words: `Change it to “${choice}”` })),
    { pick: 'clear', words: 'Leave the field empty' },
  ];
}
const mayBeChoice = ({ value, stored_as }: NamedValue): boolean => value.trim() !== '' && stored_as !== 'list' && stored_as !== 'object';
/** Nodes of a type with one value: a list is found by its first item. No filter finds an object, or a number and its text together. */
function nodesWith(field: string, type: string, { value, stored_as }: NamedValue): string {
  if (!stored_as) return withField(field, { of: type, is: { value } });
  const stored = stored_as === 'mixed' ? undefined : JSON.parse(value) as unknown;
  if (Array.isArray(stored)) return withField(field, { of: type, ...(stored.length > 0 ? { is: { value: stored[0], item: true } } : {}) });
  return withField(field, { of: type, ...(typeof stored === 'number' || typeof stored === 'boolean' ? { is: { value: stored } } : {}) });
}
/** Adding it is what happens unless something else is picked: it changes no node. */
const picked = (refusal: Refusal, entry: NamedValue, picks: Picks, canAdd: boolean): string => picks[keyOf(refusal.field, entry.value)] ?? (canAdd && mayBeChoice(entry) ? 'add' : '');

/** The picks as the Engine takes them, or null while a value has none. */
export function valueFixes(refused: readonly Refusal[], choices: ReadonlyMap<string, Choices>, picks: Picks): ValueFix[] | null {
  const fixes = refused.flatMap((refusal) => (refusal.invalid_values ?? []).map((entry): ValueFix | null => {
    const { field } = refusal, { value } = entry, of = choices.get(field)!;
    const pick = picked(refusal, entry, picks, of.canAdd);
    if (!waysOut(refusal, entry, of, picks).some((way) => way.pick === pick)) return null;
    if (pick === 'add') return { field, value, action: 'add_choice' };
    return pick === 'clear' ? { field, value, action: 'clear' } : { field, value, action: 'change', to: pick.slice(3) };
  }));
  return fixes.includes(null) ? null : fixes as ValueFix[];
}

/** Each value that isn't a choice, with the nodes that have it and what to do about it. */
export function FixValues({ refused, choices, picks, type, onPick, children }: {
  refused: readonly Refusal[]; choices: ReadonlyMap<string, Choices>; picks: Picks; type: string; onPick: (picks: Picks) => void; children?: ReactNode;
}) {
  return (
    <>{refused.map((refusal) => {
      const { field } = refusal, of = choices.get(field)!;
      const only = refusal.count === 1 ? refusal.sample_nodes?.[0] : undefined;
      return (
        <div key={field} className="wa-field">
          <p>{refusalWords({ ...refusal, invalid_values: [] })}</p>
          <table className="wa-table wa-fixes"><thead><tr><th>Value</th><th className="is-num">Nodes</th><th>What to do</th></tr></thead><tbody>
            {(refusal.invalid_values ?? []).map((entry) => {
              const { value, count: nodes } = entry;
              const ways = waysOut(refusal, entry, of, picks);
              const pick = picked(refusal, entry, picks, of.canAdd);
              const said = namedValueText(entry);
              const chosen = ways.some((way) => way.pick === pick) ? pick : '';
              return (
                <tr key={value}>
                  <td>{said}</td>
                  <td className="is-num"><Link className="wa-link" title={only?.title} aria-label={only?.title ?? `${counted(nodes, 'node')} with ${said}`} to={only ? noteHref({ nodeId: only.id }) : nodesWith(field, type, entry)}>{count(nodes)}</Link></td>
                  <td><Pick label={`What to do with “${said}”`} value={chosen} onChange={(pick) => onPick({ ...picks, [keyOf(field, value)]: pick })} placeholder="Pick one" options={ways.map((way) => ({ value: way.pick, label: way.words }))} /></td>
                </tr>
              );
            })}
          </tbody></table>
        </div>
      );
    })}{children}</>
  );
}
