// src/global-fields/merge.ts
//
// Merging one field into another (#1013): "attendees" into "people involved". A rename can't do it,
// because the other name is in use. Each node's value moves to the kept field, lists are joined, and
// where only one of two values can stay it is the kept field's. What would be lost is listed first.

import type Database from 'better-sqlite3';
import { boardsNaming } from '../boards/field-names.js';
import { readReferencePolicyVersion } from '../db/reference-policy-version.js';
import { assertFieldGuessCandidateIdentityBudget } from '../field-guess/candidate-contract.js';
import { isBlank } from '../field-guess/file-held.js';
import { createFieldMap } from '../fields/field-map.js';
import { cleanFieldValue } from '../parser/frontmatter.js';
import { linksInWritten, rawFieldText } from '../parser/raw-field-texts.js';
import type { YamlValue } from '../parser/types.js';
import { writtenItems } from '../pipeline/carried-raw-text.js';
import { executeMutation } from '../pipeline/execute.js';
import { indexedContentHash } from '../pipeline/file-as-indexed.js';
import { readFileIfExists } from '../pipeline/file-writer.js';
import { keptFileFields, readFileFields, type FileField } from '../pipeline/kept-file-fields.js';
import { byPath } from '../pipeline/link-rewrite.js';
import { loadNodeState, type LoadedNodeState } from '../pipeline/node-state.js';
import { safeVaultPath } from '../pipeline/safe-path.js';
import { loadSchemaContext } from '../pipeline/schema-context.js';
import { catalogIdentity, sameCatalogIdentity, shareCatalogs } from '../pipeline/shared-catalogs.js';
import { buildReferenceCatalog, resolveRelationship } from '../resolver/relationship-policy.js';
import { linkAnchor } from '../resolver/resolve.js';
import { describeRelationshipViews } from '../rollups/definitions.js';
import { renameRelationshipViewFields } from '../rollups/mutation.js';
import { settingsNoteDomain } from '../settings/hook.js';
import { buildFileContext } from '../schema/propagate.js';
import { getVaultSettings } from '../settings/vault.js';
import { VAULT_FIELD_KEYS } from '@vault/settings-registry';
import type { SyncLogger } from '../sync/sync-logger.js';
import type { WriteLockManager } from '../sync/write-lock.js';
import { captureGlobalFieldSnapshot } from '../undo/global-field-snapshot.js';
import { mergeFieldClaims } from '../validation/merge.js';
import type { EffectiveField, EffectiveFieldSet, GlobalFieldDefinition } from '../validation/types.js';
import type { FileContext } from '../validation/resolve-default.js';
import { validateEffectiveFieldValue } from '../validation/validate.js';
import { assertNotTypeKey, deleteGlobalField, getGlobalField } from './crud.js';

/**
 * What the merge does with one node that has the old field:
 * - `moved`: the kept field was not there or empty, and takes the value, or it has the same name as text and takes the link;
 * - `joined`: both hold values of a list, and the kept field takes those it lacks;
 * - `already_there`: the kept field holds the value;
 * - `empty`: the old field has no value;
 * - `differing`: the kept field holds one value, or one it doesn't allow, and the old field another, which goes;
 * - `uncoercible`: the kept field can't hold the old field's value, which goes.
 */
type Outcome = 'moved' | 'joined' | 'already_there' | 'empty' | 'differing' | 'uncoercible';

interface MergedNode {
  node_id: string;
  title: string;
  file_path: string;
  outcome: Outcome;
  /** The old field's value. */
  from: unknown;
  /** The kept field's value afterwards; null when it has none. */
  to: unknown;
  /** Why the kept field can't hold the value. */
  reason?: string;
  /** What to write. */
  state: LoadedNodeState;
  empties: boolean;
}

/** A node the merge changes, as a reply names it. */
export interface MergeListing { node_id: string; title: string; file_path: string; from: unknown; to: unknown; reason?: string }

