import { ago, counted, noteTitle } from './format.js';
import type { UndoOperation } from './types.js';

/** What a change did, then the word that joins it to what it was done to. */
interface Change { did: string; to?: string; name?: string }

const nodes = (n: string | number): string => counted(Number(n), 'node');

/** A single-node update's shorthand ("title, 2 fields, append_body") as what was done. */
function edited(parts: string): Pick<Change, 'did' | 'to'> {
  const fields = /^(\d+) fields?$/.exec(parts)?.[1];
  if (fields) return { did: fields === '1' ? 'Changed a field' : `Changed ${fields} fields`, to: 'of' };
  if (parts === 'title') return { did: 'Renamed' };
  if (parts === 'directory') return { did: 'Moved' };
  if (parts === 'append_body') return { did: 'Added text', to: 'to' };
  if (/^((add_|remove_)?types(, )?)+$/.test(parts)) return { did: 'Changed the type', to: 'of' };
  return { did: 'Edited' };
}

const DID: Record<string, string> = { create: 'created', update: 'edited', delete: 'deleted' };

/** The Engine's undo entry in words: `update-node: 1 field on 'Bean stew'` → "Changed a field of Bean stew". `whoMade`
 *  says who did it. */
export function changeOf({ description, source_tool: tool }: Pick<UndoOperation, 'description' | 'source_tool'>): Change {
  const rest = (description.startsWith(`${tool}:`) ? description.slice(tool.length + 1) : description).trim();
  const quoted = /'(.*)'$/s.exec(rest)?.[1];
  const named = (did: string, to?: string): Change => ({ did, ...(to ? { to } : {}), name: quoted ?? rest });
  switch (tool) {
    case 'create-node': return named('Created');
    case 'delete-node': return named('Deleted');
    case 'update-node': {
      const many = /^update-node query: updating (\d+) node/.exec(rest);
      if (many) return { did: `Edited ${nodes(many[1]!)}` };
      const session = /^edit session: (.*)$/s.exec(rest);
      if (session) return { did: 'Edited', name: session[1]! };
      const link = /^reference_edit: (add|remove) (.*)$/s.exec(rest);
      if (link) return { did: link[1] === 'add' ? 'Added a link' : 'Removed a link', to: 'in the field', name: link[2]! };
      const one = /^(.*?) on '(.*)'$/s.exec(rest);
      return one ? { ...edited(one[1]!), name: one[2]! } : named('Edited');
    }
    case 'batch-mutate': {
      const kinds = [...rest.matchAll(/(\d+) (create|update|delete)/g)].map(([, n, op]) => `${DID[op!]!} ${nodes(n!)}`).join(', ');
      return { did: kinds ? kinds[0]!.toUpperCase() + kinds.slice(1) : 'Edited several nodes' };
    }
    case 'merge-nodes': return named(`Merged ${nodes(/^\d+/.exec(rest)?.[0] ?? 1)}`, 'into');
    case 'wiki-write': return named('Wrote the wiki page');
    case 'wiki-reconcile': return { did: 'Updated the wiki', to: 'about', name: rest.replace(/ \(\d+ page operations\)$/, '') };
    case 'create-schema': return named('Added the type');
    case 'update-schema': return { did: 'Changed the type', name: rest.replace(/ \([+~\-/\d]+ claims\)$/, '') };
    case 'delete-schema': return named('Deleted the type');
    case 'create-global-field': return named('Added the field');
    case 'update-global-field': return named('Changed the field');
    case 'delete-global-field': return named('Deleted the field');
    case 'rename-global-field': {
      const [from, to] = rest.split(' -> ');
      const merged = to === undefined ? /^(.*) merged into (.*)$/s.exec(rest) : null;
      return merged ? { did: `Merged the field ${merged[1]!}`, to: 'into', name: merged[2]! } : { did: `Renamed the field ${from!}`, to: 'to', name: to ?? '' };
    }
    case 'recover-dates': return { did: 'Filled in missing dates' };
    case 'materialize-transcript': return named('Created a node', 'from the recording');
    case 'archive-source': {
      // A purge deletes the file instead of moving it to the archive.
      const did = rest.endsWith(' (purge)') ? 'Deleted' : 'Archived';
      return rest.startsWith('archive-source sweep') ? { did: `${did} old recordings` } : { did: `${did} the recording`, name: noteTitle(rest.replace(/ \(purge\)$/, '')) };
    }
    case 'refresh-model-pricing': return { did: `Updated the prices of ${counted(Number(/^\d+/.exec(rest)?.[0] ?? 1), 'model')}` };
    default: return { did: rest };
  }
}

/** The change as plain text. `on` is the page it is shown on, whose own name goes without saying. */
export function changeText(operation: Pick<UndoOperation, 'description' | 'source_tool'>, on?: string | null): string {
  const { did, to, name } = changeOf(operation);
  return !name || name === on ? did : [did, to, name].filter(Boolean).join(' ');
}

/** The change as a line of a list, with what was changed standing out. */
export function ChangeLine({ operation }: { operation: UndoOperation }) {
  const { did, to, name } = changeOf(operation);
  return name ? <>{did}{to ? ` ${to}` : ''} <b>{name}</b></> : <>{did}</>;
}

/** Who made a change, in words, or null where the Engine did not keep it (its own work, and changes from before
 *  it did). The web app and the Obsidian plugin write what the owner does in them; a chat in either has its own name. */
export function whoMade({ made_by: by }: Pick<UndoOperation, 'made_by'>): string | null {
  switch (by) {
    case undefined: case null: return null;
    case 'web app': return 'You';
    case 'Obsidian': return 'You, in Obsidian';
    case 'web app chat': return 'Chat';
    case 'Obsidian chat': return 'Chat in Obsidian';
    // Another program that signed in: `client 1a2b3c4d "Claude"`.
    default: return /^client \S+ "(.+)"$/.exec(by)?.[1] ?? `${by[0]!.toUpperCase()}${by.slice(1)}`;
  }
}

/** When it was, and who made it where that is known: "Chat · 2 h ago". */
export const byAndWhen = (operation: UndoOperation): string => [whoMade(operation), ago(operation.timestamp)].filter(Boolean).join(' · ');

/** The Curator's own log of its work, a node of its own each month. */
export const isJournal = (operation: UndoOperation): boolean => /^Curator Journal — \d{4}-\d{2}$/.test(changeOf(operation).name ?? '');
