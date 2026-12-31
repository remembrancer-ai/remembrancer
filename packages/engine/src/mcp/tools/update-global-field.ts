import { globalChangeNeedsGuard, previewEnumGroupChange } from '../../classification/preview.js';
import { enumGroupsSchema } from '../../classification/input.js';
import { ClassificationError } from '../../classification/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { ok, fail } from './errors.js';
import { changesFieldType, getGlobalField, updateGlobalField, nodesWithoutValue, TypeChangeRequiresDiscardError, definitionToWire } from '../../global-fields/crud.js';
import { JOIN_LISTS } from '../../global-fields/list-to-single.js';
import { withGlobalFieldTransaction } from '../../global-fields/transaction.js';
import { renderFieldsFile, renderSchemaFile } from '../../schema/render.js';
import { assertFieldRerenderFilesPresent, diffClaims, propagateSchemaChange, rerenderNodesWithField } from '../../schema/propagate.js';
import { readCurrentClaims } from '../../schema/claims.js';
import { clearTypeOverrides, describeTypeOverrides, permissionChange } from '../../schema/type-overrides.js';
import { SchemaValidationError } from '../../schema/errors.js';
import type { WriteLockManager } from '../../sync/write-lock.js';
import type { SyncLogger } from '../../sync/sync-logger.js';
import type { EmbeddingIndexer } from '../../search/indexer.js';
import { createOperation, finalizeOperation } from '../../undo/operation.js';
import { captureGlobalFieldSnapshot, recordValuesAfter } from '../../undo/global-field-snapshot.js';
import { ContentHashMismatchError } from '../../pipeline/execute.js';
import { buildContentHashMismatchEnvelope, unreadFilesSkipped } from './content-hash-helpers.js';

const fieldTypeEnum = z.enum(['string', 'number', 'date', 'boolean', 'reference', 'enum', 'list']);

