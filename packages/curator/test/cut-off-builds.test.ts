import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundBuilds } from '../src/background-builds.js';
import { startOnDemandCuration, type CoreDeps } from '../src/core.js';
import { reportCutOffBuilds } from '../src/cut-off-builds.js';
import { setPaused } from '../src/db/control.js';
import { openCuratorDb } from '../src/db/connection.js';
import { runMigrations } from '../src/db/migrate.js';
import { latestProjectRuns, recordRun, curateResultToRunRow } from '../src/db/runs.js';
import { writeStagePlanning } from '../src/db/stage-checkpoints.js';
import { openWikiBuild, startWikiBuild, type WikiBuildKind } from '../src/db/wiki-builds.js';
import { registerWikiRoot } from '../src/db/wiki-roots.js';
import { EngineError, type WikiStatus } from '../src/engine.js';
import { ActionRecorder } from '../src/journal/recorder.js';
import { CurationQueue } from '../src/queue.js';
import { startWikiStatusSync } from '../src/wiki-status.js';

const CHILD = fileURLToPath(new URL('./helpers/killed-mid-build.ts', import.meta.url));
const dirs: string[] = [];
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Home = { status: WikiStatus | null; built?: boolean; curatedAt?: string };

/** The Curator after the restart: its database, and an Engine holding these homes, keyed by wiki title. */
function restarted(db: Database.Database, homes: Record<string, Home>, options: { spentUsd?: number; engineDown?: boolean } = {}) {
  const entries: string[] = [];
  const titleOf = (id: string): string => id.replace(/-(id|home)$/, '');
  const reach = (): void => { if (options.engineDown) throw new Error('fetch failed'); };
  const engine = {
    wikiStatus: vi.fn(async (root: string, status?: WikiStatus) => {
      reach();
      const home = homes[titleOf(root)];
      if (!home) throw new EngineError('NOT_FOUND', `no root ${root}`);
      if (status !== undefined) home.status = status;
      return { root_id: root, home_node_id: `${titleOf(root)}-home`, status: home.status, version: 1, built: home.built ?? true, written: status !== undefined };
    }),
    getNode: vi.fn(async (id: string) => ({ id, title: `${titleOf(id)} Wiki`, types: ['wiki'], body: '',
      fields: { wiki_curated_at: { value: homes[titleOf(id)]?.curatedAt ?? '2026-09-01T00:00:00.000Z' } } })),
    usageReport: vi.fn(async (args: Record<string, unknown>) => ({ data: { groups: [], fallbacks: [],
      totals: { cost_usd: args['run_ref'] ? options.spentUsd ?? 0 : 0 } }, warnings: [] })),
    getNodeByTitle: async () => ({ id: 'journal', fields: { vault_engine_projection: { value: 'journal' } } }),
    appendNodeBody: async (_id: string, text: string) => { entries.push(text); },
  };
  const llm = { structuredCall: vi.fn() };
  const deps = { engine, llm, db, queue: new CurationQueue(), recorder: new ActionRecorder(db),
    config: { curatorTz: 'UTC', journalEnabled: true } } as unknown as CoreDeps;
  const log = vi.fn<(line: string) => void>();
  return { deps, engine, llm, entries, homes, log, lines: () => log.mock.calls.map(([line]) => line),
    report: () => reportCutOffBuilds(db, async () => deps, log) };
}

function register(db: Database.Database, title: string, kind: 'project' | 'topic' = 'project'): void {
  registerWikiRoot(db, { root_title: title, root_node_id: `${title}-id`, kind, source: 'vault', cadence: null, brief: null,
    created_at: '2026-10-01T00:00:00.000Z', created_by: null });
}

function memoryDb(...titles: string[]): Database.Database {
  const db = new Database(':memory:');
  runMigrations(db);
  for (const title of titles) register(db, title);
  return db;
}

/** A build a gone process left: queued at 23:00, and started a minute later unless `queued`. */
function leave(db: Database.Database, project: string, options: { kind?: WikiBuildKind; queued?: boolean } = {}): string {
  const runRef = openWikiBuild(db, { project, kind: options.kind ?? 'build', trigger: 'on-demand' }, '2026-12-14T23:00:00.000Z');
  if (!options.queued) startWikiBuild(db, runRef, project, '2026-12-14T23:01:00.000Z');
  db.prepare("UPDATE wiki_builds SET pid = 999999999, process_ref = 'gone' WHERE run_ref = ?").run(runRef);
  return runRef;
}

const rows = (db: Database.Database): unknown[] => db.prepare('SELECT project FROM wiki_builds').all();

