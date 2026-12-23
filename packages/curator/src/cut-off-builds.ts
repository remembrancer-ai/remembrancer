import type Database from 'better-sqlite3';
import { wikiSummaryLine, type CoreDeps } from './core.js';
import { closeWikiBuild, leftWikiBuilds, type WikiBuildRow } from './db/wiki-builds.js';
import { getWikiRoot } from './db/wiki-roots.js';
import { curateResultToRunRow, NOT_APPLIED, recordRun } from './db/runs.js';
import { EngineError, type Engine } from './engine.js';
import { fieldValue } from './evidence.js';
import { writeJournalEntry } from './journal/writer.js';
import { processAlive } from './on-demand/run.js';
import type { CurateResult } from './types.js';
import { failedStatus, pausedSafe, rootRefOf } from './wiki-status.js';

/**
 * Reports the wiki builds a gone process left (#873): a crash, a kill, a power loss. Each gets the
 * error run `curator-status` shows as the wiki's latest, a journal line and a server log line, with
 * what it had spent when the ledger knows. None is started again (owner, 2026-12-16): it may have
 * been paid for, and what it had finished is kept in the stage checkpoint for a build asked for again.
 *
 * Run in the build lane ahead of the wiki status check, so a home still reading `building` gets the
 * status of a build that failed. Never throws. A row is dropped only once its run is recorded, and
 * one that can't be read because the Engine is unreachable waits for the next check.
 */
export async function reportCutOffBuilds(db: Database.Database, freshDeps: () => Promise<CoreDeps>, log: (line: string) => void): Promise<void> {
  const reported: WikiBuildRow[] = [];
  let deps: CoreDeps | undefined;
  try {
    for (const row of leftWikiBuilds(db, processAlive)) {
      deps ??= await freshDeps();
      const result = await cutOffResult(deps.engine, db, row);
      if (result === null) {
        log(`"${row.project}": a build was cut off when the Curator stopped, and a later one has written the wiki since`);
      } else {
        record(deps, db, row, result);
        reported.push(row);
        log(`"${row.project}": ${result.detail}`);
      }
      closeWikiBuild(db, row.runRef);
      if (row.kind === 'build') await settleStatus(deps.engine, db, row.project);
    }
  } catch (err) {
    console.warn(`[curator] builds cut off by a restart not all reported; trying again at the next check: ${message(err)}`);
  }
  if (!deps?.recorder || reported.length === 0) return;
  // An entry of its own, as a dossier's is (#776), with no model call: nobody asked for one.
  await writeJournalEntry({ engine: deps.engine, llm: deps.llm, config: deps.config, db, recorder: deps.recorder, usage: deps.usage },
    { kind: 'run-refs', runRefs: reported.map(row => row.runRef) },
    reported.length === 1 ? `restart: ${reported[0]!.project}` : `restart: ${reported.length} wiki builds`, new Date(), { modelLede: false });
}

const message = (err: unknown): string => err instanceof Error ? err.message : String(err);

const BUILD_AGAIN = 'It was not started again: curate-project-wiki with force: true rebuilds it.';