/** `name` is a saved rollup's or relation's of `type`. */
export interface StoppedFigure { type: string; saved: 'rollup' | 'relation'; name: string; label: string | null; reason: string }

export interface FieldMergeReport {
  old_name: string;
  new_name: string;
  affected_nodes: number;
  moved: number;
  joined: number;
  already_there: number;
  empty: number;
  /** The kept field's value stays and the old one goes. */
  differing: { count: number; nodes: MergeListing[] };
  /** The kept field can't hold the value: it goes, and only when the caller agrees. */
  uncoercible: { count: number; nodes: MergeListing[] };
  /** Some of the nodes whose value moves or joins. */
  preview: MergeListing[];
  /** Nodes that have only the kept field, of a type that gains it: their value is written as the type's field, a name as a link. */
  also_written: number;
  /** Settings nodes and the Engine's own nodes that have the old field: they keep it. */
  left_alone: number;
  /** The types that had the old field. `dropped_settings` are its settings there, which don't go along. */
  types: Array<{ type: string; had_both: boolean; dropped_settings: string[] }>;
  /** Saved figures, and relations they can be made of, that work now and can't with the kept field. */
  stops_working: StoppedFigure[];
  /** What still names the old field afterwards. */
  old_name_used_by: { boards: Array<{ id: string; name: string }>; vault_map: string[] };
}

/** How many nodes each list names. */
export const LISTED_NODES = 200;
const PREVIEWED_NODES = 20;

export interface FieldMergeRequest {
  oldName: string;
  keptName: string;
  /** Agrees to remove the values the kept field can't hold. */
  discardUncoercible: boolean;
}

/** A merge that would remove values the kept field can't hold, which the caller has not agreed to. */
export class FieldMergeRefusedError extends Error {
  constructor(readonly report: FieldMergeReport) {
    const { count } = report.uncoercible;
    super(`Nothing was merged. ${count} ${count === 1 ? 'node has a value' : 'nodes have values'} in '${report.old_name}' that '${report.new_name}' can't hold. `
      + 'Set discard_uncoercible: true to remove those values and merge the rest.');
    this.name = 'FieldMergeRefusedError';
  }
}

const holdsLinks = (field: GlobalFieldDefinition): boolean => field.field_type === 'reference' || field.list_item_type === 'reference';

/** One item of a value: as the database holds it, and as a file shows it. `made` marks a link the merge makes of a plain name. */
interface Item { value: unknown; written: unknown; made?: true }

function itemsOf(state: LoadedNodeState, field: string): Item[] {
  const value = Object.hasOwn(state.currentFields, field) && !state.explicitNullFields.has(field) ? state.currentFields[field] : null;
  if (isBlank(value)) return [];
  const values = Array.isArray(value) ? value : [value];
  const raw = state.rawFieldTexts[field];
  const written = (raw === undefined ? null : writtenItems(values, raw)) ?? values;
  return values.map((item, i) => ({ value: item, written: written[i] })).filter(item => !isBlank(item.value));
}

/** The items as links, one for each: a text that is only links gives those, and any other text becomes one. */
function asLinks(items: readonly Item[]): Item[] | string {
  const links: Item[] = [];
  for (const { value, written } of items) {
    const found = typeof written === 'string' ? linksInWritten(written) : [];
    if (found.length === 0) {
      links.push({ value, written: `[[${String(value).trim()}]]`, made: true });
      continue;
    }
    if (/[^\s,;]/.test((written as string).replace(/\[\[[^\]]*\]\]/g, ''))) return `"${written as string}" has other text beside its link`;
    for (const { target, alias } of found) links.push({ value: target, written: `[[${target}${alias === null ? '' : `|${alias}`}]]` });
  }
  return links;
}

/** A node as it is before the merge. The two fields' raw texts are what its file shows. */
interface NodeBefore {
  nodeId: string;
  state: LoadedNodeState;
  /** By field, the text only its file holds. */
  typed: ReadonlyMap<string, FileField>;
  /** The times a date written as $ctime or $mtime stands for. */
  fileCtx: FileContext;
}

