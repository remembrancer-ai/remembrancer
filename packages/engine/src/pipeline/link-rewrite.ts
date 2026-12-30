// src/pipeline/link-rewrite.ts
//
// What a change to one node may write into the nodes that link to it: a rename or a move (#1009),
// a merge, and a transcript made into a node (#1027).
//
// Such a write changes the node's links and nothing else, so a problem the node already had (a
// required field left empty, a value its field no longer allows) is no reason to refuse it: the
// change didn't cause it. Only a problem the new link itself would cause is.

import type Database from 'better-sqlite3';
import { overlayExplicitNullFields, readExplicitNullFields } from '../fields/explicit-null.js';
import { createFieldMap } from '../fields/field-map.js';
import { typeKey } from '../parser/type-key.js';
import { validateProposedState, type ValidateOptions } from '../validation/validate.js';
import type { ValidationIssue, ValidationResult } from '../validation/types.js';
import { blockingErrors } from './errors.js';
import { loadNodeState } from './node-state.js';
import { loadSchemaContext, type SchemaContext } from './schema-context.js';
import { PipelineError } from './types.js';

export interface LinkRewriteIssues {
  /** Problems the node had before its links were rewritten: the write leaves them as they are. */
  already: ValidationIssue[];
  /** Problems the rewritten links would cause: the write is refused. */
  added: ValidationIssue[];
}

/** One field failing in one way is the same problem, whichever value fails. */
const problemKey = (issue: ValidationIssue): string => JSON.stringify([issue.field, issue.code]);

/** Sort what the rewritten node fails into what its stored state fails too, and what is new. */
export function linkRewriteIssues(
  db: Database.Database,
  nodeId: string,
  types: string[],
  rewritten: ValidationResult,
  explicitNullFields: ReadonlySet<string>,
  schema: SchemaContext,
  fileCtx: ValidateOptions['fileCtx'] = null,
): LinkRewriteIssues {
  const failing = blockingErrors(rewritten.issues, explicitNullFields);
  if (failing.length === 0) return { already: [], added: [] };
  const stored = loadNodeState(db, nodeId);
  const before = new Set(stored === null ? []
    : validateOwn(stored.currentFields, stored.explicitNullFields, types, schema, fileCtx).issues.map(problemKey));
  return {
    already: failing.filter(issue => before.has(problemKey(issue))),
    added: failing.filter(issue => !before.has(problemKey(issue))),
  };
}

/** The same question before anything is written. */
function checkLinkRewrite(
  db: Database.Database,
  change: { nodeId: string; types: string[]; fields: Record<string, unknown> },
  schema: SchemaContext,
): LinkRewriteIssues {
  const explicitNullFields = readExplicitNullFields(db, change.nodeId);
  const rewritten = validateOwn(change.fields, explicitNullFields, change.types, schema);
  return linkRewriteIssues(db, change.nodeId, change.types, rewritten, explicitNullFields, schema);
}

/** Validate a node's own state as a link rewrite does: no default filled in, and no field named like the type key (#480). */
function validateOwn(
  fields: Record<string, unknown>, explicitNullFields: ReadonlySet<string>, types: string[], schema: SchemaContext,
  fileCtx: ValidateOptions['fileCtx'] = null,
): ValidationResult {
  const own = createFieldMap(fields);
  delete own[typeKey()];
  return validateProposedState(overlayExplicitNullFields(own, explicitNullFields).fields, types,
    schema.claimsByType, schema.globalFields, { fileCtx, skipDefaults: true });
}

/** A change that rewrites links in other nodes, as a refusal words it. */
export interface LinkingChange {
  /** What did not happen: `"Acme" was not renamed or moved`. */
  refused: string;
  /** The nodes it writes: `a node that links to it`, and for several `nodes that link to it`. */
  one: string;
  many: string;
}

/** A rename or a move, by the node's title before it. */
export const renameOf = (title: string): LinkingChange =>
  ({ refused: `"${title}" was not renamed or moved`, one: 'a node that links to it', many: 'nodes that link to it' });

/** A node whose links a change rewrites, and what is wrong in it. */
export interface LinkingNodeIssues {
  node_id: string;
  title: string;
  file_path: string;
  issues: ValidationIssue[];
}

/** In the order of their paths, so a preview, a write and a message list them alike. */
export function byPath<T extends { file_path: string }>(nodes: readonly T[]): T[] {
  return [...nodes].sort((a, b) => a.file_path < b.file_path ? -1 : a.file_path > b.file_path ? 1 : 0);
}

/** How many nodes a message names; `details` lists them all. */
const NAMED_IN_MESSAGE = 10;

/** `"Weekly review" (Notes/Weekly review.md)`, up to ten of them, each with what `say` adds. */
export function nameNodes<T extends { title: string; file_path: string }>(nodes: readonly T[], say: (node: T) => string = () => ''): string {
  const named = nodes.slice(0, NAMED_IN_MESSAGE).map(node => `"${node.title}" (${node.file_path})${say(node)}`).join('; ');
  const rest = nodes.length - NAMED_IN_MESSAGE;
  return rest > 0 ? `${named}; and ${rest} more` : named;
}

/** The nodes and their problems, in words. */
export function describeLinkingNodes(nodes: readonly LinkingNodeIssues[]): string {
  return nameNodes(nodes, node => `: ${node.issues.map(issue =>
    issue.message.includes(`"${issue.field}"`) ? issue.message : `${issue.message} (field "${issue.field}")`).join(', ')}`);
}

/** A change refused because nodes whose links it rewrites can't take the new link: all of them, named. */
export class LinkingNodesInvalidError extends PipelineError {
  public readonly linkingNodes: readonly LinkingNodeIssues[];
  constructor(change: LinkingChange, nodes: readonly LinkingNodeIssues[]) {
    const linkingNodes = byPath(nodes);
    const count = linkingNodes.length;
    super('VALIDATION_FAILED', `${change.refused}, because ${count === 1 ? change.one : `${count} ${change.many}`} `
      + `can't be updated: ${describeLinkingNodes(linkingNodes)}.`);
    this.name = 'LinkingNodesInvalidError';
    this.linkingNodes = linkingNodes;
  }
}

/**
 * Whether every node a change rewrites links in can take the new links, asked before anything is
 * written, so a preview and a write answer alike. Throws LinkingNodesInvalidError naming every
 * node that can't. Returns the nodes that can and already had problems of their own.
 */
export function checkLinkingNodes(
  db: Database.Database,
  change: LinkingChange,
  nodes: Iterable<{ nodeId: string; title: string; filePath: string; types: string[]; /** With the new links. */ fields: Record<string, unknown> }>,
): LinkingNodeIssues[] {
  const refused: LinkingNodeIssues[] = [];
  const already: LinkingNodeIssues[] = [];
  // One read of the types' fields for all nodes of the same types.
  const schemas = new Map<string, SchemaContext>();
  for (const node of nodes) {
    const key = JSON.stringify(node.types);
    const schema = schemas.get(key) ?? loadSchemaContext(db, node.types);
    schemas.set(key, schema);
    const found = checkLinkRewrite(db, node, schema);
    const named = { node_id: node.nodeId, title: node.title, file_path: node.filePath };
    if (found.added.length > 0) refused.push({ ...named, issues: found.added });
    else if (found.already.length > 0) already.push({ ...named, issues: found.already });
  }
  if (refused.length > 0) throw new LinkingNodesInvalidError(change, refused);
  return already;
}