export function registerUpdateGlobalField(server: McpServer, db: Database.Database, ctx?: { writeLock?: WriteLockManager; vaultPath?: string; syncLogger?: SyncLogger; embeddingIndexer?: EmbeddingIndexer }): void {
  server.tool(
    'update-global-field',
    'Updates an existing global field definition. For type changes (field_type, or list_item_type of a list), omit confirm to preview impact; set confirm=true to apply. If existing values cannot coerce to the new type, the apply is refused with CONFIRMATION_REQUIRED unless discard_uncoercible: true is also set. A list with one item converts as that item; one with several converts only to string, joined as join_lists says. The field\'s default and each type\'s own are converted too, and listed under defaults. Turning a permission in overrides_allowed off while types have their own setting is refused with CONFIRMATION_REQUIRED and names them, unless clear_type_overrides: true is also set.',
    {
      dry_run: z.boolean().optional(),
      expected_enum_groups_hash: z.string().optional(),
      name: z.string().describe('Field name to update'),
      field_type: fieldTypeEnum.optional().describe('New field type (triggers type-change flow if different)'),
      enum_groups: enumGroupsSchema.nullable().optional(),
      enum_values: z.array(z.string()).optional().describe('New allowed values for enum fields'),
      reference_target: z.string().optional().describe('New target schema type for reference fields'),
      description: z.string().optional().describe('New description'),
      default_value: z.unknown().optional().describe('New default value'),
      required: z.boolean().optional().describe('New required flag'),
      ai_guessable: z.boolean().optional().describe('Whether AI may infer this field when values are missing'),
      list_item_type: fieldTypeEnum.optional().describe('New item type for list fields. On a list this is a type change: the items are converted, and confirm applies it'),
      overrides_allowed: z.object({
        required: z.boolean().optional(),
        default_value: z.boolean().optional(),
        enum_groups: z.boolean().optional(),
        enum_values: z.boolean().optional(),
        ai_guessable: z.boolean().optional(),
      }).optional().describe('Per-property override permissions for schema claims'),
      clear_type_overrides: z.boolean().optional().describe('Set true to clear every type\'s own setting that this field does not allow after the call, so those types use this field\'s settings'),
      ui: z.object({
        widget: z.enum(['text', 'textarea', 'enum', 'date', 'number', 'bool', 'link', 'tags']).optional(),
        label: z.string().max(80).optional(),
        help: z.string().max(280).optional(),
        order: z.number().int().optional(),
      }).nullable().optional().describe('UI rendering hints. Pass null or {} to clear; absent key = no change; populated object = REPLACE existing hints (no merge).'),
      confirm: z.boolean().optional().describe('Set true to apply a type change (otherwise previews impact)'),
      discard_uncoercible: z.boolean().optional().describe('When applying a type change with uncoercible values, set true to delete those values and defaults. Default: refuse the change with CONFIRMATION_REQUIRED.'),
      join_lists: z.enum(JOIN_LISTS).optional().describe('For a list field changed to string: how several items become one text. "commas" puts ", " between them, "lines" puts each on a line of its own. Links keep their brackets. Default: such values cannot coerce.'),
    },
    async ({ name, dry_run, expected_enum_groups_hash, clear_type_overrides, ...rest }) => {
      let operation_id: string | null = null;
      try {
        const guarded = globalChangeNeedsGuard(db,name,rest);
        const field = getGlobalField(db, name);
        const permissions = field ? permissionChange(db, field, rest) : { turnsOff: false, notAllowed: [] };
        // A type's own setting without permission can't be set again and is easy to miss (#1010).
        if (permissions.turnsOff && !clear_type_overrides) {
          const { notAllowed } = permissions;
          return fail(
            'CONFIRMATION_REQUIRED',
            `${notAllowed.length === 1 ? 'A type has its' : `${notAllowed.length} types have their`} own settings for '${name}' that the field would not allow after this: ${describeTypeOverrides(notAllowed)}. `
              + 'Nothing was changed. Set clear_type_overrides: true to clear them, so those types use the global field\'s settings, or leave the permission on.',
            { details: { type_overrides: notAllowed } },
          );
        }
        const clearing = clear_type_overrides ? permissions.notAllowed : [];
        if (clearing.length > 0 && (!ctx?.vaultPath || !ctx.writeLock)) {
          return fail('INTERNAL_ERROR', 'clear_type_overrides requires write context (writeLock + vaultPath).');
        }
        if (dry_run) {
          const supported = ['enum_groups','enum_values','overrides_allowed'];
          if (clear_type_overrides || !guarded || Object.keys(rest).some(k=>!supported.includes(k)) || Object.keys(rest.overrides_allowed??{}).some(k=>k!=='enum_groups')) return fail('INVALID_PARAMS','Classification dry run supports only enum_groups, enum_values and overrides_allowed.enum_groups.');
          return ok({classification:previewEnumGroupChange(db,{field:name,input:{...rest,expected_enum_groups_hash}})});
        }
        // With own groups to clear, the check below runs after they are gone.
        if (guarded && clearing.length === 0) previewEnumGroupChange(db,{field:name,input:{...rest,expected_enum_groups_hash}});
        if (field && !rest.confirm && changesFieldType(field, rest)) {
          const preview = updateGlobalField(db, name, rest);
          if (ctx?.vaultPath && ctx.writeLock) {
            assertFieldRerenderFilesPresent(db, ctx.vaultPath, name, nodesWithoutValue(preview));
          }
          return ok(preview);
        }

        const applied = withGlobalFieldTransaction(db, fsRollback => {
          const transactionOperationId = createOperation(db, {
            source_tool: 'update-global-field',
            description: `update-global-field: ${name}`,
          });
          // Holds every type's claim on the field too, so an undo brings back what is cleared.
          // Only a change of type writes nodes, so only its undo puts any back (#1036). What a list
          // holds is part of its type: from links to text, the files lose their brackets (#1040).
          const current = getGlobalField(db, name);
          const changesType = current !== null && changesFieldType(current, rest);
          captureGlobalFieldSnapshot(db, transactionOperationId, name, { definition_only: !changesType });
          const claims = clearing.map(({ type }) => ({ type, before: readCurrentClaims(db, type) }));
          clearTypeOverrides(db, clearing, 'before');
          if (guarded) previewEnumGroupChange(db,{field:name,input:{...rest,expected_enum_groups_hash}});
          const result = updateGlobalField(db, name, rest);
          clearTypeOverrides(db, clearing, 'after');
          // Include discarded values' nodes even though their field rows are
          // gone, and keep every re-render inside the field's transaction.
          const rerender = rest.confirm && (rest.field_type || changesType) && ctx?.vaultPath && ctx.writeLock
            ? rerenderNodesWithField(db, ctx.writeLock, ctx.vaultPath, name,
              nodesWithoutValue(result), ctx.syncLogger, fsRollback)
            : undefined;
          // The nodes of a type that lost its own setting are checked as after `update-schema`,
          // against the field as it is now.
          const propagated = claims.map(({ type, before }) => propagateSchemaChange(
            db, ctx!.writeLock!, ctx!.vaultPath!, type, diffClaims(before, readCurrentClaims(db, type)), ctx!.syncLogger,
            { operation_id: transactionOperationId, fsRollback },
          ));
          if (changesType) recordValuesAfter(db, transactionOperationId, name);
          // Projections share the mutation rollback boundary.
          if (ctx?.vaultPath) {
            renderFieldsFile(db, ctx.vaultPath, fsRollback);
            const claimingSchemas = db.prepare('SELECT DISTINCT schema_name FROM schema_field_claims WHERE field = ?')
              .all(name) as Array<{ schema_name: string }>;
            for (const { schema_name } of claimingSchemas) {
              renderSchemaFile(db, ctx.vaultPath, schema_name, fsRollback);
            }
          }
          return { operation_id: transactionOperationId, result, rerender, propagated };
        });
        operation_id = applied.operation_id;
        const { result, rerender, propagated } = applied;

        const wireResult = {
          ...result,
          ...(result.field ? { field: definitionToWire(result.field) } : {}),
          ...(clearing.length > 0 ? { cleared_type_overrides: clearing } : {}),
        };
        const warnings = unreadFilesSkipped(propagated.flatMap(change => change.skipped_unread));
        for (const nodeId of propagated.flatMap(change => change.changed_node_ids)) {
          ctx?.embeddingIndexer?.enqueue({ node_id: nodeId, source_type: 'node' });
        }

        if (rerender) {
          // Refresh embeddings only after the complete field operation commits.
          for (const nodeId of rerender.changed_node_ids) {
            ctx?.embeddingIndexer?.enqueue({ node_id: nodeId, source_type: 'node' });
          }
          return ok({ ...wireResult, operation_id, nodes_rerendered: rerender.nodes_rerendered }, warnings);
        }

        return ok({ ...wireResult, operation_id }, warnings);
      } catch (err) {
        // A note the re-render would write holds a save the Engine has not read yet (#855). A
        // missing file is refused as it always was.
        if (err instanceof ContentHashMismatchError && err.currentHash !== null) return buildContentHashMismatchEnvelope(db, err);
        if (err instanceof ClassificationError) return fail(err.code, err.message, {details:err.details as Record<string,unknown>});
        // A node holds a choice only its type allowed: refused with the values, as in update-schema.
        if (err instanceof SchemaValidationError) return fail('VALIDATION_FAILED', err.message, { details: { groups: err.groups } });
        if (err instanceof TypeChangeRequiresDiscardError) {
          const { uncoercible, defaults } = err.details;
          const lostDefaults = defaults?.uncoercible ?? [];
          const joinable = rest.field_type === 'string' && !rest.join_lists
            ? [...uncoercible, ...lostDefaults].filter(({ value }) => Array.isArray(value)).length : 0;
          const lost = [
            ...(uncoercible.length > 0 ? [`${uncoercible.length} value(s)`] : []),
            ...(lostDefaults.length > 0 ? [`${lostDefaults.length} default(s) (${lostDefaults.map(({ type }) => type === null ? 'the field\'s' : `type ${type}'s own`).join(', ')})`] : []),
          ].join(' and ');
          return fail(
            'CONFIRMATION_REQUIRED',
            `${lost} cannot coerce to the new type. `
              + (joinable > 0 ? `${joinable} of them ${joinable === 1 ? 'is a list' : 'are lists'} of several items: set join_lists: "commas" or "lines" to join the items into one text. ` : '')
              + (lostDefaults.some(({ type }) => type === null) ? 'Set default_value to give the field a default that fits. ' : '')
              + 'Set discard_uncoercible: true to delete them, or omit confirm to preview.',
            { details: {
                affected_nodes: err.details.affected_nodes,
                coercible_count: err.details.coercible_count,
                uncoercible,
                ...(defaults ? { defaults } : {}),
              } },
          );
        }
        return fail('INVALID_PARAMS', err instanceof Error ? err.message : String(err));
      } finally {
        if (operation_id) finalizeOperation(db, operation_id);
      }
    },
  );
}