/** The kept field on nodes of the same types: its definition, and whether one of the types has it. */
interface KeptField { field: EffectiveField; claimed: boolean }

const isLink = ({ written, made }: Item): boolean => !made && typeof written === 'string' && linksInWritten(written).length > 0;

/** Items as the kept field takes them, or why it can't. */
type Fit = { items: Item[] } | { reason: string };

function fitted(items: readonly Item[], { field }: KeptField, fileCtx: FileContext): Fit {
  const definition = field.global_field;
  const given = holdsLinks(definition) ? asLinks(items) : [...items];
  if (typeof given === 'string') return { reason: given };
  const isList = definition.field_type === 'list';
  if (!isList && given.length > 1) return { reason: `It has ${given.length} values, and '${field.field}' takes one` };
  const checked = validateEffectiveFieldValue(field.field, isList ? given.map(item => item.value) : given[0]!.value, field, fileCtx);
  if (!checked.ok) {
    // A list is refused with a count of its items that don't fit: each one's own reason says more.
    const items = (checked.issue.details as { element_errors?: Array<{ reason: string }> } | undefined)?.element_errors;
    return { reason: items ? items.map(item => item.reason).join('; ') : checked.issue.message };
  }
  const values = isList ? checked.coerced.value as unknown[] : [checked.coerced.value];
  // A text keeps the links written in it. Anything else is written as the field takes it: a number as text, say.
  const itemType = isList ? definition.list_item_type : definition.field_type;
  const keepsLinks = itemType === null || itemType === 'string' || itemType === 'reference';
  return { items: values.map((value, i) => ({ ...given[i]!, value, written: keepsLinks && typeof given[i]!.written === 'string' ? given[i]!.written : value })) };
}

/** Put the items in the kept field, as a write takes them. Returns the field's value. */
function storeItems({ currentFields, rawFieldTexts }: Pick<LoadedNodeState, 'currentFields' | 'rawFieldTexts'>, items: readonly Item[], { field, claimed }: KeptField): unknown {
  const isList = field.global_field.field_type === 'list';
  const written = isList ? items.map(item => item.written) : items[0]!.written;
  const value = isList ? items.map(item => item.value) : items[0]!.value;
  const raw = claimed ? null : rawFieldText(written);
  if (raw !== null) rawFieldTexts[field.field] = raw;
  else delete rawFieldTexts[field.field];
  // A type's link field is written with its brackets, and a type's text as it is.
  currentFields[field.field] = raw !== null ? cleanFieldValue(written as YamlValue) : claimed && !holdsLinks(field.global_field) ? written : value;
  return value;
}

/** Put the kept field's own items back as a write takes them. Returns whether they fit the field. */
function storeOwn(state: Pick<LoadedNodeState, 'currentFields' | 'rawFieldTexts'>, own: readonly Item[], fit: Fit, kept: KeptField): boolean {
  if (!('reason' in fit)) {
    storeItems(state, fit.items, kept);
    return true;
  }
  // A value that was there and doesn't fit stays as the file shows it: a type's link field has no raw text to keep its links.
  const name = kept.field.field;
  if (kept.claimed && own.some(isLink)) state.currentFields[name] = Array.isArray(state.currentFields[name]) ? own.map(item => item.written) : own[0]!.written;
  return false;
}

/**
 * The text a node's file shows in a field that never took it, such as "TBD" in a date field (#501). It is
 * what the owner sees there, so the merge takes it for the field's value.
 */
function typedTexts(vaultPath: string, state: LoadedNodeState, effectiveFields: EffectiveFieldSet): Map<string, FileField> {
  return keptFileFields(readFileFields(readFileIfExists(safeVaultPath(vaultPath, state.file_path))),
    { stored: state.currentFields, touched: [], explicitNull: state.explicitNullFields, effectiveFields, keepUnstored: true });
}

