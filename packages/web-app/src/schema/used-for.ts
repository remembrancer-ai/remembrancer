/** Marks a transcript the Engine made a node of, and what it writes there under names that others use too. */
export const TRANSCRIPT = 'extractor_id';
export const ON_TRANSCRIPTS = ['source_deleted', 'content_hash', 'captured_at', 'media_type', 'source'];
/** Marks the nodes Remembrancer writes itself, such as the Curator's journal. */
export const OWN_NODE = 'vault_engine_projection';

/** What Remembrancer itself uses a field for, so it isn't offered for removal; null for a field of the owner's. `beside` are the other fields listed with it. */
export function usedFor(field: string, beside: readonly string[] = []): string | null {
  if (field === OWN_NODE) return 'Marks the nodes Remembrancer writes itself, such as the journal.';
  if (field.startsWith('wiki_')) return 'Remembrancer keeps track of its wiki pages with it.';
  if (field === 'dossier') return 'Says that the dossier of this node is kept up to date.';
  if (field === 'dossier_web' || field === 'dossier_web_detail') return 'Says whether the dossier of this node also looks on the web.';
  if (field === TRANSCRIPT || (ON_TRANSCRIPTS.includes(field) && beside.includes(TRANSCRIPT))) return 'Says where Remembrancer got a transcript from.';
  return null;
}
