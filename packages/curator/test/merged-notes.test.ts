import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { activeCorrections, addCorrection, isPaused, resolveCorrection, setPaused } from '../src/db/control.js';
import { getDossier, recordDossierBuild } from '../src/db/dossiers.js';
import { runMigrations } from '../src/db/migrate.js';
import { insertPageRequest, pendingRequests } from '../src/db/requests.js';
import { projectWikiRoots, registerWikiRoot } from '../src/db/wiki-roots.js';
import { followMergedNotes } from '../src/merged-notes.js';
import { CurationQueue } from '../src/queue.js';
import { startWikiStatusSync } from '../src/wiki-status.js';

/** Following notes `merge-nodes` folded into another note (#883). */

let db: Database.Database;
beforeEach(() => { db = new Database(':memory:'); runMigrations(db); });

/** An Engine holding `notes` (id → title), whose log says which deleted notes were merged into which. */
function fakeEngine(notes: Record<string, string>, merged: Record<string, string> = {}) {
  return {
    listNotesById: vi.fn(async (ids: readonly string[]) => ids.filter(id => id in notes).map(id => ({ id, title: notes[id]!, file_path: `${notes[id]}.md` }))),
    mergedInto: vi.fn(async (id: string) => merged[id] ?? null),
  };
}

function register(title: string, nodeId: string | null, kind: 'project' | 'topic' = 'project'): void {
  registerWikiRoot(db, { root_title: title, root_node_id: nodeId, kind, source: 'vault', cadence: null, brief: null,
    created_at: '2026-11-01T00:00:00Z', created_by: null });
}
const correct = (title: string, note: string): number => addCorrection(db, { project_title: title, note, created_by: null, created_at: '2026-11-02T00:00:00Z' });
const request = (project: string, title: string): number => insertPageRequest(db, { project_node_id: `${project}-id`, project_title: project, title,
  page_title: `${project} — ${title}`, brief: null, requested_by: null, created_at: '2026-11-02T00:00:00Z' });
const dossier = (nodeId: string, title: string): void => recordDossierBuild(db, { nodeId, pageTitle: `${title} Dossier`, homeId: `${nodeId}-home`,
  outputRevisionId: `${nodeId}-rev`, builtAt: '2026-11-02T00:00:00Z', memoryTotal: 3 });

async function follow(engine: ReturnType<typeof fakeEngine>): Promise<string[]> {
  const lines: string[] = [];
  await followMergedNotes({ engine, db }, line => lines.push(line));
  return lines;
}