/**
 * A node with the fields' raw texts as its file shows them. The database keeps only the bare name of a link
 * in a type's own link field, and which files show brackets there depends on more than the field.
 */
function readNode(db: Database.Database, vaultPath: string, nodeId: string, fields: readonly string[], fieldsOf: (types: string[]) => EffectiveFieldSet): NodeBefore {
  const state = loadNodeState(db, nodeId)!;
  const typed = typedTexts(vaultPath, state, fieldsOf(state.types));
  const rawFieldTexts = createFieldMap(state.rawFieldTexts);
  for (const { name, raw } of readFileFields(readFileIfExists(safeVaultPath(vaultPath, state.file_path)))) {
    const text = fields.includes(name) && !typed.has(name) ? rawFieldText(raw) : null;
    if (text !== null) rawFieldTexts[name] = text;
  }
  return { nodeId, state: { ...state, rawFieldTexts }, typed, fileCtx: buildFileContext(db, vaultPath, nodeId, state.file_path) };
}

function mergeNode({ nodeId, state: stored, typed, fileCtx }: NodeBefore, { oldName, keptName }: FieldMergeRequest, kept: KeptField, sameItem: (item: Item) => unknown): MergedNode {
  const definition = kept.field.global_field;
  const typedOld = typed.get(oldName), typedKept = typed.get(keptName);
  const state = typedOld === undefined ? stored : withTyped(stored, typedOld);
  const isList = definition.field_type === 'list';
  const old = itemsOf(state, oldName);
  const ownItems = itemsOf(typedKept === undefined ? state : withTyped(state, typedKept), keptName);
  // As the kept field takes them: before a type had it, its values were stored as they were typed, a number as text, say.
  const ownFit = typedKept === undefined && ownItems.length > 0 ? fitted(ownItems, kept, fileCtx) : null;
  const own = ownFit !== null && 'items' in ownFit ? ownFit.items : ownItems;
  const currentFields = createFieldMap(state.currentFields);
  const rawFieldTexts = createFieldMap(state.rawFieldTexts);
  delete currentFields[oldName];
  delete rawFieldTexts[oldName];
  const before = typedKept !== undefined ? typedKept.value : Object.hasOwn(currentFields, keptName) ? currentFields[keptName] : null;
  const node = {
    node_id: nodeId, title: state.title, file_path: state.file_path, from: old.length === 0 ? null : state.currentFields[oldName], to: before,
    state: { ...state, currentFields, rawFieldTexts },
    // An empty old field leaves the kept one there and empty, unless it was there already.
    empties: old.length === 0 && before === null && !state.explicitNullFields.has(keptName),
  };
  // The type may have gained the field, and then its value is stored another way.
  if (ownFit !== null) storeOwn({ currentFields, rawFieldTexts }, ownItems, ownFit, kept);
  if (old.length === 0) return { ...node, outcome: 'empty' };
  const fit = fitted(old, kept, fileCtx);
  if ('reason' in fit) return { ...node, outcome: 'uncoercible', reason: fit.reason };

  const held = new Map(own.map(item => [sameItem(item), item]));
  const added: Item[] = own.length === 0 ? fit.items : [];
  let gainsLink = false;
  for (const item of own.length === 0 ? [] : fit.items) {
    const there = held.get(sameItem(item));
    if (there === undefined) {
      held.set(sameItem(item), item);
      added.push(item);
    } else if (isLink(item) && !isLink(there)) {
      // The same name, and only the old field has it as a link: the kept one takes the link.
      there.written = item.written;
      gainsLink = true;
    }
  }
  if (added.length === 0 && !gainsLink) return { ...node, outcome: 'already_there' };
  // One value stays, and so does one the kept field doesn't allow, which nothing can be joined with.
  const misfit = typedKept !== undefined || (ownFit !== null && 'reason' in ownFit);
  if (misfit || (!isList && own.length > 0 && added.length > 0)) return { ...node, outcome: 'differing' };

  const items = [...own, ...added];
  const value = storeItems({ currentFields, rawFieldTexts }, items, kept);
  return { ...node, to: value, outcome: own.length === 0 || !isList ? 'moved' : 'joined' };
}

