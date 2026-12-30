// src/mcp/tools/repoint-embeds.ts
//
// Repoint embed references to a materialized transcript node. Given the embed
// ref/path strings an attachment was embedded as, find every node whose body
// embeds it and rewrite `![[ref]]` -> `![[newTitle]]` (embed preserved), then
// re-render through the single mutation pipeline. Embeds are found via the
// relationships table: `![[x]]` indexes as target='x', rel_type='wiki-link'.
//
// `refs` elements may be null (callers pass [embed_ref, row.vault_path] and
// vault_path may be null); nulls are filtered out before querying.
//
// Intended to be called inside an enclosing `db.transaction()` (with a shared
// `fsRollback`) so the re-renders are atomic with the caller's other mutations
// — same pattern as `executeRename`.

import type Database from 'better-sqlite3';
import { executeMutation } from '../../pipeline/execute.js';
import { indexedContentHash } from '../../pipeline/file-as-indexed.js';
import { checkLinkingNodes, type LinkingChange, type LinkingNodeIssues } from '../../pipeline/link-rewrite.js';
import { assertLinkingFilesWritable } from '../../pipeline/linking-files.js';
import { loadNodeState } from '../../pipeline/node-state.js';
import { rewriteBodyWikiLinks } from './rename-node.js';
import { PipelineError } from '../../pipeline/types.js';
import type { WriteLockManager } from '../../sync/write-lock.js';
import type { SyncLogger } from '../../sync/sync-logger.js';

type RepointEmbedTarget = {
  readonly nodeId: string;
  readonly filePath: string;
  readonly title: string;
  readonly types: string[];
  readonly fields: Record<string, unknown>;
  readonly newBody: string;
};

function planRepointEmbedTargets(
  db: Database.Database,
  refs: Array<string | null>,
  newTitle: string,
  excludeNodeId: string | null,
): RepointEmbedTarget[] {
  const distinct = Array.from(new Set(refs.filter((r): r is string => !!r)));
  if (distinct.length === 0) return [];

  const placeholders = distinct.map(() => '?').join(',');
  const excludeClause = excludeNodeId === null ? '' : ' AND source_id != ?';
  const args = excludeNodeId === null ? distinct : [...distinct, excludeNodeId];
  const referencing = db.prepare(
    `SELECT DISTINCT source_id FROM relationships WHERE target IN (${placeholders}) AND rel_type = 'wiki-link'${excludeClause}`,
  ).all(...args) as Array<{ source_id: string }>;

  const targets: RepointEmbedTarget[] = [];
  for (const { source_id } of referencing) {
    const node = loadNodeState(db, source_id);
    if (!node) continue;

    const newBody = rewriteBodyWikiLinks(node.body, distinct, newTitle);
    if (newBody === node.body) continue;
    targets.push({
      nodeId: source_id,
      filePath: node.file_path,
      title: node.title ?? '',
      types: node.types,
      fields: node.currentFields,
      newBody,
    });
  }
  return targets;
}

/**
 * Refuse unless every node can be written now, naming all that can't: each is rendered whole, so
 * its file must be there and hold no save the Engine has not read yet (#855). Returns the nodes
 * that already had problems of their own, which a new embed neither causes nor mends (#1027).
 */
function checkRepointTargets(db: Database.Database, vaultPath: string, newTitle: string, targets: readonly RepointEmbedTarget[]): LinkingNodeIssues[] {
  const change: LinkingChange = {
    refused: `The transcript node "${newTitle}" was not created`,
    one: 'a node that links to the attachment', many: 'nodes that link to the attachment',
  };
  assertLinkingFilesWritable(db, vaultPath, change, targets.map(target => ({ ...target, simulated: false })));
  return checkLinkingNodes(db, change, targets);
}

/**
 * What a future repoint would do, checked as the live path checks it. It covers only nodes
 * selected by the same relationship query and body-rewrite predicate as the live path.
 */
export function preflightRepointEmbedRefs(
  db: Database.Database,
  vaultPath: string,
  refs: Array<string | null>,
  newTitle: string,
): { targets: number; linkingNodeIssues: LinkingNodeIssues[] } {
  const targets = planRepointEmbedTargets(db, refs, newTitle, null);
  return { targets: targets.length, linkingNodeIssues: checkRepointTargets(db, vaultPath, newTitle, targets) };
}

export function repointEmbedRefs(
  db: Database.Database,
  writeLock: WriteLockManager,
  vaultPath: string,
  refs: Array<string | null>,
  newTitle: string,
  excludeNodeId: string,
  syncLogger?: SyncLogger,
  undoContext?: { operation_id: string },
  fsRollback?: { push(undo: () => void): void },
): { updated: number; changedNodeIds: string[]; linkingNodeIssues: LinkingNodeIssues[] } {
  const targets = planRepointEmbedTargets(db, refs, newTitle, excludeNodeId);
  const linkingNodeIssues = checkRepointTargets(db, vaultPath, newTitle, targets);
  for (const target of targets) {
    // executeMutation re-reads value_raw_text for orphan fields from the DB,
    // so passing reconstructed bare values does not strip orphan wikilinks.
    try {
      executeMutation(db, writeLock, vaultPath, {
        source: 'tool',
        linkRewrite: true,
        node_id: target.nodeId,
        file_path: target.filePath,
        title: target.title,
        types: target.types,
        fields: target.fields,
        body: target.newBody,
        // Rendered whole from the database: never over a save the watcher has not read (#855).
        expectedDiskContentHash: indexedContentHash(db, target.nodeId),
      }, syncLogger, undoContext, fsRollback);
    } catch (e) {
      if (e instanceof PipelineError) {
        (e as PipelineError & { node_file_path?: string }).node_file_path = target.filePath;
      }
      throw e;
    }
  }
  return { updated: targets.length, changedNodeIds: targets.map(target => target.nodeId), linkingNodeIssues };
}
