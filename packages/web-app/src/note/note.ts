import type { CurrentNode } from '@vault/query-core';
import { useTool, type Read } from '../lib/data.js';
import { engine } from '../lib/server.js';

/** One end of a link, as get-node lists it: outgoing links have a target, incoming ones a source. */
export interface LinkEnd {
  target_id?: string | null; target_title?: string | null;
  source_id?: string | null; source_title?: string | null;
  context?: string | null;
}

/** A memory that bears on a note (get-node include_memories). */
export interface NoteMemory {
  id: number; content: string; category: string | null; created_at: string;
  valid_at?: string | null; invalid_at?: string | null;
  evidence_kind?: string | null; evidence_node_id?: string | null; evidence_title?: string | null; via?: string;
}

/** get-node, with the parts @vault/query-core's CurrentNode leaves out. */
export interface FullNote extends CurrentNode {
  relationships: { outgoing: Record<string, LinkEnd[]>; incoming: Record<string, LinkEnd[]> };
  link_counts?: { incoming: number; outgoing: number; unresolved: number };
  memories?: NoteMemory[];
  memory_stats?: { returned: number; considered: number; truncated: boolean };
}

export type NoteTarget = { node_id: string } | { title: string } | { file_path: string };

export function useNote(target: NoteTarget | null): Read<FullNote> {
  return useTool<FullNote>(engine, 'get-node', target && { ...target, include_embeds: false, include_memories: true });
}
