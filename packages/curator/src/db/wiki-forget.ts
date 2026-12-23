import type Database from 'better-sqlite3';
import { clearWikiControl } from './control.js';
import { deleteDeferredCreates } from './deferred-creates.js';
import { deleteEvidenceManifest } from './evidence-manifests.js';
import { deletePageNoteStates } from './page-note-states.js';
import { deletePageRequests } from './requests.js';
import { deleteStageCheckpoint } from './stage-checkpoints.js';
import { deleteTopicRefreshState } from './topic-refresh.js';
import { deleteWikiRoot } from './wiki-roots.js';

/**
 * Drops a wiki's registration and everything kept under its title, in one transaction, so nothing
 * of it applies if the title is registered again. Run history stays, and so do the vault's pages.
 */
export function forgetWiki(db: Database.Database, title: string): {
  removed: boolean; cleared: { paused: number; corrections: number; page_requests: number };
} {
  return db.transaction(() => {
    const removed = deleteWikiRoot(db, title);
    const control = clearWikiControl(db, title);
    const pageRequests = deletePageRequests(db, title);
    deleteTopicRefreshState(db, title);
    deleteEvidenceManifest(db, title);
    deletePageNoteStates(db, title);
    deleteDeferredCreates(db, title);
    deleteStageCheckpoint(db, title);
    return { removed, cleared: { ...control, page_requests: pageRequests } };
  })();
}
