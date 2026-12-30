import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { createSchema } from '../../src/db/schema.js';
import {
  addUndoTables,
  ensureMetaTable,
  addNodeTypesSortOrder,
  addSchemaUndoSnapshots,
  addGlobalFieldUndoSnapshots,
  addUndoLinkBindings,
  addUndoMemorySources,
  addUndoMemorySubjects,
  addUiHints,
  upgradeToMemories,
  upgradeToMemoriesV2,
  upgradeToMemoriesV3,
  upgradeToMemoryNoteReceipts,
  upgradeToMemoryHistory,
  upgradeToMemoryChangedBy,
  upgradeToMemoryOwnerWord,
  upgradeToMemorySources, upgradeToMemoriesForQuestions, upgradeToMemoryChecks,
  upgradeToMemorySubjects,
  upgradeToMemoryMergeScores,
  upgradeToProvenance,
  upgradeToWikiStatusVersions,
  upgradeToWikiEvidenceSnapshots,
  upgradeToFallbackEvents,
  upgradeToNotDuplicates,
} from '../../src/db/migrate.js';

export function createTestDb(options: { verbose?: (message?: unknown) => void } = {}): Database.Database {
  const db = new Database(':memory:', options);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  sqliteVec.load(db);
  migrateTestDb(db);
  return db;
}

/** The tables a start makes or brings up to date. */
export function migrateTestDb(db: Database.Database): void {
  createSchema(db);
  addUndoTables(db);
  addNodeTypesSortOrder(db);
  addSchemaUndoSnapshots(db);
  addGlobalFieldUndoSnapshots(db);
  addUndoLinkBindings(db);
  addUndoMemorySubjects(db);
  addUndoMemorySources(db);
  addUiHints(db);
  // registerAllTools always registers the memories tools (per the durable-memories
  // design, they run even without an embedder), so every test DB needs these
  // tables to exist by the time registration happens — mirrors src/index.ts's
  // production startup chain, which runs this migration unconditionally too.
  upgradeToMemories(db);
  upgradeToMemoriesV2(db);
  upgradeToMemoriesV3(db);
  upgradeToMemoryNoteReceipts(db);
  upgradeToMemoryHistory(db);
  upgradeToMemoryChangedBy(db);
  upgradeToMemoryOwnerWord(db);
  upgradeToMemoriesForQuestions(db);
  upgradeToMemoryChecks(db);
  upgradeToMemorySources(db);
  upgradeToMemorySubjects(db);
  upgradeToMemoryMergeScores(db);
  ensureMetaTable(db);
  upgradeToProvenance(db);
  upgradeToWikiStatusVersions(db);
  upgradeToWikiEvidenceSnapshots(db);
  upgradeToFallbackEvents(db);
  upgradeToNotDuplicates(db);
}
