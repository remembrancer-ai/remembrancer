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
  const starts = (note: NodeRow): number => ((note.title ?? '').toLowerCase().startsWith(wanted.toLowerCase()) ? 0 : 1);
  return found.sort((a, b) => starts(a) - starts(b) || (a.title ?? '').length - (b.title ?? '').length).slice(0, limit);
}

/** What to write between `[[` and `]]` for each: the title, or the path when two found notes share one. */
export const linkNames = (notes: readonly NodeRow[]): string[] =>
  notes.map((note) => (note.title && notes.filter((other) => other.title === note.title).length === 1 ? note.title : note.file_path.replace(/\.md$/, '')));
