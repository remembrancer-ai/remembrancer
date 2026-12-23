import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunTrigger } from './runs.js';
import { ownerGone, PROCESS_REF } from './dossier-builds.js';

/**
 * Wiki builds in flight (#873), so one cut off by a crash, a kill or a power loss is reported after
 * the restart. Before, they were known only in memory and nothing said they had been lost.
 *
 * A row is written before a live build is queued, gets its `started_at` when its turn comes, and is
 * deleted when the build ends, written or not. A row whose process is gone (`leftWikiBuilds`) was cut
 * off: it is reported and never started again (`src/cut-off-builds.ts`; owner, 2026-12-16). The server
 * and a CLI sweep share this database, so a row is judged by its process, as a dossier's is.
 *
 * - `build`: one project or topic wiki, whoever asked for it (a tool call, a sweep, the CLI).
 * - `sweep`: an on-demand sweep. The wiki it was building has a row of its own.
 * - `request`: a create that replied before its turn in the lane came (#874). Until it starts, nothing
 *   was checked or changed.
 */
export type WikiBuildKind = 'build' | 'sweep' | 'request';

export interface WikiBuildRow {
  /** The run the build records itself, its model calls and its journal lines under. */
  readonly runRef: string;
  /** The wiki's title, as runs are recorded under. */
  readonly project: string;
  readonly kind: WikiBuildKind;
  readonly trigger: RunTrigger;
  readonly queuedAt: string;
  /** Null while it waits for its turn in the lane. */
  readonly startedAt: string | null;
}

/** DDL for migration 45. */
export function createWikiBuildTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE wiki_builds (
      run_ref     TEXT PRIMARY KEY,
      project     TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('build', 'sweep', 'request')),
      "trigger"   TEXT NOT NULL,
      queued_at   TEXT NOT NULL,
      started_at  TEXT,
      host        TEXT NOT NULL,
      pid         INTEGER NOT NULL,
      process_ref TEXT NOT NULL
    );
  `);
}

/** Records a build about to be queued, and returns its run ref. */
export function openWikiBuild(db: Database.Database, build: { project: string; kind: WikiBuildKind; trigger: RunTrigger; runRef?: string },
  now = new Date().toISOString()): string {
  const runRef = build.runRef ?? randomUUID();
  db.prepare(`INSERT INTO wiki_builds (run_ref, project, kind, "trigger", queued_at, host, pid, process_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(runRef, build.project, build.kind, build.trigger, now, hostname(), process.pid, PROCESS_REF);
  return runRef;
}

/** Its turn came. `project` is the title it is built under, which a rename may have moved while it waited. */
export function startWikiBuild(db: Database.Database, runRef: string, project: string, now = new Date().toISOString()): void {
  db.prepare('UPDATE wiki_builds SET started_at = ?, project = ? WHERE run_ref = ?').run(now, project, runRef);
}

export function closeWikiBuild(db: Database.Database, runRef: string): void {
  db.prepare('DELETE FROM wiki_builds WHERE run_ref = ?').run(runRef);
}

/** Drops this process's rows for `project`: shutdown recorded the build as interrupted itself (#405). */
export function closeOwnWikiBuilds(db: Database.Database, project: string): void {
  db.prepare('DELETE FROM wiki_builds WHERE project = ? AND process_ref = ?').run(project, PROCESS_REF);
}

/** The builds a gone process left, oldest first. `alive` tells whether a pid on this host still runs. */
export function leftWikiBuilds(db: Database.Database, alive: (pid: number) => boolean): WikiBuildRow[] {
  const rows = db.prepare('SELECT * FROM wiki_builds ORDER BY queued_at, rowid').all() as Array<{
    run_ref: string; project: string; kind: WikiBuildKind; trigger: RunTrigger; queued_at: string; started_at: string | null;
    host: string; pid: number; process_ref: string;
  }>;
  return rows.filter(row => ownerGone({ hostName: row.host, pid: row.pid, processRef: row.process_ref }, alive))
    .map(row => ({ runRef: row.run_ref, project: row.project, kind: row.kind, trigger: row.trigger,
      queuedAt: row.queued_at, startedAt: row.started_at }));
}
