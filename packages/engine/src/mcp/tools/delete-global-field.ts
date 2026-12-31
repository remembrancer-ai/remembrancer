import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { ok, fail } from './errors.js';
import { deleteGlobalField } from '../../global-fields/crud.js';
import { renderFieldsFile, renderSchemaFile } from '../../schema/render.js';
import { assertVaultThere } from '../../sync/vault-files.js';
import { createOperation, finalizeOperation } from '../../undo/operation.js';
import { captureGlobalFieldSnapshot, recordValuesAfter } from '../../undo/global-field-snapshot.js';

export function registerDeleteGlobalField(server: McpServer, db: Database.Database, ctx?: { vaultPath?: string }): void {
  server.tool(
    'delete-global-field',
    'Deletes a global field definition. Removes schema claims but preserves node field values as orphans. '
    + 'To take the values off the nodes too, then call update-node with query { fields: { <name>: { exists: true } } } and set_fields { <name>: null }.',
    {
      name: z.string().describe('Field name to delete'),
    },
    async ({ name }) => {
      const operation_id = createOperation(db, {
        source_tool: 'delete-global-field',
        description: `delete-global-field: ${name}`,
      });
      try {
        // Snapshot claiming schemas before deletion (for re-rendering)
        const claimingSchemas = ctx?.vaultPath
          ? (db.prepare('SELECT DISTINCT schema_name FROM schema_field_claims WHERE field = ?')
              .all(name) as Array<{ schema_name: string }>).map(r => r.schema_name)
          : [];

        // Its files are written after the change is made, which is too late to refuse it.
        if (ctx?.vaultPath) assertVaultThere(db, ctx.vaultPath);
        let result: ReturnType<typeof deleteGlobalField> | undefined;
        const tx = db.transaction(() => {
          captureGlobalFieldSnapshot(db, operation_id, name, { was_deleted: true });
          result = deleteGlobalField(db, name);
          recordValuesAfter(db, operation_id, name);
        });
        tx();

        if (ctx?.vaultPath) {
          renderFieldsFile(db, ctx.vaultPath);
          for (const schema of claimingSchemas) {
            renderSchemaFile(db, ctx.vaultPath, schema);
          }
        }

        return ok({ ...result!, operation_id });
      } catch (err) {
        return fail('INVALID_PARAMS', err instanceof Error ? err.message : String(err));
      } finally {
        finalizeOperation(db, operation_id);
      }
    },
  );
}
