import { entityKinds, type VaultSettings } from '@vault/settings-registry';
import type { NoteKind } from '@vault/viz-ui';

/** The notes build-dossier takes, by the same rule (Curator `resolveDossierSubject`): one of the vault map's
 *  entity kinds but its project kind, and never a wiki page or a project (a project's dossier is its
 *  project wiki). Its dry run still decides, and words a refusal (the owner's own note, say). */
export function offersDossier(types: readonly string[], vault: VaultSettings): boolean {
  if (vault.wikiType !== null && types.includes(vault.wikiType)) return false;
  if (vault.projectType !== null && types.includes(vault.projectType)) return false;
  return entityKinds(vault).filter((kind) => kind !== vault.projectType).some((kind) => types.includes(kind));
}

/** The note's kind for the wiki panel (#554), when it can have a dossier: a person, a company, or another
 *  of the vault map's entity kinds, named by its type ("Vendor"). Null for a note that can't have one. */
export function dossierKindOf(types: readonly string[], vault: VaultSettings): NoteKind | null {
  if (!offersDossier(types, vault)) return null;
  if (vault.personType !== null && types.includes(vault.personType)) return { kind: 'person', label: 'Person' };
  if (vault.companyType !== null && types.includes(vault.companyType)) return { kind: 'company', label: 'Company' };
  const kind = entityKinds(vault).find((k) => k !== vault.projectType && types.includes(k)) ?? 'note';
  const words = kind.replace(/[-_]+/g, ' ').trim();
  return { kind: 'other', label: words.charAt(0).toUpperCase() + words.slice(1) };
}