const withTyped = (state: LoadedNodeState, { name, value, raw }: FileField): LoadedNodeState => {
  const currentFields = createFieldMap(state.currentFields), rawFieldTexts = createFieldMap(state.rawFieldTexts);
  currentFields[name] = value;
  const text = rawFieldText(raw);
  if (text === null) delete rawFieldTexts[name];
  else rawFieldTexts[name] = text;
  return { ...state, currentFields, rawFieldTexts };
};

/** What a type sets for itself on a field, as its page names it. */
const CLAIM_SETTINGS: ReadonlyArray<[column: string, setting: string]> = [
  ['label', 'label'], ['description', 'description'], ['required_override', 'required'], ['default_value_overridden', 'default_value'],
  ['enum_values_override', 'enum_values'], ['enum_groups_override', 'enum_groups'], ['ai_guessable_override', 'ai_guessable'],
];

/** Give each type that has the old field the kept one in its place, unless it has that too. */
function moveClaims(db: Database.Database, oldName: string, keptName: string): FieldMergeReport['types'] {
  const claims = db.prepare('SELECT * FROM schema_field_claims WHERE field = ? ORDER BY schema_name').all(oldName) as Array<Record<string, unknown> & { schema_name: string }>;
  const hasKept = db.prepare('SELECT 1 FROM schema_field_claims WHERE schema_name = ? AND field = ?');
  const add = db.prepare('INSERT INTO schema_field_claims (schema_name, field, sort_order) VALUES (?, ?, ?)');
  const remove = db.prepare('DELETE FROM schema_field_claims WHERE schema_name = ? AND field = ?');
  return claims.map(claim => {
    const had_both = hasKept.get(claim.schema_name, keptName) !== undefined;
    if (!had_both) add.run(claim.schema_name, keptName, claim.sort_order);
    remove.run(claim.schema_name, oldName);
    return { type: claim.schema_name, had_both, dropped_settings: CLAIM_SETTINGS.filter(([column]) => claim[column] !== (column === 'default_value_overridden' ? 0 : null)).map(([, setting]) => setting) };
  });
}

/** Settings nodes and the nodes the Engine writes: it reads and writes their fields by name. */
const isEngineOwn = (state: LoadedNodeState): boolean => settingsNoteDomain(state.file_path) !== null || Object.hasOwn(state.currentFields, 'vault_engine_projection');

function nodesWithField(db: Database.Database, field: string): string[] {
  return db.prepare(`SELECT node_id FROM node_fields WHERE field_name = ? UNION SELECT node_id FROM node_explicit_null_fields WHERE field_name = ? ORDER BY node_id`)
    .pluck().all(field, field) as string[];
}

/**
 * The nodes whose file alone holds a value for the field: text it refused, where the node had no value
 * before. A field refuses text only on a node of a type that has it, so only those nodes' files are read.
 */
function nodesWithFieldInFileOnly(db: Database.Database, vaultPath: string, field: string, fieldsOf: (types: string[]) => EffectiveFieldSet): string[] {
  const candidates = db.prepare(`
    SELECT DISTINCT n.id, n.file_path FROM nodes n JOIN node_types t ON t.node_id = n.id JOIN schema_field_claims c ON c.schema_name = t.schema_type
    WHERE c.field = @field AND NOT EXISTS (SELECT 1 FROM node_fields WHERE node_id = n.id AND field_name = @field)
      AND NOT EXISTS (SELECT 1 FROM node_explicit_null_fields WHERE node_id = n.id AND field_name = @field)
  `).all({ field }) as Array<{ id: string; file_path: string }>;
  return candidates.filter(({ id, file_path }) => {
    if (!readFileIfExists(safeVaultPath(vaultPath, file_path))?.includes(field)) return false;
    const state = loadNodeState(db, id)!;
    return typedTexts(vaultPath, state, fieldsOf(state.types)).has(field);
  }).map(({ id }) => id);
}

