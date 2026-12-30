// src/undo/global-field-snapshot.ts
//
// Global-field undo snapshots. Captures the global_fields row plus dependent
// schema_field_claims and node_fields rows with explicit shared column lists.

import type Database from 'better-sqlite3';
import { deleteGlobalField } from '../global-fields/crud.js';
import { reconstructValue } from '../pipeline/classify-value.js';
import { readFileOrNull } from '../pipeline/file-writer.js';
import { safeVaultPath } from '../pipeline/safe-path.js';
import { refreshTypedReferences } from '../resolver/typed-refresh.js';
import { ResolutionLookup } from '../resolver/resolve.js';
import { extractRawFieldTexts } from '../parser/raw-field-texts.js';
import { readReferencePolicyVersion } from '../db/reference-policy-version.js';
import { createFieldMap } from '../fields/field-map.js';
import { deriveReferenceContexts } from '../pipeline/relationships.js';
import { loadSchemaContext } from '../pipeline/schema-context.js';
import type { GlobalFieldDefinition } from '../validation/types.js';

export const GLOBAL_FIELD_COLUMNS = [
  'name',
  'field_type',
  'enum_values',
  'enum_groups',
  'overrides_allowed_enum_groups',
  'reference_target',
  'description',
  'default_value',
  'required',
  'ai_guessable',
  'overrides_allowed_required',
  'overrides_allowed_default_value',
  'overrides_allowed_enum_values',
  'overrides_allowed_ai_guessable',
  'list_item_type',
  'ui_hints',
] as const;

export const SCHEMA_FIELD_CLAIM_COLUMNS = [
  'schema_name',
  'field',
  'label',
  'description',
  'sort_order',
  'required_override',
  'default_value_override',
  'default_value_overridden',
  'enum_values_override',
  'enum_groups_override',
  'ai_guessable_override',
] as const;

export const NODE_FIELD_COLUMNS = [
  'node_id',
  'field_name',
  'value_text',
  'value_number',
  'value_date',
  'value_json',
  'value_raw_text',
  'source',
] as const;

type GlobalFieldRow = Record<(typeof GLOBAL_FIELD_COLUMNS)[number], string | number | null>;
type SchemaFieldClaimRow = Record<(typeof SCHEMA_FIELD_CLAIM_COLUMNS)[number], string | number | null>;
type NodeFieldRow = Record<(typeof NODE_FIELD_COLUMNS)[number], string | number | null>;
/**
 * A recorded value. `after` is what the change left in its place (null: nothing), where the change writes values;
 * `file_hash` is the hash of the node's file then, and `file_before` its hash before the change.
 */
type RecordedValue = NodeFieldRow & { file_before?: string | null; after?: NodeFieldRow | null; file_hash?: string | null };

interface SnapshotRow {
  operation_id: string;
  field_name: string;
  was_new: number;
  was_deleted: number;
  was_renamed_from: string | null;
  global_field: string | null;
  schema_claims: string;
  /** JSON null for a snapshot of the definition only. */
  node_fields: string;
}

export interface CaptureGlobalFieldOptions {
  was_new?: boolean;
  was_deleted?: boolean;
  was_renamed_from?: string;
  /** For a change that writes no node's value itself. Its undo leaves every value as it is then;
   * nodes the operation wrote have their own snapshots, which know conflicts (#1011). */
  definition_only?: boolean;
}

export interface GlobalFieldRestoreFileAction {
  renderFieldsCatalog: true;
  schemaNames: string[];
  nodeIds: string[];
  /** The fields whose values the restore put back on `nodeIds`: a render of those notes
   * writes them from the database, never as the file shows them (#501). */
  fieldNames?: string[];
}

/**
 * Capture pre-mutation state for one global-field operation.
 *
 * `fieldName` is the operation identity. For rename, pass the new name as
 * `fieldName` and the old name as `was_renamed_from`. A new field records no
 * definition or claims, but does record the values notes already hold under
 * its name (unmanaged fields), so its undo can keep them exactly as they were.
 */
