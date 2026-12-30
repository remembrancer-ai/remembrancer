import type { RefCandidate } from '@vault/query-core';
import { editableFields, fieldLabel, readTypesNamed, type EditableField } from '@vault/client-core/fields';
import { guessedLinks, type OpenNode } from '@vault/client-core/form';
import { chips } from '../lib/chips.js';
import { useCurrentNote, type CurrentNote } from '../lib/current-note.js';
import { useRead } from '../lib/data.js';
import { usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import type { NodeRow } from '../lib/types.js';
import { linkNameOf } from './find.js';

/** What the link fields of a node probably say, from the node that is open (#1060): the rule is `guessedLinks`. */

/** The node that is open: the one on screen, or for a link to nothing yet the one it was in. None on any other page. */
export function useOpenNode(): CurrentNote | null {
  const { parts, query } = usePlace();
  const note = useCurrentNote();
  if (parts[0] !== 'note' || note === null) return null;
  return parts[1] === undefined ? (query.has('title') ? note : null) : parts[1] === note.id ? note : null;
}

/** What it says that a guess is made from. */
export async function readOpen({ id, title, path }: CurrentNote): Promise<OpenNode | null> {
  const [{ data }, name] = await Promise.all([
    engine.run<{ nodes: NodeRow[] }>('query-nodes', { node_ids: [id], select: ['id', 'types'], include_fields: ['*'], limit: 1 }),
    linkNameOf({ node_id: id, title, file_path: path }),
  ]);
  const node = data.nodes[0];
  return node ? { link: `[[${name}]]`, types: node.types, fields: node.fields ?? {} } : null;
}

/** A link field with its guess. */
export interface GuessedField { field: EditableField; label: string; many: boolean; link: string }

async function guessesFor(types: readonly string[], note: CurrentNote): Promise<GuessedField[]> {
  const [defined, open] = await Promise.all([readTypesNamed(engine.call, types), readOpen(note)]);
  const fields = editableFields(types, { types: new Map(defined.map((type) => [type.name, type])), ...chips.fixed() }) ?? [];
  const links = guessedLinks(fields, types, open);
  return fields.flatMap((field) => (typeof links[field.name] === 'string' ? [{ field, label: fieldLabel(field), many: field.type === 'list', link: links[field.name] as string }] : []));
}

/** The guesses for a new node of this type; none until they are read, and none that can't be. */
export function useGuesses(type: string | null): readonly GuessedField[] {
  const open = useOpenNode();
  const read = useRead(type && open ? `guesses:${type}:${open.id}` : null, async () => ({ data: await guessesFor([type!], open!), warnings: [] }), { quiet: true });
  return read.data ?? NONE;
}
const NONE: readonly GuessedField[] = [];

/** The node each link field of `node` most likely links to: to be offered first, as it is there already. */
export function useOffers(node: { id: string; types: readonly string[] } | undefined): Readonly<Record<string, RefCandidate>> {
  const open = useOpenNode();
  const read = useRead(node && open && open.id !== node.id ? `offers:${node.id}:${node.types.join()}:${open.id}` : null, async () => {
    const guesses = await guessesFor(node!.types, open!);
    const names = guesses.map(({ link }) => link.replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0]!.trim());
    if (names.length === 0) return { data: {}, warnings: [] };
    const { data } = await engine.run<{ nodes: NodeRow[]; link_targets?: Array<{ link: string; node_id: string | null }> }>('query-nodes', { links: [...new Set(names)], select: ['id', 'title', 'types'], limit: names.length });
    return { data: Object.fromEntries(guesses.flatMap(({ field }, i) => {
      const id = data.link_targets?.find(({ link }) => link === names[i])?.node_id, found = data.nodes.find((row) => row.id === id);
      return found?.title && found.id !== node!.id ? [[field.name, { id: found.id, title: found.title, types: found.types }]] : [];
    })), warnings: [] };
  }, { quiet: true });
  return read.data ?? NOTHING;
}
const NOTHING: Readonly<Record<string, RefCandidate>> = {};
