// src/pipeline/relationships.ts
//
// Derive relationships from the final validated state.
// Relationships are derived in Stage 6, not carried in ProposedMutation.

import type Database from 'better-sqlite3';
import type { GlobalFieldDefinition } from '../validation/types.js';
import type { ReferenceContext } from '../resolver/relationship-policy.js';
import { BODY_LINK_CONTEXT_LENGTH, extractBodyWikiLinks } from '../parser/wiki-links.js';
import { linksInWritten, renderedRawText } from '../parser/raw-field-texts.js';


/**
 * The link targets of a field as its file shows it: from its raw text, read as the renderer
 * writes it, or else from the value, where a caller wrote the brackets themselves. Each text
 * is read on its own, at any depth, so a link in a list item or inside a map is found, and a
 * target holding a quote is not read through JSON's escapes (#667).
 */
function fieldLinkTargets(value: unknown, raw: string | undefined): string[] {
  return linksInWritten(raw === undefined ? value : renderedRawText(raw, value)).map(link => link.target);
}

export interface DerivedRelationship {
  target: string;
  rel_type: string;
  context: string;
}

export interface ContextualRelationship extends DerivedRelationship {
  referenceContext: ReferenceContext;
}

/** A link in a node's body: what it names, and the start of the paragraph around it. */
export type BodyLink = Pick<DerivedRelationship, 'target' | 'context'>;

/**
 * The links of a node's stored body as they were read from it when it was stored, for a write that
 * leaves the body as it is (#1073): reading a long text again is most of what such a write takes.
 * Undefined, so that the body is read, when a row under the same name doesn't hold a paragraph with a
 * link: the indexer files a link from the frontmatter there when the node doesn't store its value.
 */
export function storedBodyLinks(db: Database.Database, nodeId: string): BodyLink[] | undefined {
  const links = db.prepare("SELECT target, context FROM relationships WHERE source_id = ? AND rel_type = 'wiki-link' ORDER BY id")
    .all(nodeId) as Array<{ target: string; context: string | null }>;
  const fromBody = (link: { context: string | null }): link is BodyLink =>
    link.context !== null && (link.context.includes('[[') || link.context.length === BODY_LINK_CONTEXT_LENGTH);
  return links.every(fromBody) ? links : undefined;
}

/**
 * Derive relationships from final field values and body wiki-links.
 */
export function deriveRelationships(
  fields: Record<string, unknown>,
  body: string,
  globalFields: Map<string, GlobalFieldDefinition>,
  rawValues: Record<string, string>,
): DerivedRelationship[] {
  return deriveReferenceContexts(fields, body, globalFields, rawValues, false)
    .map(({ target, rel_type, context }) => ({ target, rel_type, context }));
}

export function deriveReferenceContexts(
  fields: Record<string, unknown>,
  body: string,
  globalFields: Map<string, GlobalFieldDefinition>,
  rawValues: Record<string, string>,
  includeDefinedNonReferenceLinks = true,
  /** The body's links where the caller knows them (`storedBodyLinks`); read from the body otherwise. */
  knownBodyLinks?: readonly BodyLink[],
): readonly ContextualRelationship[] {
  const rels: ContextualRelationship[] = [];
  const seen = new Set<string>();

  function addRel(target: string, relType: string, context: string, referenceContext: ReferenceContext): void {
    const key = `${target}|${relType}`;
    if (seen.has(key)) return;
    seen.add(key);
    rels.push({ target, rel_type: relType, context, referenceContext });
  }

  // Frontmatter reference fields
  for (const [fieldName, value] of Object.entries(fields)) {
    if (value === null || value === undefined) continue;

    const gf = globalFields.get(fieldName);
    if (gf) {
      if (gf.field_type === 'reference' && typeof value === 'string') {
        addRel(value, fieldName, fieldName, { origin: 'field', field: fieldName, requiredType: gf.reference_target });
      } else if (gf.field_type === 'list' && gf.list_item_type === 'reference' && Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string') {
            addRel(item, fieldName, fieldName, { origin: 'field', field: fieldName, requiredType: gf.reference_target });
          }
        }
      } else if (includeDefinedNonReferenceLinks) {
        // A defined non-reference field can still contain explicit wiki-links.
        // They remain unconstrained references, with frontmatter origin.
        const raw = Object.hasOwn(rawValues, fieldName) ? rawValues[fieldName] : undefined;
        for (const target of fieldLinkTargets(value, raw)) {
          addRel(target, fieldName, fieldName, { origin: 'orphan', field: fieldName, requiredType: null });
        }
      }
    }

    // Orphan fields — extract wiki-links from raw text or from the value itself
    if (!gf) {
      // Prefer value_raw_text if available (watcher path)
      const raw = Object.hasOwn(rawValues, fieldName) ? rawValues[fieldName] : undefined;
      for (const target of fieldLinkTargets(value, raw)) {
        addRel(target, fieldName, fieldName, { origin: 'orphan', field: fieldName, requiredType: null });
      }
    }
  }

  // Body wiki-links (an empty body has none; parsing one still costs a Markdown parse)
  const bodyLinks = knownBodyLinks ?? (body === '' ? [] : extractBodyWikiLinks(body));
  for (const link of bodyLinks) {
    addRel(link.target, 'wiki-link', link.context, { origin: 'body', field: null, requiredType: null });
  }

  return rels;
}
