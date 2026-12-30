import { RollupError } from '../../rollups/definitions.js';
import { renameRelationshipViewFields } from '../../rollups/mutation.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { ok, fail, type Issue } from './errors.js';
import { FieldRenameCollisionError, getGlobalField, renameGlobalField } from '../../global-fields/crud.js';
import { FieldMergeRefusedError, LISTED_NODES, mergeGlobalField, type FieldMergeReport, type FieldMergeRequest } from '../../global-fields/merge.js';
import { withGlobalFieldTransaction } from '../../global-fields/transaction.js';
import { renderFieldsFile, renderSchemaFile } from '../../schema/render.js';
import { rerenderNodesWithField } from '../../schema/propagate.js';
import type { WriteLockManager } from '../../sync/write-lock.js';
import type { SyncLogger } from '../../sync/sync-logger.js';
import type { EmbeddingIndexer } from '../../search/indexer.js';
import { createOperation, finalizeOperation } from '../../undo/operation.js';
import { captureGlobalFieldSnapshot, recordValuesAfter } from '../../undo/global-field-snapshot.js';
import { ContentHashMismatchError } from '../../pipeline/execute.js';
import { buildContentHashMismatchEnvelope } from './content-hash-helpers.js';

interface ToolContext { writeLock?: WriteLockManager; vaultPath?: string; syncLogger?: SyncLogger; embeddingIndexer?: EmbeddingIndexer }

/** Ends a preview's transaction, which leaves everything as it was. */
class PreviewDone extends Error {
  constructor(readonly report: FieldMergeReport) { super('preview'); }
}

/** `new_name` is a field that is there already, and `old_name` goes into it (#1013). */
function mergeFields(db: Database.Database, ctx: ToolContext | undefined, request: FieldMergeRequest, dryRun: boolean) {
  const { writeLock, vaultPath, syncLogger, embeddingIndexer } = ctx ?? {};
  if (!writeLock || !vaultPath) throw new Error('Fields can only be merged where the vault\'s files are.');
  const { oldName, keptName } = request;
  const warnings: Issue[] = [];
  const listsAll = (report: FieldMergeReport): Issue[] => (['differing', 'uncoercible'] as const).filter(list => report[list].count > LISTED_NODES).map(list => ({
    code: 'RESULT_TRUNCATED', severity: 'warning',
    message: `${list} names the first ${LISTED_NODES} of ${report[list].count} nodes. query-nodes finds every node that has '${oldName}'.`,
    details: { list, total: report[list].count },
  }));
  let operationId: string | undefined;
  try {
    const { report, changedNodeIds } = withGlobalFieldTransaction(db, fsRollback => {
      const id = createOperation(db, { source_tool: 'rename-global-field', description: `rename-global-field: ${oldName} merged into ${keptName}` });
      const result = mergeGlobalField(db, request, { writeLock, vaultPath, syncLogger, operationId: id, fsRollback }, !dryRun);
      if (dryRun) throw new PreviewDone(result.report);
      db.prepare('UPDATE undo_operations SET schema_count = ? WHERE operation_id = ?').run(result.rollupSchemas.length, id);
      renderFieldsFile(db, vaultPath, fsRollback);
      for (const schema of new Set([...result.schemas, ...result.rollupSchemas])) {
        if (!renderSchemaFile(db, vaultPath, schema, fsRollback)) warnings.push(blockedExport(schema));
      }
      operationId = id;
      return result;
    });
    // Refresh embeddings only after the whole merge is saved.
    for (const nodeId of changedNodeIds) embeddingIndexer?.enqueue({ node_id: nodeId, source_type: 'node' });
    return ok({ dry_run: false, operation_id: operationId, ...report }, [...warnings, ...listsAll(report)]);
  } catch (err) {
    if (err instanceof PreviewDone) return ok({ dry_run: true, ...err.report }, listsAll(err.report));
    if (err instanceof FieldMergeRefusedError) return fail('CONFIRMATION_REQUIRED', err.message, { details: { ...err.report } });
    throw err;
  } finally {
    if (operationId) finalizeOperation(db, operationId);
  }
}

const blockedExport = (schema: string): Issue => ({
  code: 'SCHEMA_FILE_RENDER_BLOCKED', severity: 'warning',
  message: 'Saved field references committed; YAML export was blocked by an external edit.', details: { schema },
});

