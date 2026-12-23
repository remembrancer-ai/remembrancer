import type Database from 'better-sqlite3';
import { activeCorrections, addCorrection } from './db/control.js';
import { forgetDossier, getDossier, listDossiers, moveDossier, type DossierRecord } from './db/dossiers.js';
import { forgetWiki } from './db/wiki-forget.js';
import { getWikiRoot, projectWikiRoots, type WikiRootRow } from './db/wiki-roots.js';
import type { Engine } from './engine.js';

/**
 * Clears up after notes that `merge-nodes` folded into another note (#883). The Engine has settled
 * the pages: the kept note has one wiki. What is left is the Curator's own record of the merged
 * note, which is keyed to a note that is gone:
 *
 * - A project wiki's registration is dropped, with its pause flag and page requests. Its active
 *   corrections go to the kept project: the owner wrote those, and the notes they are about are
 *   that project's now.
 * - A dossier's record moves while its page is still there, and is dropped when it is not.
 *
 * A registration is never moved, even where the merged project's pages became the kept project's
 * wiki (owner, 2026-12-16): `create-project-wiki` registers that one and finds the pages. Moving
 * the registration, its requests and its pause correctly took more and more code for a case that
 * keeping the project with the wiki avoids.
 *
 * Only a deletion the Engine logged as a merge counts. A note that is gone for any other reason
 * keeps its registration, as before: a sync fault can delete a note and bring it back, and
 * `remove-wiki` is there for the rest. That includes a merge made in Obsidian, which the Engine
 * sees as a deletion and some edits.
 */

type MergeEngine = Pick<Engine, 'listNotesById' | 'mergedInto'>;

/** A merged note can itself have been merged since. */
const MAX_HOPS = 10;

interface KeptNote { readonly id: string; readonly title: string }

export async function followMergedNotes(deps: { engine: MergeEngine; db: Database.Database }, log: (line: string) => void): Promise<void> {
  const { engine, db } = deps;
  try {
    const roots = projectWikiRoots(db).filter(root => root.root_node_id !== null);
    const dossiers = listDossiers(db);
    const ids = [...new Set([...roots.map(root => root.root_node_id!), ...dossiers.map(record => record.nodeId)])];
    if (ids.length === 0) return;
    const there = new Set((await engine.listNotesById(ids)).map(note => note.id));
    for (const id of ids) {
      const kept = there.has(id) ? null : await keptNote(engine, id);
      if (kept === null) continue;
      for (const root of roots) if (root.root_node_id === id) log(dropWiki(db, root, kept));
      for (const record of dossiers) {
        if (record.nodeId !== id) continue;
        const pageThere = record.homeId !== null && (await engine.listNotesById([record.homeId])).length > 0;
        log(followDossier(db, record, kept, pageThere));
      }
    }
  } catch (err) {
    // Best-effort, and tried again at the next check: an unreachable Engine changes nothing here.
    console.warn(`[curator] merged notes not followed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The note a merged note's content is in now, or null when it was not merged or that note is gone too. */
async function keptNote(engine: MergeEngine, id: string): Promise<KeptNote | null> {
  let current = id;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const next = await engine.mergedInto(current);
    if (next === null) return null;
    const [note] = await engine.listNotesById([next]);
    if (note) return note.title ? { id: note.id, title: note.title } : null;
    current = next;
  }
  return null;
}

/** Returns the line to log. */
function dropWiki(db: Database.Database, root: WikiRootRow, kept: KeptNote): string {
  const from = root.root_title;
  return db.transaction((): string => {
    const own = projectWikiRoots(db).find(other => other.root_node_id === kept.id);
    const to = own?.root_title ?? kept.title;
    // The kept note's title can already name another wiki (a topic, or a project since renamed),
    // and corrections are keyed by title: they must not land on that one.
    if (!own && from !== to && getWikiRoot(db, to)) {
      return `"${from}" was merged into "${kept.title}", but another wiki is registered under that title: `
        + `the registration of "${from}" is left as it is`;
    }
    // Read before the rest is dropped and written after it: both notes can have the same title.
    const corrections = activeCorrections(db, from);
    const { cleared } = forgetWiki(db, from);
    for (const { note, created_by, created_at } of corrections) addCorrection(db, { project_title: to, note, created_by, created_at });
    return `"${from}" was merged into "${kept.title}": its wiki registration is dropped, ${corrections.length} correction(s) moved to "${to}", `
      + `${cleared.page_requests} page request(s) dropped${own ? '' : `. "${kept.title}" has no registered wiki; create-project-wiki registers one`}`;
  })();
}

function followDossier(db: Database.Database, record: DossierRecord, kept: KeptNote, pageThere: boolean): string {
  if (pageThere && getDossier(db, kept.id) === null) {
    moveDossier(db, record.nodeId, kept.id);
    return `dossier "${record.pageTitle}": its note was merged into "${kept.title}", whose dossier it is now`;
  }
  forgetDossier(db, record.nodeId);
  return `dossier "${record.pageTitle}": its note was merged into "${kept.title}", and its record is dropped`;
}