describe('followMergedNotes', () => {
  it('drops the merged project\'s registration and gives its corrections to the kept project', async () => {
    register('Alpha', 'a');
    register('Beta', 'b');
    correct('Alpha', 'Alpha note');
    correct('Beta', 'Beta note');
    resolveCorrection(db, correct('Beta', 'Old note'), '2026-11-03T00:00:00Z');
    request('Beta', 'Risks');
    setPaused(db, 'Beta', true, null, '2026-11-03T00:00:00Z');

    const engine = fakeEngine({ a: 'Alpha' }, { b: 'a' });
    expect(await follow(engine)).toEqual(['"Beta" was merged into "Alpha": its wiki registration is dropped, '
      + '1 correction(s) moved to "Alpha", 1 page request(s) dropped']);

    expect(projectWikiRoots(db).map(root => root.root_title)).toEqual(['Alpha']);
    expect(activeCorrections(db, 'Alpha').map(row => row.note)).toEqual(['Alpha note', 'Beta note']);
    expect(db.prepare("SELECT COUNT(*) AS n FROM wiki_corrections WHERE project_title = 'Beta'").get()).toEqual({ n: 0 });
    expect(pendingRequests(db, 'Beta')).toEqual([]);
    expect([isPaused(db, 'Alpha'), isPaused(db, 'Beta')]).toEqual([false, false]);
    // Done: the next check finds nothing to clear up.
    expect(await follow(engine)).toEqual([]);
  });

  it('does not register the kept project: it says how to (owner, 2026-12-16)', async () => {
    register('Beta', 'b');
    correct('Beta', 'Beta note');
    request('Beta', 'Risks');
    setPaused(db, 'Beta', true, null, '2026-11-03T00:00:00Z');
    expect(await follow(fakeEngine({ a: 'Alpha' }, { b: 'a' }))).toEqual([
      expect.stringMatching(/"Alpha" has no registered wiki; create-project-wiki registers one$/)]);
    expect(projectWikiRoots(db)).toEqual([]);
    expect(pendingRequests(db, 'Alpha')).toEqual([]);
    expect(isPaused(db, 'Alpha')).toBe(false);
    // Waiting there for when the wiki is registered.
    expect(activeCorrections(db, 'Alpha').map(row => row.note)).toEqual(['Beta note']);
  });

  it('uses the title the kept project\'s wiki is registered under, when it was renamed since', async () => {
    register('Alpha', 'a');
    register('Beta', 'b');
    correct('Beta', 'Beta note');
    await follow(fakeEngine({ a: 'Alpha Prime' }, { b: 'a' }));
    expect(activeCorrections(db, 'Alpha').map(row => row.note)).toEqual(['Beta note']);
  });

  it('keeps the corrections when both projects have the same title', async () => {
    register('Alpha', 'copy');
    correct('Alpha', 'Keep me');
    await follow(fakeEngine({ a: 'Alpha' }, { copy: 'a' }));
    expect(projectWikiRoots(db)).toEqual([]);
    expect(activeCorrections(db, 'Alpha').map(row => row.note)).toEqual(['Keep me']);
  });

  it('clears up several projects merged into one, one of them with the kept project\'s title', async () => {
    register('Alpha', 'copy');
    register('Beta', 'b');
    correct('Alpha', 'Copy note');
    correct('Beta', 'Beta note');
    await follow(fakeEngine({ a: 'Alpha' }, { copy: 'a', b: 'a' }));
    expect(projectWikiRoots(db)).toEqual([]);
    expect(activeCorrections(db, 'Alpha').map(row => row.note)).toEqual(['Copy note', 'Beta note']);
  });

  it('follows a note merged twice', async () => {
    register('Gamma', 'g');
    correct('Gamma', 'Gamma note');
    await follow(fakeEngine({ a: 'Alpha' }, { g: 'b', b: 'a' }));
    expect(activeCorrections(db, 'Alpha').map(row => row.note)).toEqual(['Gamma note']);
  });

  it('leaves a project whose note is gone for another reason, and one that is still there', async () => {
    register('Alpha', 'a');
    register('Deleted', 'd');
    register('Untied', null);
    correct('Deleted', 'Keep me');
    expect(await follow(fakeEngine({ a: 'Alpha' }))).toEqual([]);
    expect(projectWikiRoots(db).map(root => root.root_title)).toEqual(['Alpha', 'Deleted', 'Untied']);
    expect(activeCorrections(db, 'Deleted')).toHaveLength(1);
  });

  it('gives no corrections to another wiki that is registered under the kept project\'s title (Codex, #884)', async () => {
    register('Alpha', null, 'topic');
    register('Beta', 'b');
    correct('Beta', 'Beta note');
    const lines = await follow(fakeEngine({ a: 'Alpha' }, { b: 'a' }));
    expect(lines).toEqual([expect.stringContaining('another wiki is registered under that title')]);
    expect(activeCorrections(db, 'Alpha')).toEqual([]);
    expect(activeCorrections(db, 'Beta').map(row => row.note)).toEqual(['Beta note']);
  });

  it('moves a dossier\'s record while its page is there, and drops it when the page went with the merge', async () => {
    dossier('dana-w', 'Dana W');
    dossier('lee-o', 'Lee O');
    dossier('lee', 'Lee Okafor');
    await follow(fakeEngine({ dana: 'Dana Whitfield', 'dana-w-home': 'Dana W Dossier', lee: 'Lee Okafor', 'lee-home': 'Lee Okafor Dossier' },
      { 'dana-w': 'dana', 'lee-o': 'lee' }));
    expect(getDossier(db, 'dana')).toMatchObject({ pageTitle: 'Dana W Dossier', homeId: 'dana-w-home' });
    expect([getDossier(db, 'dana-w'), getDossier(db, 'lee-o')]).toEqual([null, null]);
    expect(getDossier(db, 'lee')).toMatchObject({ pageTitle: 'Lee Okafor Dossier' });
  });

  it('changes nothing while the Engine cannot be reached', async () => {
    register('Beta', 'b');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const engine = { ...fakeEngine({}), listNotesById: vi.fn(async () => { throw new Error('fetch failed'); }) };
    expect(await follow(engine as never)).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    expect(projectWikiRoots(db)).toHaveLength(1);
  });

  it('runs ahead of each wiki status check, in its lane slot', async () => {
    register('Alpha', 'a');
    register('Beta', 'b');
    const engine = { ...fakeEngine({ a: 'Alpha' }, { b: 'a' }),
      wikiStatus: vi.fn(async (root: string) => ({ root_id: root, home_node_id: null, status: null, version: null, built: false, written: false })) };
    const work: Promise<unknown>[] = [];
    const sync = startWikiStatusSync({ engine, db, queue: new CurationQueue() }, () => {}, promise => { work.push(promise); },
      { first: () => followMergedNotes({ engine, db }, () => {}) });
    await Promise.all(work);
    sync.stop();
    expect(engine.wikiStatus.mock.calls.map(([root]) => root)).toEqual(['a']);
  });
});