export function captureGlobalFieldSnapshot(
  db: Database.Database,
  operation_id: string,
  fieldName: string,
  opts: CaptureGlobalFieldOptions = {},
): void {
  const wasNew = opts.was_new === true ? 1 : 0;
  const wasDeleted = opts.was_deleted === true ? 1 : 0;
  const sourceFieldName = opts.was_renamed_from ?? fieldName;

  let globalField: GlobalFieldRow | null = null;
  let schemaClaims: SchemaFieldClaimRow[] = [];

  if (wasNew !== 1) {
    globalField = (db.prepare(
      `SELECT ${GLOBAL_FIELD_COLUMNS.join(', ')} FROM global_fields WHERE name = ?`,
    ).get(sourceFieldName) as GlobalFieldRow | undefined) ?? null;
    if (!globalField) return;

    schemaClaims = db.prepare(
      `SELECT ${SCHEMA_FIELD_CLAIM_COLUMNS.join(', ')} FROM schema_field_claims WHERE field = ? ORDER BY schema_name`,
    ).all(sourceFieldName) as SchemaFieldClaimRow[];
  }
  const nodeFields = opts.definition_only ? null : db.prepare(
    `SELECT ${NODE_FIELD_COLUMNS.join(', ')}, (SELECT content_hash FROM nodes WHERE id = node_id) AS file_before
     FROM node_fields WHERE field_name = ? ORDER BY node_id`,
  ).all(sourceFieldName) as RecordedValue[];

  db.prepare(`
    INSERT OR IGNORE INTO undo_global_field_snapshots (
      operation_id, field_name, was_new, was_deleted, was_renamed_from,
      global_field, schema_claims, node_fields
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    operation_id,
    fieldName,
    wasNew,
    wasDeleted,
    opts.was_renamed_from ?? null,
    globalField ? JSON.stringify(globalField) : null,
    JSON.stringify(schemaClaims),
    JSON.stringify(nodeFields),
  );

  db.prepare('UPDATE undo_operations SET global_field_count = 1 WHERE operation_id = ?').run(operation_id);
}

/** Record what a field's change left in each recorded node, once it is written: the undo tells a later value by it (#1036). */
export function recordValuesAfter(db: Database.Database, operation_id: string, fieldName: string): void {
  const snap = readSnapshot(db, operation_id, fieldName);
  if (!snap) return;
  const now = nodesNow(db);
  const rows = recordedValues(snap).map(row => ({ ...row, after: now.value(row.node_id, fieldName) ?? null, file_hash: now.fileHash(row.node_id) ?? null }));
  db.prepare('UPDATE undo_global_field_snapshots SET node_fields = ? WHERE operation_id = ? AND field_name = ?')
    .run(JSON.stringify(rows), operation_id, fieldName);
}

function readSnapshot(db: Database.Database, operation_id: string, fieldName: string): SnapshotRow | undefined {
  return db.prepare(`
    SELECT operation_id, field_name, was_new, was_deleted, was_renamed_from,
           global_field, schema_claims, node_fields
    FROM undo_global_field_snapshots
    WHERE operation_id = ? AND field_name = ?
  `).get(operation_id, fieldName) as SnapshotRow | undefined;
}

const recordedValues = (snap: SnapshotRow): RecordedValue[] => (JSON.parse(snap.node_fields) as RecordedValue[] | null) ?? [];

interface NodesNow {
  path(nodeId: unknown): string | undefined;
  fileHash(nodeId: unknown): string | null | undefined;
  value(nodeId: unknown, field: string): NodeFieldRow | undefined;
  /** The field is there and empty. */
  empty(nodeId: unknown, field: string): boolean;
  /** The field holds links, so a value is one with or without its brackets. */
  links(field: string): boolean;
}
/** What nodes hold now, prepared once: a field can have a value on every node. */
function nodesNow(db: Database.Database): NodesNow {
  const path = db.prepare('SELECT file_path FROM nodes WHERE id = ?').pluck();
  const fileHash = db.prepare('SELECT content_hash FROM nodes WHERE id = ?').pluck();
  const value = db.prepare(`SELECT ${NODE_FIELD_COLUMNS.join(', ')} FROM node_fields WHERE node_id = ? AND field_name = ?`);
  const empty = db.prepare('SELECT 1 FROM node_explicit_null_fields WHERE node_id = ? AND field_name = ?');
  const links = db.prepare("SELECT 1 FROM global_fields WHERE name = ? AND 'reference' IN (field_type, list_item_type)");
  return {
    path: nodeId => path.get(nodeId) as string | undefined,
    fileHash: nodeId => fileHash.get(nodeId) as string | null | undefined,
    value: (nodeId, field) => value.get(nodeId, field) as NodeFieldRow | undefined,
    empty: (nodeId, field) => empty.get(nodeId, field) !== undefined,
    links: field => links.get(field) !== undefined,
  };
}

/** Whether two rows hold one value. Reading a note's file again can store the same text another way: `[[Acme]]` as `Acme` with that raw text. */
function sameValue(a: NodeFieldRow | undefined | null, b: NodeFieldRow | undefined | null, links: boolean): boolean {
  if (!a || !b) return !a && !b;
  if (a.value_number !== b.value_number || a.value_date !== b.value_date || (a.value_json === null) !== (b.value_json === null)) return false;
  const text = (row: NodeFieldRow): string => {
    const written = String(row.value_raw_text ?? row.value_text ?? row.value_json);
    return links ? written.replaceAll(/\[\[|\]\]/g, '') : written;
  };
  return text(a) === text(b);
}

/**
 * What an undo does with one recorded value (#1036). A later value is never replaced unasked:
 * - a deletion changed no value, at most how a link is stored, and only that goes back;
 * - a rename moved them, so what the node holds now moves back to the old name. One it dropped
 *   (a rejected value behind an empty field) goes back as recorded;
 * - a change of type converted them, so the old value goes back where the converted one still is.
 *   A file the change left as it was, and nothing wrote since, holds the old value: it is left alone.
 * 'conflict': the node was changed so that one of two values has to go.
 */
function undoOfValue(now: NodesNow, snap: SnapshotRow, row: RecordedValue): 'keep' | 'raw_text' | 'move' | 'put' | 'conflict' {
  if (now.path(row.node_id) === undefined) return 'keep';
  const current = now.value(row.node_id, snap.field_name);
  if (snap.was_deleted === 1) {
    return current && row.after && NODE_FIELD_COLUMNS.every(col => current[col] === row.after![col]) ? 'raw_text' : 'keep';
  }
  if (snap.was_renamed_from !== null) {
    const taken = now.value(row.node_id, snap.was_renamed_from) !== undefined || now.empty(row.node_id, snap.was_renamed_from);
    if (!current) return row.after === null && !taken ? 'put' : 'keep';
    return taken ? 'conflict' : 'move';
  }
  // A snapshot from before #1036 doesn't say what the change left: put back as it was then.
  const links = now.links(snap.field_name);
  if (row.after === undefined) return 'put';
  if (row.file_before && row.file_before === row.file_hash && now.fileHash(row.node_id) === row.file_hash) return 'raw_text';
  // An empty field where the change left none was typed since, and would hide the value.
  if (sameValue(current, row.after, links)) return row.after === null && now.empty(row.node_id, snap.field_name) ? 'conflict' : 'put';
  return sameValue(current, row, links) ? 'keep' : 'conflict';
}

/**
 * Whether undoing a deletion writes this node's file again though its value stays: a file written while
 * the definition was gone holds a link without its brackets, which only the definition gives (#1012).
 */
function needsBrackets(now: NodesNow, snap: SnapshotRow, row: RecordedValue): boolean {
  if (snap.was_deleted !== 1 || snap.global_field === null) return false;
  const definition = JSON.parse(snap.global_field) as GlobalFieldRow;
  return (definition.field_type === 'reference' || definition.list_item_type === 'reference')
    && now.value(row.node_id, snap.field_name) !== undefined && now.fileHash(row.node_id) !== row.file_hash;
}

/** Nodes where the renamed field is there and empty: an undone rename moves that back too, unless the old name is in use again. */
function emptyToMoveBack(db: Database.Database, snap: SnapshotRow): string[] {
  if (snap.was_renamed_from === null) return [];
  const now = nodesNow(db), oldName = snap.was_renamed_from;
  return (db.prepare('SELECT node_id FROM node_explicit_null_fields WHERE field_name = ? ORDER BY node_id').pluck().all(snap.field_name) as string[])
    .filter(id => !now.value(id, oldName) && !now.empty(id, oldName));
}

export interface FieldValueConflict { node_id: string; file_path: string; current_summary: Record<string, unknown>; would_restore_summary: Record<string, unknown> }

/** The nodes an undo of these field changes would write, and those among them whose later value it would replace. */
export function fieldValuesToRestore(db: Database.Database, operation_id: string): { node_ids: string[]; conflicts: FieldValueConflict[] } {
  const names = db.prepare('SELECT field_name FROM undo_global_field_snapshots WHERE operation_id = ? AND was_new = 0').all(operation_id) as Array<{ field_name: string }>;
  const nodeIds: string[] = [];
  const conflicts: FieldValueConflict[] = [];
  const now = nodesNow(db);
  const summary = (field: string, value: NodeFieldRow | undefined): Record<string, unknown> =>
    value ? { [field]: reconstructValue(value as unknown as Parameters<typeof reconstructValue>[0]) } : {};
  for (const { field_name } of names) {
    const snap = readSnapshot(db, operation_id, field_name)!;
    nodeIds.push(...emptyToMoveBack(db, snap));
    for (const row of recordedValues(snap)) {
      const undo = undoOfValue(now, snap, row);
      const node_id = String(row.node_id);
      if (needsBrackets(now, snap, row)) nodeIds.push(node_id);
      if (undo === 'keep' || undo === 'raw_text') continue;
      nodeIds.push(node_id);
      if (undo !== 'conflict') continue;
      const oldName = snap.was_renamed_from ?? field_name;
      conflicts.push({
        node_id, file_path: now.path(node_id)!,
        current_summary: { ...summary(field_name, now.value(node_id, field_name)), ...summary(oldName, now.value(node_id, oldName)) },
        would_restore_summary: summary(oldName, row),
      });
    }
  }
  return { node_ids: nodeIds, conflicts };
}

/**
 * Restore one global-field snapshot. `vaultPath` lets undoing a creation read
 * a note's file where only the file shows whether a value is a link. The nodes in `leave`
 * keep the values they have.
 */
export function restoreGlobalFieldSnapshot(
  db: Database.Database,
  operation_id: string,
  fieldName: string,
  vaultPath?: string,
  leave: ReadonlySet<string> = new Set(),
): GlobalFieldRestoreFileAction | null {
  return db.transaction((): GlobalFieldRestoreFileAction | null => {
    const snap = readSnapshot(db, operation_id, fieldName);
    if (!snap) return null;

    const schemaClaims = JSON.parse(snap.schema_claims) as SchemaFieldClaimRow[];
    const nodeFields = recordedValues(snap);
    const currentSchemaNames = getSchemaNamesForField(db, snap.field_name);
    const schemaNames = unique([...schemaClaims.map(r => String(r.schema_name)), ...currentSchemaNames]);

    if (snap.was_new === 1) {
      // Creating a definition changes no note value, so its undo removes the
      // definition and its claims as delete-global-field does, and each note
      // keeps its value as an unmanaged field (#468). Deletion records link
      // brackets for a bare reference value; a value the note already had
      // before the definition, and still has, keeps its own raw text instead.
      const unchanged = nodeFields.filter(row => currentRowMatches(db, row));
      deleteGlobalField(db, snap.field_name);
      if (unchanged.length > 0) {
        const resetRaw = db.prepare('UPDATE node_fields SET value_raw_text = ? WHERE node_id = ? AND field_name = ?');
        for (const row of unchanged) resetRaw.run(keptRawText(db, row, vaultPath), row.node_id, row.field_name);
        // Re-derive the links from the raw text the notes have again.
        refreshTypedReferences(db, { kind: 'field', names: [snap.field_name] });
      }
      return { renderFieldsCatalog: true, schemaNames, nodeIds: [] };
    }

    // Only the notes the snapshot recorded are written, and only as `undoOfValue` says;
    // a value another note gained after the operation stays (#468). Any other note
    // keeps its value, so its file already holds it, even a value the restored
    // definition would not accept. A rewritten note keeps such values too (#499).
    const restoreName = snap.was_renamed_from ?? snap.field_name;
    const now = nodesNow(db);
    const emptied = emptyToMoveBack(db, snap);
    const written = [...emptied];
    const putBack: NodeFieldRow[] = [];
    const move = db.prepare('UPDATE node_fields SET field_name = ? WHERE node_id = ? AND field_name = ?');
    for (const row of nodeFields) {
      const nodeId = String(row.node_id);
      const undo = undoOfValue(now, snap, row);
      if (needsBrackets(now, snap, row) && !leave.has(nodeId)) written.push(nodeId);
      if (undo === 'keep' || (undo !== 'raw_text' && leave.has(nodeId))) continue;
      if (undo !== 'raw_text') written.push(nodeId);
      if (undo === 'move' && !sameValue(now.value(nodeId, snap.field_name), row, now.links(snap.field_name))) { move.run(restoreName, nodeId, snap.field_name); continue; }
      if (undo === 'conflict') db.prepare('DELETE FROM node_explicit_null_fields WHERE node_id = ? AND field_name = ?').run(nodeId, restoreName);
      putBack.push(row);
    }
    deleteNodeValues(db, unique([snap.field_name, restoreName]), putBack.map(row => String(row.node_id)));
    const moveEmpty = db.prepare('UPDATE node_explicit_null_fields SET field_name = ? WHERE node_id = ? AND field_name = ?');
    for (const nodeId of emptied) moveEmpty.run(restoreName, nodeId, snap.field_name);
    // Undoing a rename removes the new name's definition, so a value left under it keeps
    // its link as on delete-global-field.
    if (restoreName !== snap.field_name) deleteGlobalField(db, snap.field_name);
    deleteDefinition(db, restoreName);

    const globalField = snap.global_field ? JSON.parse(snap.global_field) as GlobalFieldRow : null;
    if (globalField) insertGlobalField(db, { ...globalField, name: restoreName });
    insertSchemaClaims(db, schemaClaims.map(row => ({ ...row, field: restoreName })));
    insertNodeFields(db, putBack.map(row => ({ ...row, field_name: restoreName })));
    refreshTypedReferences(db, { kind: 'field', names: [snap.field_name, restoreName] });
    relinkFields(db, nodeFields.map(row => String(row.node_id)), unique([snap.field_name, restoreName]), new Set(written));

    return { renderFieldsCatalog: true, schemaNames, nodeIds: unique(written), fieldNames: unique([snap.field_name, restoreName]) };
  })();
}

/**
 * Derive the links of these fields on these nodes again, as a write of each node would (#1040). On
 * reference policy 1 `refreshTypedReferences` does nothing: a changed definition reaches the graph
 * when the tool writes its nodes, and an undo writes their files only. Only a node in `written` loses
 * a link: a file left alone may show one typed into a text field, which its value doesn't tell.
 */
function relinkFields(db: Database.Database, nodeIds: readonly string[], fieldNames: readonly string[], written: ReadonlySet<string>): void {
  if (readReferencePolicyVersion(db) !== 1) return;
  const typesOf = db.prepare('SELECT schema_type FROM node_types WHERE node_id = ? ORDER BY sort_order').pluck();
  const valueOf = db.prepare('SELECT * FROM node_fields WHERE node_id = ? AND field_name = ?');
  const linksOf = db.prepare('SELECT id, target FROM relationships WHERE source_id = ? AND rel_type = ? AND context = ?');
  const remove = db.prepare('DELETE FROM relationships WHERE id = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO relationships (source_id, target, rel_type, context, resolved_target_id) VALUES (?, ?, ?, ?, ?)');
  const definitionsByTypes = new Map<string, Map<string, GlobalFieldDefinition>>();
  const lookup = new ResolutionLookup(db);
  for (const nodeId of nodeIds) {
    const types = typesOf.all(nodeId) as string[], key = JSON.stringify(types);
    const definitions = definitionsByTypes.get(key) ?? loadSchemaContext(db, types).globalFields;
    definitionsByTypes.set(key, definitions);
    for (const name of fieldNames) {
      const row = valueOf.get(nodeId, name) as Parameters<typeof reconstructValue>[0] & { value_raw_text: string | null } | undefined;
      const fields = createFieldMap<unknown>(), raw = createFieldMap<string>();
      if (row) fields[name] = reconstructValue(row);
      if (row && row.value_raw_text !== null && !definitions.has(name)) raw[name] = row.value_raw_text;
      const targets = new Set(deriveReferenceContexts(fields, '', definitions, raw, false).map(link => link.target));
      for (const link of linksOf.all(nodeId, name, name) as Array<{ id: number; target: string }>) {
        if (!targets.delete(link.target) && written.has(nodeId)) remove.run(link.id);
      }
      for (const target of targets) insert.run(nodeId, target, name, name, lookup.resolve(target)?.id ?? null);
    }
  }
}

function deleteDefinition(db: Database.Database, fieldName: string): void {
  db.prepare('DELETE FROM schema_field_claims WHERE field = ?').run(fieldName);
  db.prepare('DELETE FROM global_fields WHERE name = ?').run(fieldName);
}

function deleteNodeValues(db: Database.Database, fieldNames: string[], nodeIds: string[]): void {
  const remove = db.prepare('DELETE FROM node_fields WHERE node_id = ? AND field_name = ?');
  for (const nodeId of nodeIds) {
    for (const fieldName of fieldNames) remove.run(nodeId, fieldName);
  }
}

/**
 * The raw text an unchanged value keeps once its definition is gone. A bare
 * value has none, but while its field was a reference under policy 2 a render
 * of the note wrote it as a link without recording that (deletion has just
 * recorded brackets for it). Only the note's file tells whether one did, so
 * the value takes the raw text the file shows, read as the watcher reads it
 * (duplicate keys tolerated).
 */
function keptRawText(db: Database.Database, row: NodeFieldRow, vaultPath: string | undefined): string | null {
  const recorded = row.value_raw_text === null ? null : String(row.value_raw_text);
  const current = db.prepare('SELECT value_raw_text FROM node_fields WHERE node_id = ? AND field_name = ?')
    .get(row.node_id, row.field_name) as { value_raw_text: string | null } | undefined;
  if (recorded !== null || current?.value_raw_text == null || vaultPath === undefined) return recorded;
  const node = db.prepare('SELECT file_path FROM nodes WHERE id = ?').get(row.node_id) as { file_path: string } | undefined;
  const content = node ? readFileOrNull(safeVaultPath(vaultPath, node.file_path)) : null;
  if (content === null) return recorded;
  return extractRawFieldTexts(content)[String(row.field_name)] ?? null;
}

/** Whether the note still holds exactly the recorded value for the field. */
function currentRowMatches(db: Database.Database, row: NodeFieldRow): boolean {
  const current = nodesNow(db).value(row.node_id, String(row.field_name));
  return current !== undefined && NODE_FIELD_COLUMNS.every(col => current[col] === row[col]);
}

function insertGlobalField(db: Database.Database, row: GlobalFieldRow): void {
  const placeholders = GLOBAL_FIELD_COLUMNS.map(() => '?').join(', ');
  db.prepare(`
    INSERT INTO global_fields (${GLOBAL_FIELD_COLUMNS.join(', ')})
    VALUES (${placeholders})
  `).run(...GLOBAL_FIELD_COLUMNS.map(col =>
    (col === 'ai_guessable' || col === 'overrides_allowed_ai_guessable' || col === 'overrides_allowed_enum_groups')
      ? row[col] ?? 0
      : row[col] ?? null,
  ));
}

function insertSchemaClaims(db: Database.Database, rows: SchemaFieldClaimRow[]): void {
  const placeholders = SCHEMA_FIELD_CLAIM_COLUMNS.map(() => '?').join(', ');
  const insert = db.prepare(`
    INSERT INTO schema_field_claims (${SCHEMA_FIELD_CLAIM_COLUMNS.join(', ')})
    VALUES (${placeholders})
  `);
  for (const row of rows) insert.run(...SCHEMA_FIELD_CLAIM_COLUMNS.map(col => row[col] ?? null));
}

function insertNodeFields(db: Database.Database, rows: NodeFieldRow[]): void {
  const placeholders = NODE_FIELD_COLUMNS.map(() => '?').join(', ');
  const insert = db.prepare(`
    INSERT INTO node_fields (${NODE_FIELD_COLUMNS.join(', ')})
    VALUES (${placeholders})
  `);
  for (const row of rows) insert.run(...NODE_FIELD_COLUMNS.map(col => row[col]));
}

function getSchemaNamesForField(db: Database.Database, fieldName: string): string[] {
  return (db.prepare('SELECT DISTINCT schema_name FROM schema_field_claims WHERE field = ? ORDER BY schema_name')
    .all(fieldName) as Array<{ schema_name: string }>).map(r => r.schema_name);
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort();
}