/** The fields each set of types has, read once per set. */
function fieldsOfTypes(db: Database.Database): (types: string[]) => EffectiveFieldSet {
  const known = new Map<string, EffectiveFieldSet>();
  return types => {
    const key = JSON.stringify(types);
    let fields = known.get(key);
    if (fields === undefined) {
      const { claimsByType, globalFields } = loadSchemaContext(db, types);
      const merged = mergeFieldClaims(types, claimsByType, globalFields);
      fields = merged.ok ? merged.effective_fields : merged.partial_fields;
      known.set(key, fields);
    }
    return fields;
  };
}

/**
 * What makes two links the same: the node they lead to in the kept field, whose own rules may pick another
 * node for a name than another field would, and the heading in it. A name no node has is the same in any
 * case, as it would be for a node made later.
 */
function linkIdentity(db: Database.Database, { name, reference_target }: GlobalFieldDefinition): (target: string) => string {
  const version = readReferencePolicyVersion(db);
  const catalog = buildReferenceCatalog(db);
  return target => {
    const found = resolveRelationship(catalog, { rawTarget: target, context: { origin: 'field', field: name, requiredType: reference_target } }, version);
    if (found.status === 'resolved') return found.targetId + linkAnchor(target);
    return found.reason === 'missing' ? target.normalize('NFC').toLowerCase() : target;
  };
}

/** The saved rollups and relations of each type, by whether they can be worked out. */
function savedFigures(db: Database.Database, types: readonly string[]): Array<StoppedFigure & { works: boolean }> {
  return types.flatMap(type => {
    const { rollups, relations } = describeRelationshipViews(db, type);
    return [['rollup', rollups] as const, ['relation', relations] as const].flatMap(([saved, entries]) => entries.map(({ definition, state, error }) =>
      ({ type, saved, name: definition.name, label: definition.label ?? null, reason: error ?? '', works: state === 'valid' })));
  });
}

const listing = ({ node_id, title, file_path, from, to, reason }: MergedNode): MergeListing =>
  ({ node_id, title, file_path, from, to, ...(reason === undefined ? {} : { reason }) });

export interface FieldMergeContext {
  writeLock: WriteLockManager;
  vaultPath: string;
  syncLogger?: SyncLogger;
  operationId: string;
  fsRollback: { push(undo: () => void): void };
}

export interface FieldMergeResult {
  report: FieldMergeReport;
  /** Types whose saved files the merge changes; those in `rollupSchemas` had a saved figure that names the field. */
  schemas: string[];
  rollupSchemas: string[];
  changedNodeIds: string[];
}

/**
 * Merge `oldName` into the defined field `keptName`. Runs inside the caller's transaction, which a
 * preview rolls back: `write: false` finds what would happen and writes no node.
 *
 * The nodes' own snapshots undo their values, and know a node changed since. The fields' snapshots
 * undo the definitions and which types have them.
 */
