import type { NoteCandidate } from '@vault/client-core/form';
import { engine } from '../lib/server.js';
import type { NodeRow } from '../lib/types.js';

export interface FindOptions {
  limit?: number;
  /** Only notes of one of these kinds. */
  kinds?: readonly string[];
  only?: (note: NodeRow) => boolean;
}

const PAGE = 200;

/** Notes whose name holds the text, the shortest names first; the most recently edited for no text. */
export async function findNotes(text: string, { limit = 8, kinds, only = () => true }: FindOptions = {}): Promise<NodeRow[]> {
  const wanted = text.trim();
  // `types` asks for notes that have every kind named, so one of several is a group of its own.
  const ofKind = !kinds ? {} : kinds.length === 1 ? { types: kinds } : { where: { any: kinds.slice(0, 8).map((kind) => ({ types: [kind] })) } };
  const { data } = await engine.run<{ nodes: NodeRow[] }>('query-nodes', {
    ...ofKind, select: ['id', 'title', 'file_path', 'types'], limit: PAGE, ...(wanted === '' ? { sort_by: 'file_mtime', sort_order: 'desc' } : { title_contains: wanted }),
  });
  const found = data.nodes.filter(only);
  if (wanted === '') return found.slice(0, limit);
  const first = byName(wanted);
  return found.sort((a, b) => first(a.title ?? '', b.title ?? '')).slice(0, limit);
}

const holds = (name: string, wanted: string): boolean => name.toLowerCase().includes(wanted.toLowerCase());

/** Names that start with the text come first, and then the shortest. */
function byName(wanted: string): (a: string, b: string) => number {
  const starts = (name: string): number => (name.toLowerCase().startsWith(wanted.toLowerCase()) ? 0 : 1);
  return (a, b) => starts(a) - starts(b) || a.length - b.length;
}

const pathOf = (note: NodeRow): string => note.file_path.replace(/\.md$/, '');

/** What to write between `[[` and `]]` for each: the title, or the path when two found notes share one. */
export const linkNames = (notes: readonly NodeRow[]): string[] =>
  notes.map((note) => (note.title && notes.filter((other) => other.title === note.title).length === 1 ? note.title : pathOf(note)));

/** A node to offer after `[[`. */
export interface LinkChoice {
  /** The name that leads to it, as a link has it. */
  to: string;
  /** Its other name, where that is the one that was typed: the link then shows it. */
  as?: string;
}

/** The fields Obsidian keeps a node's other names in. */
const OTHER_NAMES = ['aliases', 'alias'];

/** A node, and the other name it was found by where its title doesn't hold the text. */
export type NamedRow = NodeRow & { as?: string };

/** Nodes whose title or other name holds the text, each of them once; the most recently edited for no text. */
export async function findByAnyName(text: string, limit = 12): Promise<NamedRow[]> {
  const wanted = text.trim();
  const [titled, others] = await Promise.all([findNotes(text, { limit }), wanted === '' ? [] : findOtherNames(wanted).catch(() => [])]);
  if (others.length === 0) return titled;
  const first = byName(wanted), nameOf = (note: NamedRow): string => note.as ?? note.title ?? '';
  const byOther = others.filter(({ note }, i) => !holds(note.title ?? '', wanted) && others.findIndex((other) => other.note.id === note.id) === i);
  return [...titled, ...byOther.map(({ note, as }): NamedRow => ({ ...note, as }))].sort((a, b) => first(nameOf(a), nameOf(b))).slice(0, limit);
}

/** Nodes to link to whose title or other name holds the text. One with more than one such name is offered for each, as in Obsidian. */
export async function findLinks(text: string, limit = 12): Promise<LinkChoice[]> {
  const wanted = text.trim();
  const [titled, others] = await Promise.all([findNotes(text, { limit }), wanted === '' ? [] : findOtherNames(wanted).catch(() => [])]);
  const names = linkNames(titled), first = byName(wanted);
  const found = [...titled.map((note, i) => ({ note, name: note.title ?? '', to: names[i]!, as: undefined })), ...others.map(({ note, as }) => ({ note, name: as, to: null, as }))];
  if (wanted !== '') found.sort((a, b) => first(a.name, b.name));
  const shown = found.slice(0, limit);
  const leads = await titlesLeadTo(shown.flatMap(({ note, to }) => (to === null && note.title ? [note.title] : []))).catch(() => new Map<string, string | null>());
  return shown.map(({ note, to, as }) => ({ to: to ?? (note.title && leads.get(note.title) === note.id ? note.title : pathOf(note)), ...(as === undefined ? {} : { as }) }));
}

/** Every other name that holds the text, the best first. */
async function findOtherNames(wanted: string): Promise<Array<{ note: NodeRow; as: string }>> {
  const { data } = await engine.run<{ nodes: NodeRow[] }>('query-nodes', {
    where: { any: OTHER_NAMES.map((field) => ({ fields: { [field]: { contains: wanted } } })) },
    select: ['id', 'title', 'file_path', 'types'], include_fields: OTHER_NAMES, limit: PAGE,
  });
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase(), first = byName(wanted);
  return data.nodes.flatMap((note) => {
    const names = OTHER_NAMES.flatMap((field) => note.fields?.[field] ?? []).filter((name) => typeof name === 'string' || typeof name === 'number').map(String);
    // The Engine looks through the list as one text, so which of the names has it is told here.
    return names.filter((name, i) => holds(name, wanted) && !same(name, note.title ?? '') && names.findIndex((one) => same(one, name)) === i).map((as) => ({ note, as }));
  }).sort((a, b) => first(a.as, b.as));
}

/** The node each title leads to: of two with one title a link opens only one, and a search by another name may find the other. */
async function titlesLeadTo(titles: readonly string[]): Promise<Map<string, string | null>> {
  if (titles.length === 0) return new Map();
  const { data } = await engine.run<{ link_targets?: Array<{ link: string; node_id: string | null }> }>('query-nodes', { links: [...new Set(titles)], select: ['id'], limit: 1 });
  return new Map((data.link_targets ?? []).map(({ link, node_id }) => [link, node_id]));
}

/** Nodes for a link field: those of the type it links to first, and the rest once something is typed. */
export async function findFor(target: string | null, text: string): Promise<NoteCandidate[]> {
  const ofType = target === null ? [] : await findNotes(text, { limit: 12, kinds: [target] });
  const others = target !== null && text.trim() === '' ? [] : await findNotes(text, { limit: 12 });
  const found = [...ofType, ...others.filter((note) => !ofType.some(({ id }) => id === note.id))].slice(0, 12), names = linkNames(found);
  return found.map((note, i) => ({ link: `[[${names[i]!}]]`, label: note.title ?? note.file_path, folder: note.file_path.split('/').slice(0, -1).join('/') }));
}

/** What a link to this node says: its title, or its path when the title leads to another node. */
export async function linkNameOf(node: { node_id: string; title: string; file_path: string }): Promise<string> {
  const { data } = await engine.run<{ link_targets?: Array<{ node_id: string | null }> }>('query-nodes', { links: [node.title], select: ['id'], limit: 1 }).catch(() => ({ data: { link_targets: [] } }));
  return data.link_targets?.[0]?.node_id === node.node_id ? node.title : node.file_path.replace(/\.md$/, '');
}