describe('a wiki build cut off by a kill (#873)', () => {
  it.each([
    ['project', 'topic', false],
    ['topic', 'project', false],
    ['project', 'topic', true],
  ] as const)('reports a %s wiki\'s build under way and a queued %s wiki\'s (paused: %s)', async (first, second, paused) => {
    const dir = mkdtempSync(join(tmpdir(), 'curator-killed-'));
    dirs.push(dir);
    const path = join(dir, 'curator.db');
    const setup = openCuratorDb(path);
    runMigrations(setup);
    register(setup, 'Atlas', first);
    register(setup, 'Borealis', second);
    if (paused) setPaused(setup, 'Atlas', true, null, '2026-12-01T00:00:00.000Z');
    setup.close();

    const child = spawnSync(process.execPath, ['--import', 'tsx', CHILD, path, 'Atlas', 'Borealis'], { encoding: 'utf8', timeout: 30_000 });
    expect(child.signal, child.stderr).toBe('SIGKILL');

    const db = openCuratorDb(path);
    expect(rows(db)).toEqual([{ project: 'Atlas' }, { project: 'Borealis' }]);
    const after = restarted(db, { Atlas: { status: 'building', built: false }, Borealis: { status: 'current' } }, { spentUsd: 0.047 });
    await after.report();

    expect(latestProjectRuns(db, 'Atlas').latest).toMatchObject({ outcome: 'error', cost_usd: 0.047,
      error: 'The Curator stopped before this build finished, and its pages were not written. It had spent at least $0.047 on model calls. '
        + 'It was not started again: curate-project-wiki with force: true rebuilds it.' });
    expect(latestProjectRuns(db, 'Borealis').latest).toMatchObject({ outcome: 'error', cost_usd: null,
      error: expect.stringMatching(/^The Curator stopped before this build's turn came, so nothing was spent or written\./) });
    expect(after.homes).toMatchObject({ Atlas: { status: 'failed' }, Borealis: { status: 'current' } });
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0]).toContain('restart: 2 wiki builds');
    expect(after.entries[0]).toMatch(/Atlas — ERROR: The Curator stopped before this build finished/);
    expect(after.llm.structuredCall).not.toHaveBeenCalled();
    expect(rows(db)).toEqual([]);

    await after.report(); // once only
    expect(after.entries).toHaveLength(1);
    db.close();
  }, 40_000);
});

describe('reportCutOffBuilds', () => {
  it('says the planning it paid for is kept, where it is', async () => {
    const db = memoryDb('Atlas');
    leave(db, 'Atlas');
    writeStagePlanning(db, 'Atlas', 'fp', {} as never);
    await restarted(db, { Atlas: { status: 'building' } }).report();
    expect(latestProjectRuns(db, 'Atlas').latest?.error).toMatch(/No finished model call is on record for it, but one under way may have been paid for\. .*What it had finished is kept for 24 hours/);
  });

  it('dates the run when the build ran, so the startup catch-up is not put off', async () => {
    const db = memoryDb('Atlas', 'Borealis');
    leave(db, 'Atlas');
    leave(db, 'Borealis', { queued: true });
    await restarted(db, { Atlas: { status: 'building' }, Borealis: { status: 'current' } }).report();
    expect(latestProjectRuns(db, 'Atlas').latest?.ts).toBe('2026-12-14T23:01:00.000Z');
    expect(latestProjectRuns(db, 'Borealis').latest?.ts).toBe('2026-12-14T23:00:00.000Z');
  });

  it('records a build that had written its pages as written', async () => {
    const db = memoryDb('Atlas');
    leave(db, 'Atlas');
    const after = restarted(db, { Atlas: { status: 'current', curatedAt: '2026-12-14T23:01:05.000Z' } });
    await after.report();
    expect(latestProjectRuns(db, 'Atlas').latest).toMatchObject({ outcome: 'written' });
    expect(after.entries[0]).toContain('This build wrote its pages');
    expect(after.homes['Atlas']?.status).toBe('current');
  });

  it('leaves a later build that wrote the wiki the latest run', async () => {
    const db = memoryDb('Atlas');
    leave(db, 'Atlas');
    recordRun(db, curateResultToRunRow({ project: 'Atlas', outcome: 'written', dryRun: false },
      { trigger: 'cli', durationMs: 1, ts: '2026-12-14T23:30:00.000Z' }));
    const after = restarted(db, { Atlas: { status: 'current', curatedAt: '2026-12-14T23:30:00.000Z' } });
    await after.report();
    expect(latestProjectRuns(db, 'Atlas').latest).toMatchObject({ outcome: 'written', ts: '2026-12-14T23:30:00.000Z' });
    expect(after.lines()).toEqual([expect.stringContaining('a later one has written the wiki since')]);
    expect(after.entries).toEqual([]);
    expect(rows(db)).toEqual([]);
  });

  it('reports a sweep, and a create whose turn never came or was cut short', async () => {
    const db = memoryDb();
    leave(db, 'On-demand sweep', { kind: 'sweep' });
    leave(db, 'Garden', { kind: 'request', queued: true });
    leave(db, 'Orchard', { kind: 'request' }); // cut off while it was registering the wiki, say
    const after = restarted(db, {});
    await after.report();
    expect(latestProjectRuns(db, 'On-demand sweep').latest?.error).toMatch(/the wikis it had not reached were not built/);
    expect(latestProjectRuns(db, 'Garden').latest?.error).toBe('NOT_APPLIED: the Curator stopped before its turn came. Ask for it again.');
    expect(latestProjectRuns(db, 'Orchard').latest?.error).toMatch(/^The Curator stopped while it was carrying out this request, so part of it may be done\./);
    expect(after.engine.wikiStatus).not.toHaveBeenCalled();
  });

  it('says so when the Engine no longer knows the wiki', async () => {
    const db = memoryDb('Atlas');
    leave(db, 'Atlas');
    await restarted(db, {}).report();
    expect(latestProjectRuns(db, 'Atlas').latest?.error).toMatch(/whether its pages were written could not be read/);
    expect(rows(db)).toEqual([]);
  });

  it('keeps a build it could not check for the next time, and never throws', async () => {
    const db = memoryDb('Atlas');
    leave(db, 'Atlas');
    const down = { engineDown: true };
    const after = restarted(db, { Atlas: { status: 'building' } }, down);
    await expect(after.report()).resolves.toBeUndefined();
    expect(latestProjectRuns(db, 'Atlas').latest).toBeNull();
    expect(rows(db)).toEqual([{ project: 'Atlas' }]);

    down.engineDown = false;
    await after.report();
    expect(latestProjectRuns(db, 'Atlas').latest).toMatchObject({ outcome: 'error' });
    expect(after.homes['Atlas']?.status).toBe('failed');
  });

  it('leaves the build of a process still running, and asks for no settings when nothing was cut off', async () => {
    const db = memoryDb('Atlas');
    leave(db, 'Atlas');
    db.prepare("UPDATE wiki_builds SET pid = ?, process_ref = 'cli'").run(process.ppid);
    const freshDeps = vi.fn();
    await reportCutOffBuilds(db, freshDeps, () => {});
    expect(freshDeps).not.toHaveBeenCalled();
    expect(rows(db)).toEqual([{ project: 'Atlas' }]);
  });

  it('runs ahead of the status check, which would read the home as current', async () => {
    const db = memoryDb('Atlas');
    leave(db, 'Atlas');
    const after = restarted(db, { Atlas: { status: 'building' } });
    const kept: Promise<unknown>[] = [];
    const sync = startWikiStatusSync({ engine: after.engine, db, queue: new CurationQueue() } as never, () => {}, work => { kept.push(work); },
      { first: after.report });
    await Promise.all(kept);
    sync.stop();
    expect(after.homes['Atlas']?.status).toBe('failed');
  });
});

describe('the build record', () => {
  it('is gone once the build ends, however it ends, and a shutdown that records it leaves nothing to report', async () => {
    const db = memoryDb('Atlas');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const kept: Promise<unknown>[] = [];
    const builds = new BackgroundBuilds(work => { kept.push(work); });
    const queue = new CurationQueue();
    void queue.enqueue('other work', () => held);
    const after = restarted(db, { Atlas: { status: 'current' } });
    const deps = { ...after.deps, queue, builds, engine: { ...after.engine,
      listActiveProjects: async () => [{ id: 'Atlas-id', title: 'Atlas', file_path: '', status: 'open' }],
      projectEvidence: async () => { throw new Error('engine busy'); } },
      config: { ...after.deps.config, activeStatuses: ['open'] } } as unknown as CoreDeps;
    const start = () => startOnDemandCuration(deps, builds, { project: 'Atlas', force: true, dryRun: false }, 'on-demand');

    expect(await start()).toMatchObject({ status: 'queued' });
    expect(db.prepare('SELECT project, kind, started_at FROM wiki_builds').all()).toEqual([{ project: 'Atlas', kind: 'build', started_at: null }]);
    builds.interruptAll('interrupted: the Curator shut down');
    expect(rows(db)).toEqual([]);
    release();
    await Promise.all(kept);

    expect(await start()).toMatchObject({ status: 'queued' });
    expect(rows(db)).toHaveLength(1);
    await Promise.all(kept);
    expect(rows(db)).toEqual([]);
    expect(latestProjectRuns(db, 'Atlas').latest).toMatchObject({ outcome: 'error', error: expect.stringContaining('engine busy') });
  });
});