export function mergeGlobalField(db: Database.Database, request: FieldMergeRequest, ctx: FieldMergeContext, write: boolean): FieldMergeResult {
  const { oldName, keptName, discardUncoercible } = request;
  assertNotTypeKey(oldName);
  if (oldName === keptName) throw new Error(`'${oldName}' can't be merged into itself`);
  const definition = getGlobalField(db, keptName);
  if (!definition) throw new Error(`Global field '${keptName}' not found. A field can only be merged into one that is defined.`);
  const oldIsDefined = getGlobalField(db, oldName) !== null;
  // As the nodes are now: which text a field never took depends on the fields their types have.
  const fieldsBefore = fieldsOfTypes(db);
  const nodeIds = [...nodesWithField(db, oldName), ...nodesWithFieldInFileOnly(db, ctx.vaultPath, oldName, fieldsBefore)];
  if (!oldIsDefined && nodeIds.length === 0) throw new Error(`No field is named '${oldName}', and no node has one`);

  const nodesBefore = nodeIds.map(nodeId => readNode(db, ctx.vaultPath, nodeId, [oldName, keptName], fieldsBefore)).filter(({ state }) => !isEngineOwn(state));

  let types: FieldMergeReport['types'] = [];
  let rollupSchemas: string[] = [];
  let stopsWorking: StoppedFigure[] = [];
  if (oldIsDefined) {
    captureGlobalFieldSnapshot(db, ctx.operationId, oldName, { was_deleted: true, definition_only: true });
    // The kept field's snapshot holds which types had it, so it is needed only when some gain it.
    if (db.prepare('SELECT 1 FROM schema_field_claims WHERE field = ?').get(oldName)) {
      captureGlobalFieldSnapshot(db, ctx.operationId, keptName, { definition_only: true });
    }
    const figure = ({ type, saved, name }: StoppedFigure): string => JSON.stringify([type, saved, name]);
    const worked = new Set(savedFigures(db, db.prepare('SELECT name FROM schemas').pluck().all() as string[]).filter(({ works }) => works).map(figure));
    types = moveClaims(db, oldName, keptName);
    // After the claims: an undo puts a type's snapshot back before the fields, and it can't name one that is gone.
    rollupSchemas = renameRelationshipViewFields(db, oldName, keptName, ctx.operationId);
    stopsWorking = savedFigures(db, rollupSchemas).filter(entry => !entry.works && worked.has(figure(entry))).map(({ works: _works, ...entry }) => entry);
  }

  const fieldsAfter = fieldsOfTypes(db);
  const keptField = (nodeTypes: string[]): KeptField => {
    const field = fieldsAfter(nodeTypes).get(keptName);
    return { field: field ?? { field: keptName, global_field: definition } as EffectiveField, claimed: field !== undefined };
  };
  const linked = holdsLinks(definition) ? linkIdentity(db, definition) : null;
  const sameItem = ({ value }: Item): unknown => linked ? linked(String(value)) : JSON.stringify(cleanFieldValue(value as YamlValue));
  const nodes = nodesBefore.map(node => mergeNode(node, request, keptField(node.state.types), sameItem));
  const others = nodesGainingField(db, ctx.vaultPath, keptName, types.filter(({ had_both }) => !had_both).map(({ type }) => type), new Set(nodeIds), fieldsAfter, keptField);

  const of = (outcome: Outcome): MergedNode[] => byPath(nodes.filter(node => node.outcome === outcome));
  const listed = (outcome: Outcome): { count: number; nodes: MergeListing[] } => ({ count: of(outcome).length, nodes: of(outcome).slice(0, LISTED_NODES).map(listing) });
  const vault = getVaultSettings(db);
  const report: FieldMergeReport = {
    old_name: oldName, new_name: keptName, affected_nodes: nodes.length,
    moved: of('moved').length, joined: of('joined').length, already_there: of('already_there').length, empty: of('empty').length,
    differing: listed('differing'), uncoercible: listed('uncoercible'),
    preview: [...of('joined'), ...of('moved')].slice(0, PREVIEWED_NODES).map(listing),
    also_written: others.length, left_alone: nodeIds.length - nodes.length, types, stops_working: stopsWorking,
    old_name_used_by: { boards: boardsNaming(db, oldName), vault_map: VAULT_FIELD_KEYS.filter(key => vault[key] === oldName) },
  };
  const result: FieldMergeResult = { report, schemas: types.map(({ type }) => type), rollupSchemas, changedNodeIds: [] };
  if (!write) return result;
  if (report.uncoercible.count > 0 && !discardUncoercible) throw new FieldMergeRefusedError(report);

  writeNodes(db, nodes, others, request, ctx);
  result.changedNodeIds = [...nodes, ...others].map(node => node.node_id);
  if (oldIsDefined) deleteGlobalField(db, oldName);
  assertFieldGuessCandidateIdentityBudget(db);
  return result;
}

