import { join } from 'node:path';
import { curatorClient, EngineToolError, type EngineCall } from './engine-client.js';
import { engineEnvPath, replaceFile } from './configure.js';
import { engineService, recordFile, waitUntilAnswering, type EngineStageDeps } from './engine-stage.js';
import { parseEnvFile, renderEnvFile } from './env-file.js';
import type { Host } from './host.js';
import type { Prompter } from './prompter.js';
import { dollars } from './review.js';
import type { Secret } from './secret.js';
import { ServiceError, type ServiceBackend } from './services.js';
import { saveState, type InstallState } from './state.js';
import { INSTALLER_CURATOR_TOKEN, mintCuratorToken, WEB_APP_CURATOR_TOKEN } from './tokens.js';
import { envDialect, plannedManager, plannedUnits } from './service-manager.js';

export interface CuratorStageDeps extends Pick<EngineStageDeps, 'readyTimeoutMs' | 'pollMs'> {
  host: Host;
  prompter: Prompter;
  backend: ServiceBackend;
  now: () => Date;
  /** Test seam; production connects over MCP. */
  connectCurator?: (url: string, token: Secret) => EngineCall;
}

/** The parts of `curator-status` the installer checks. */
export interface CuratorStatus {
  daily_budget: { cap_usd: number | null };
  server: { next_sweep_at: string | null; wiki_reconciliation_mode: string };
}

/**
 * Stage 11. Start Curator with every approved setting already in Engine, then confirm it
 * reaches Engine and reads them. `curator-cost-report` asks Engine for Curator's usage
 * with Curator's own token, so it fails when Curator cannot reach Engine; `curator-status`
 * shows the settings, which Curator would otherwise fall back to defaults for. The
 * read-only token used for both lasts a day and is never saved. Then the web app gets a
 * token of its own for Curator, and Engine a restart to read it.
 */
export async function runCuratorStage(deps: CuratorStageDeps, state: InstallState, path: string): Promise<void> {
  if (state.stages.curator?.completed_at) return;
  const { prompter } = deps;
  const plan = state.plan;
  const curator = plan.curator;
  const started = deps.now().toISOString();
  if (!curator) {
    state.stages.curator = { started_at: started, completed_at: started };
    await saveState(path, state);
    return;
  }
  state.stages.curator ??= { started_at: started, completed_at: null };
  await saveState(path, state);

  const port = plan.services.curator_port;
  const unit = plannedUnits(plan.services).curator;
  await deps.backend.start(unit);
  await waitUntilAnswering(deps, port, { unit, name: 'Curator', first: 'it connects to Engine first' });

  const status = await readCuratorStatus(deps, plan);

  const capCents = status.daily_budget.cap_usd === null ? null : Math.round(status.daily_budget.cap_usd * 100);
  const mismatched = [
    ...(status.server.wiki_reconciliation_mode !== curator.wiki_mode
      ? [`wiki mode ${status.server.wiki_reconciliation_mode} (planned ${curator.wiki_mode})`]
      : []),
    ...(capCents !== curator.daily_budget_cents
      ? [`daily cap ${capCents === null ? 'none' : dollars(capCents)} (planned ${curator.daily_budget_cents === null ? 'none' : dollars(curator.daily_budget_cents)})`]
      : []),
  ];
  if (mismatched.length > 0) {
    throw new ServiceError([
      `Curator reaches Engine but does not read the approved settings: ${mismatched.join('; ')}.`,
      `Check Curator's settings with Engine's get-settings and its log (${deps.backend.logCommand(unit)}), then run the install again.`,
    ].join('\n'));
  }

  await connectWebApp(deps, state, path);

  prompter.note([
    `Answering at http://localhost:${port}/mcp`,
    `Daily cap: ${capCents === null ? 'none' : dollars(capCents)}; wiki mode: ${status.server.wiki_reconciliation_mode}.`,
    `Next sweep: ${status.server.next_sweep_at ?? 'not scheduled'}. It keeps the wikis you create current; there are none yet.`,
  ].join('\n'), 'Curator');
  state.stages.curator = { ...state.stages.curator, completed_at: deps.now().toISOString() };
  await saveState(path, state);
}

/**
 * Give the web app, which Engine serves, its way to Curator: a token of its own in engine.env,
 * read when Engine starts. Engine is up before Curator, whose database the token is minted in,
 * so it is restarted for this. The request is saved first, as for extraction: a restart the
 * user ran by hand (with --no-sudo) counts.
 */
async function connectWebApp(deps: CuratorStageDeps, state: InstallState, path: string): Promise<void> {
  const { host, backend } = deps;
  const plan = state.plan;
  const record = state.stages.curator as NonNullable<InstallState['stages']['curator']>;
  const engineEnv = engineEnvPath(plan.data_dir);
  const text = await host.readText(engineEnv);
  if (text === null) throw new ServiceError(`${engineEnv} is missing; it was written when the install was configured.`);
  if (!parseEnvFile(text).has('WEB_APP_CURATOR_TOKEN')) {
    const token = await mintCuratorToken({
      host,
      nodePath: plan.services.node_path,
      repoRoot: plan.repo_root,
      dbPath: join(plan.data_dir, 'curator.db'),
      token: WEB_APP_CURATOR_TOKEN,
    });
    const added = renderEnvFile(['The web app\'s way to Curator, which its wiki pages and paid runs need.'], [
      // Curator listens on IPv4 loopback only, and `localhost` can resolve to ::1 first.
      { name: 'WEB_APP_CURATOR_URL', value: `http://127.0.0.1:${plan.services.curator_port}/mcp` },
      { name: 'WEB_APP_CURATOR_TOKEN', value: token },
    ], envDialect(plannedManager(plan.services)));
    recordFile(state, engineEnv, await replaceFile(engineEnv, `${text.replace(/\n*$/, '\n')}${added}`));
    // The real clock, not the install's: it is compared with when Engine's process started.
    record.web_app_restart_requested_at = new Date().toISOString();
    await saveState(path, state);
  }
  if (record.web_app_restart_requested_at === undefined) return;
  const engine = engineService(plan.services);
  const started = await backend.startedAt(engine.unit);
  if (started === null || started.getTime() < Date.parse(record.web_app_restart_requested_at)) await backend.restart(engine.unit);
  await waitUntilAnswering(deps, plan.services.engine_port, engine);
}

/**
 * `curator-status`, once `curator-cost-report` shows that Curator reaches Engine (it asks
 * Engine with Curator's own token). The read-only token is minted for this and never saved.
 */
export async function readCuratorStatus(
  deps: Pick<CuratorStageDeps, 'host' | 'connectCurator'>,
  plan: InstallState['plan'],
): Promise<CuratorStatus> {
  const { host } = deps;
  const token = await mintCuratorToken({
    host,
    nodePath: plan.services.node_path,
    repoRoot: plan.repo_root,
    dbPath: join(plan.data_dir, 'curator.db'),
    token: INSTALLER_CURATOR_TOKEN,
  });
  const connect = deps.connectCurator ?? curatorClient;
  const curatorCall = connect(`http://127.0.0.1:${plan.services.curator_port}/mcp`, token);
  try {
    await curatorCall('curator-cost-report');
  } catch (error) {
    if (!(error instanceof EngineToolError)) throw error;
    throw new ServiceError([
      `Curator is running but cannot reach Engine (${error.message}).`,
      `Check ENGINE_URL and ENGINE_TOKEN in ${join(plan.data_dir, 'curator.env')} and Curator's log, then run the install again.`,
    ].join('\n'));
  }
  return curatorCall<CuratorStatus>('curator-status');
}
