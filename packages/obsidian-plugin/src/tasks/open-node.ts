import type { App, TFile } from 'obsidian';
import type { EditableField } from '@vault/client-core/fields';
import { guessedLinks, type NoteCandidate } from '@vault/client-core/form';
import { noteTypes } from '../engine/type-key.js';
import { candidateOf } from './candidates.js';

/** The note each link field probably links to, by field. */
export type Guesses = Readonly<Record<string, NoteCandidate>>;

/**
 * What the link fields of a note of `types` probably say, from the note that is open (#1060), as
 * Obsidian has it. Each guess is the note the open one's link leads to, under a link that names it
 * from any folder: `[[./Alpha]]`, or a name two notes have, could lead elsewhere from the new note.
 * None for a link to nothing, or to `self`, the note being edited.
 */
export function guessesFrom(app: App, open: TFile | null, typeKey: string, fields: readonly EditableField[], types: readonly string[], self: TFile | null = null): Guesses {
  if (open === null || open.extension.toLowerCase() !== 'md') return {};
  const frontmatter = (app.metadataCache.getFileCache(open)?.frontmatter ?? {}) as Record<string, unknown>;
  const links = guessedLinks(fields, types, { link: candidateOf(app, open).link, types: noteTypes(frontmatter[typeKey]), fields: frontmatter });
  return Object.fromEntries(Object.entries(links).flatMap(([field, link]) => {
    const path = String(link).replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0]!.trim();
    const file = path === '' ? null : app.metadataCache.getFirstLinkpathDest(path, open.path);
    return file === null || file.path === self?.path ? [] : [[field, candidateOf(app, file)]];
  }));
}

/** The guesses as what a new note's fields start with. */
export const guessedValues = (guesses: Guesses): Record<string, string> =>
  Object.fromEntries(Object.entries(guesses).map(([field, { link }]) => [field, link]));