/**
 * The nodes that have the kept field and not the old one, and whose types have it only since the merge, with
 * the value as the type's field writes it. One whose value doesn't fit is left out: it keeps its file as it is.
 */
function nodesGainingField(
  db: Database.Database, vaultPath: string, field: string, types: readonly string[], merged: ReadonlySet<string>,
  fieldsOf: (types: string[]) => EffectiveFieldSet, keptField: (types: string[]) => KeptField,
): NodeToWrite[] {
  if (types.length === 0) return [];
  const hadIt = new Set((db.prepare('SELECT schema_name FROM schema_field_claims WHERE field = ?').pluck().all(field) as string[]).filter(type => !types.includes(type)));
  const ids = db.prepare(`
    SELECT DISTINCT f.node_id FROM node_fields f JOIN node_types t ON t.node_id = f.node_id
    WHERE f.field_name = ? AND t.schema_type IN (${types.map(() => '?').join(', ')}) ORDER BY 1
  `).pluck().all(field, ...types) as string[];
  return ids.filter(id => !merged.has(id)).flatMap(node_id => {
    const { state, typed, fileCtx } = readNode(db, vaultPath, node_id, [field], fieldsOf);
    const own = itemsOf(state, field);
    if (state.types.some(type => hadIt.has(type)) || isEngineOwn(state) || typed.has(field) || own.length === 0) return [];
    const kept = keptField(state.types);
    const currentFields = createFieldMap(state.currentFields), rawFieldTexts = createFieldMap(state.rawFieldTexts);
    return storeOwn({ currentFields, rawFieldTexts }, own, fitted(own, kept, fileCtx), kept) ? [{ node_id, state: { ...state, currentFields, rawFieldTexts } }] : [];
  });
}

interface NodeToWrite { node_id: string; state: LoadedNodeState }

function writeNodes(db: Database.Database, merged: readonly MergedNode[], others: readonly NodeToWrite[], { oldName, keptName }: FieldMergeRequest, ctx: FieldMergeContext): void {
  const log = db.prepare('INSERT INTO edits_log (node_id, timestamp, event_type, details) VALUES (?, ?, ?, ?)');
  let shared = shareCatalogs(db);
  const write = (node_id: string, state: LoadedNodeState, touched: { touchedFields: string[]; authoredNullFields?: string[] }): void => {
    const identity = catalogIdentity(db, node_id);
    // Every node changes or none does: one whose file holds a save the Engine hasn't read refuses the merge (#855).
    executeMutation(db, ctx.writeLock, ctx.vaultPath, {
      source: 'tool', node_id, file_path: state.file_path, title: state.title, types: state.types,
      fields: state.currentFields, body: state.body, raw_field_texts: state.rawFieldTexts,
      ...touched,
      linkRewrite: true, expectedDiskContentHash: indexedContentHash(db, node_id), ...shared,
    }, ctx.syncLogger, { operation_id: ctx.operationId }, ctx.fsRollback);
    // The catalogs hold each node's title and aliases, and the merge may write an alias.
    if (!sameCatalogIdentity(identity, catalogIdentity(db, node_id))) shared = shareCatalogs(db);
  };
  for (const { node_id, state } of others) write(node_id, state, { touchedFields: [keptName] });
  for (const { node_id, state, outcome, from, reason, empties } of merged) {
    write(node_id, state, {
      touchedFields: outcome === 'moved' || outcome === 'joined' || empties ? [oldName, keptName] : [oldName],
      ...(empties ? { authoredNullFields: [keptName] } : {}),
    });
    if (outcome !== 'differing' && outcome !== 'uncoercible') continue;
    log.run(node_id, Date.now(), 'value-removed', JSON.stringify({
      source: 'tool', trigger: `rename-global-field: ${oldName} merged into ${keptName}`, field: oldName, removed_value: from,
      reason: reason ?? `'${keptName}' has another value`,
    }));
  }
}