/** The run to record for a cut-off build, or null when a later build has written the wiki since. */
async function cutOffResult(engine: Engine, db: Database.Database, row: WikiBuildRow): Promise<CurateResult | null> {
  const failed = (detail: string, costUsd?: number): CurateResult =>
    ({ project: row.project, outcome: 'error', dryRun: false, detail, runRef: row.runRef, ...(costUsd ? { costUsd } : {}) });
  if (row.kind === 'sweep') {
    return failed('The Curator stopped before this sweep finished, so the wikis it had not reached were not built. It was not started again.');
  }
  if (writtenSince(db, row)) return null;
  if (row.kind === 'request') {
    // Once its turn came it may have registered the wiki (Codex, #886), and asking for a registered
    // topic again with the same settings builds nothing.
    return failed(row.startedAt === null ? `${NOT_APPLIED}: the Curator stopped before its turn came. Ask for it again.`
      : 'The Curator stopped while it was carrying out this request, so part of it may be done. '
        + 'If the wiki is registered now, curate-project-wiki with force: true builds it; if not, ask for it again.');
  }
  if (row.startedAt === null) {
    return failed(`The Curator stopped before this build's turn came, so nothing was spent or written. ${BUILD_AGAIN}`);
  }
  const curatedAt = await wroteAt(engine, db, row.project, row.startedAt);
  const spent = await spentUsd(engine, row.runRef);
  const spend = spent === null ? 'What it spent could not be read.'
    : spent > 0 ? `It had spent at least $${spent.toFixed(3)} on model calls.`
    : 'No finished model call is on record for it, but one under way may have been paid for.';
  if (curatedAt === undefined) {
    return failed(`The Curator stopped before this build finished, and whether its pages were written could not be read. ${spend} `
      + `Look at the wiki before building it again. ${BUILD_AGAIN}`, spent ?? 0);
  }
  if (curatedAt !== null) {
    return { project: row.project, outcome: 'written', dryRun: false, runRef: row.runRef, wikiCuratedAt: curatedAt, ...(spent ? { costUsd: spent } : {}),
      detail: `This build wrote its pages; the Curator stopped before it was recorded. ${spend}` };
  }
  const kept = db.prepare('SELECT 1 FROM wiki_stage_checkpoints WHERE root_title = ?').get(row.project) !== undefined
    ? ' What it had finished is kept for 24 hours, and a new build uses it if nothing it reads has changed.' : '';
  return failed(`The Curator stopped before this build finished, and its pages were not written. ${spend} ${BUILD_AGAIN}${kept}`, spent ?? 0);
}

/** Whether a later build of the wiki wrote it: its run must stay the latest. */
function writtenSince(db: Database.Database, row: WikiBuildRow): boolean {
  return db.prepare(`SELECT 1 FROM runs WHERE project = ? AND dry_run = 0 AND outcome = 'written' AND ts > ? LIMIT 1`)
    .get(row.project, row.startedAt ?? row.queuedAt) !== undefined;
}

/** When the build wrote the wiki's home (the last write of a build), null when it did not, undefined when the Engine can't say. */
async function wroteAt(engine: Engine, db: Database.Database, project: string, startedAt: string): Promise<string | null | undefined> {
  try {
    const { home_node_id: homeId } = await engine.wikiStatus(rootRefOf(db, project));
    if (homeId === null) return null;
    const stamped = fieldValue((await engine.getNode(homeId)).fields['wiki_curated_at']);
    return typeof stamped === 'string' && Date.parse(stamped) >= Date.parse(startedAt) ? stamped : null;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    console.warn(`[curator] "${project}": whether a cut-off build wrote its pages could not be read: ${message(err)}`);
    return undefined;
  }
}

/** What the ledger holds for the run, or null when it can't be read. A call under way when the
 *  process stopped is in no ledger. */
async function spentUsd(engine: Engine, runRef: string): Promise<number | null> {
  try {
    const cost = (await engine.usageReport({ service: 'curator', run_ref: runRef, limit: 1 })).data.totals['cost_usd'];
    return typeof cost === 'number' ? cost : null;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return null;
  }
}

function record(deps: CoreDeps, db: Database.Database, row: WikiBuildRow, result: CurateResult): void {
  // Dated when it ran, as every run is: the startup catch-up reads the newest run's time.
  recordRun(db, curateResultToRunRow(result, { trigger: row.trigger, durationMs: 0, ts: row.startedAt ?? row.queuedAt }));
  const fn = getWikiRoot(db, row.project)?.kind === 'topic' ? 'topic-curation' : 'wiki-curation';
  deps.recorder?.summaryWithContext({ runRef: row.runRef, trigger: row.trigger, fn, project: row.project },
    result.outcome === 'written' ? `${row.project} — ${result.detail}` : wikiSummaryLine(row.project, result),
    { outcome: result.outcome, errors: result.outcome === 'error' ? 1 : 0 }, false);
}

/** A home the cut-off build left at `building` gets the status of a build that did not write. */
async function settleStatus(engine: Engine, db: Database.Database, project: string): Promise<void> {
  const rootRef = rootRefOf(db, project);
  try {
    const current = await engine.wikiStatus(rootRef);
    if (current.status === 'building') await engine.wikiStatus(rootRef, failedStatus(null, pausedSafe(db, project), current.built === true));
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    console.warn(`[curator] "${project}": its status could not be settled: ${message(err)}`);
  }
}