export function registerRenameGlobalField(server: McpServer, db: Database.Database, ctx?: ToolContext): void {
  server.tool(
    'rename-global-field',
    'Renames a global field, updating all schema claims and node field values. '
    + 'With merge: true it moves a field into another that is already defined, and the old field is gone: a node with only the old field keeps its value under the new name, '
    + 'two lists are joined without repeats, and where both hold one value and they differ, the value of new_name stays and the other is removed. '
    + 'A type that has the old field gets the other one in its place, with none of the type\'s own settings for the old field. A merge previews by default and lists every value it would remove: '
    + 'show the user the preview, and pass dry_run: false only after they say yes. One undo-operations call takes it all back. '
    + 'Boards and the vault map keep the old name; old_name_used_by lists those that use it.',
    {
      old_name: z.string().describe('Current field name. With merge: true it can also be a field that nodes have and that is not defined.'),
      new_name: z.string().describe('New field name. With merge: true, the defined field to merge into.'),
      merge: z.boolean().optional().describe('Merge old_name into new_name, which is already a defined field (default false: a plain rename).'),
      dry_run: z.boolean().optional().describe('Only with merge. Preview only (default true). Pass false to merge.'),
      discard_uncoercible: z.boolean().optional().describe('Only with merge. Remove the values that new_name can\'t hold (the preview\'s uncoercible list). Without it a merge with such values is refused.'),
    },
    async ({ old_name, new_name, merge, dry_run, discard_uncoercible }) => {
      let operation_id: string | undefined;
      try {
        if (merge) return mergeFields(db, ctx, { oldName: old_name, keptName: new_name, discardUncoercible: discard_uncoercible === true }, dry_run ?? true);
        // Passed over in silence, a preview someone asked for would be a rename.
        if (dry_run !== undefined || discard_uncoercible !== undefined) throw new Error('dry_run and discard_uncoercible go with merge: true. A plain rename has no preview.');
        if (old_name !== new_name && getGlobalField(db, new_name)) {
          throw new Error(`There is already a field named '${new_name}'. To move the values of '${old_name}' into it, call this again with merge: true, which previews first.`);
        }
        const applied = withGlobalFieldTransaction(db, fsRollback => {
          const transactionOperationId = createOperation(db, {
            source_tool: 'rename-global-field',
            description: `rename-global-field: ${old_name} -> ${new_name}`,
          });
          captureGlobalFieldSnapshot(db, transactionOperationId, new_name, { was_renamed_from: old_name });
          const result = renameGlobalField(db, old_name, new_name);
          const rollupSchemas = renameRelationshipViewFields(db, old_name, new_name, transactionOperationId);
          db.prepare('UPDATE undo_operations SET schema_count = ? WHERE operation_id = ?').run(rollupSchemas.length, transactionOperationId);
          const rerender = ctx?.writeLock && ctx?.vaultPath
            ? rerenderNodesWithField(db, ctx.writeLock, ctx.vaultPath, new_name, undefined, ctx.syncLogger, fsRollback, [old_name])
            : { nodes_rerendered: 0, changed_node_ids: [] };
          recordValuesAfter(db, transactionOperationId, new_name);
          const claimingSchemas = ctx?.vaultPath
            ? (db.prepare('SELECT DISTINCT schema_name FROM schema_field_claims WHERE field = ?')
              .all(new_name) as Array<{ schema_name: string }>).map(r => r.schema_name)
            : [];

          const warnings: Issue[] = [];
          if (ctx?.vaultPath) {
            renderFieldsFile(db, ctx.vaultPath, fsRollback);
            for (const schema of new Set([...claimingSchemas, ...rollupSchemas])) {
              const rendered = renderSchemaFile(db, ctx.vaultPath, schema, fsRollback);
              if (!rendered && rollupSchemas.includes(schema)) warnings.push(blockedExport(schema));
            }
          }
          return {
            warnings,
            operation_id: transactionOperationId,
            result,
            rollupSchemas,
            rerender,
          };
        });
        operation_id = applied.operation_id;

        const { nodes_rerendered, changed_node_ids } = applied.rerender;
        const warnings = applied.warnings;
        // Refresh embeddings only after the complete field operation commits.
        for (const nodeId of changed_node_ids) {
          ctx?.embeddingIndexer?.enqueue({ node_id: nodeId, source_type: 'node' });
        }

        return ok({ ...applied.result, operation_id, nodes_rerendered }, warnings);
      } catch (err) {
        // A note the re-render would write holds a save the Engine has not read yet (#855). A
        // missing file is refused as it always was.
        if (err instanceof ContentHashMismatchError && err.currentHash !== null) return buildContentHashMismatchEnvelope(db, err);
        if (err instanceof RollupError) return fail(err.code, err.message, { details: err.details });
        if (err instanceof FieldRenameCollisionError) return fail('INVALID_PARAMS', err.message, { details: { field: err.field, node_ids: err.nodeIds } });
        return fail('INVALID_PARAMS', err instanceof Error ? err.message : String(err));
      } finally {
        if (operation_id) finalizeOperation(db, operation_id);
      }
    },
  );
}
