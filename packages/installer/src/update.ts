import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { formatBytes } from './backup.js';
import { curatorEnvPath, engineEnvPath } from './configure.js';
import { curatorService, engineService, waitUntilAnswering, type AnsweringService } from './engine-stage.js';
import { parseEnvFile } from './env-file.js';
import { EXIT_BLOCKED, EXIT_OK } from './exit.js';
import type { Host } from './host.js';
import { downloadFolders, INSTALLER_COMMAND_VAR, installerCommand, isWithin, programFolder, readBundle, type DownloadFolders } from './layout.js';
import { OBSIDIAN_PLUGIN_ID, obsidianPluginDir, PLUGIN_BUNDLE, pluginPackageDir } from './obsidian.js';
import { CancelledError, withSpinner, type Prompter } from './prompter.js';
import { plannedManager, plannedServicePath, serviceDirFor, serviceFileName, serviceManagerFor, startCommand } from './service-manager.js';
import { ServiceError, ServicePausedError, type ServiceBackend } from './services.js';
import type { InstallState } from './state.js';
import { shellCommand } from './text.js';
import { FORMER_SERVICE_UNITS, SERVICE_UNITS } from './units.js';

/** Where the newest release's files are. */
const RELEASES = 'https://github.com/remembrancer-ai/remembrancer/releases';
/** Another folder to take a release from, to try one before it is published (as in get-remembrancer.sh). */
const DOWNLOADS_VAR = 'REMEMBRANCER_DOWNLOADS';

export class UpdateError extends Error {
  override readonly name = 'UpdateError';
}

export interface UpdateDeps {
  host: Host;
  prompter: Prompter;
  /** Update without asking (headless). */
  yes: boolean;
  /** Print the root commands for the user to run instead of running them with sudo. */
  sudo: boolean;
  /** The release download this runs from. */
  repoRoot: string;
  dataDir: string;
  backend: ServiceBackend;
  readyTimeoutMs?: number;
  pollMs?: number;
}

interface Service extends AnsweringService {
  port: number;
}

/** What an update works on. */
interface Installation {
  folders: DownloadFolders;
  state: InstallState | null;
  /** The services that are installed, in the order they start. */
  services: Service[];
  /** Each installed service's database. */
  databases: string[];
}

/**
 * The machine as the version in `app` sees it: an update runs from `next`, which has moved to
 * `app` by the time the user copies a command from its messages.
 */
export function installedHost(host: Host, repoRoot: string): Host {
  const launcher = launcherIn(downloadFolders(dirname(repoRoot)));
  return { ...host, env: name => (name === INSTALLER_COMMAND_VAR && host.env(name) ? launcher : host.env(name)) };
}

function launcherIn(folders: DownloadFolders): string {
  return join(folders.app, 'remembrancer');
}

/**
 * `remembrancer update`. The installed version, in `app`, looks for a newer release and runs
 * that release's get-remembrancer.sh, which unpacks it to `next` and runs `update` there. So
 * the newer version puts itself in place, and knows what it needs that the older one did not:
 * it stops the services, copies their databases, swaps the folders and starts the services
 * again. When they do not start, it puts the older version and the databases back.
 *
 * `app` never changes its path, which the services and macOS's permissions name. The folders
 * beside it say how far an update got, so the next run can finish one that was cut off:
 * `replaced` holds the older version until the newer one answers; it is called `returning` once
 * that one did not, from before the first database is put back; and `discarded` holds the version
 * that is not needed, until the services run.
 */
export async function runUpdate(deps: UpdateDeps, state: InstallState | null): Promise<number> {
  const { host, prompter, repoRoot } = deps;
  const stop = (message: string): number => {
    prompter.outro(message);
    return EXIT_BLOCKED;
  };
  const running = await readBundle(host, repoRoot);
  if (running === null) {
    return stop(`This Remembrancer runs from a checkout, ${repoRoot}, and only a downloaded one updates itself. The README there says how to update a checkout. Nothing was changed.`);
  }
  const folders = downloadFolders(dirname(repoRoot));
  const usual = downloadFolders(programFolder(await realPath(host, host.homeDir)));
  if (await realPath(host, folders.home) !== await realPath(host, usual.home) || ![folders.app, folders.next].includes(repoRoot)) {
    return stop(`This Remembrancer is in ${repoRoot}, and only one in ${usual.app}, where the one-line command puts it, updates itself. Nothing was changed.`);
  }
  if (state !== null && await realPath(host, state.plan.repo_root) !== await realPath(host, folders.app)) {
    return stop(`The installation in ${deps.dataDir} runs from ${state.plan.repo_root}, not from ${folders.app}, so this does not update it. Nothing was changed.`);
  }
  if (state === null) {
    const other = await installedDefinition(host);
    if (other !== null) return stop(`There is no installation in ${deps.dataDir}, but ${other} is installed. Pass --data-dir with the folder that installation keeps its files in. Nothing was changed.`);
  }
  const installation: Installation = { folders, state, services: await installedServices(host, state), databases: await databases(host, state) };
  // An update moves those folders, and then deletes them.
  const { home, ...replaceable } = folders;
  const realHome = await realPath(host, home);
  for (const path of [deps.dataDir, ...(state?.plan.vault ? [state.plan.vault.path] : []), ...installation.databases]) {
    const real = await realPath(host, path);
    const folder = Object.values(replaceable).find(candidate => isWithin(real, join(realHome, basename(candidate))));
    if (folder !== undefined) return stop(`${path} is inside ${folder}, a folder that updating replaces and deletes. Nothing was changed.`);
  }

  try {
    const goingBack = await host.pathExists(folders.returning);
    if (goingBack || await host.pathExists(folders.replaced)) {
      prompter.info('An earlier update did not finish, so this finishes it first.');
      if (goingBack) await goBack(deps, installation);
      const finished = !goingBack && await finish(deps, installation);
      // Gone back: the version this runs from is no longer the installed one.
      if (!finished && repoRoot === folders.app) return EXIT_BLOCKED;
    } else if (await host.pathExists(folders.discarded)) {
      await startAfterGoingBack(deps, installation);
    }
    return repoRoot === folders.next
      ? await putInPlace(deps, installation, running.version)
      : await getNewest(deps, running.version);
  } catch (error) {
    if (error instanceof ServicePausedError) return stop(error.message);
    // A folder that cannot be moved, a full disk: said without a stack trace.
    if (error instanceof Error && 'syscall' in error) throw new UpdateError(error.message);
    throw error;
  }
}

/** Look for a newer release and hand over to its own script, which downloads it. */
async function getNewest(deps: UpdateDeps, current: string): Promise<number> {
  const { host, prompter } = deps;
  const downloads = host.env(DOWNLOADS_VAR) || `${RELEASES}/latest/download`;
  const script = await host.readPage(`${downloads}/get-remembrancer.sh`, 30_000);
  const newest = /^version='([\w.+-]+)'$/m.exec(script ?? '')?.[1];
  if (script === null || newest === undefined) {
    prompter.outro(`Could not read the newest release from ${downloads}. Check the internet connection and run this again. Nothing was changed.`);
    return EXIT_BLOCKED;
  }
  if (compareVersions(newest, current) <= 0) {
    prompter.outro(`Remembrancer ${current} is the newest version.`);
    return EXIT_OK;
  }
  if (!prompter.interactive && !deps.yes) {
    prompter.outro(`Remembrancer ${newest} is out, and this is ${current}. Run again with --yes to update.`);
    return EXIT_OK;
  }
  prompter.info(`Remembrancer ${newest} is out, and this is ${current}.`);
  const folder = await mkdtemp(join(tmpdir(), 'remembrancer-update-'));
  try {
    const file = join(folder, 'get-remembrancer.sh');
    await writeFile(file, script);
    const code = await host.runAttached('sh', [file, '--data-dir', deps.dataDir, ...(deps.yes ? ['--yes'] : []), ...(deps.sudo ? [] : ['--no-sudo'])]);
    return code ?? EXIT_BLOCKED;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Replace the version in `app` with this one, in `next`. */
async function putInPlace(deps: UpdateDeps, installation: Installation, to: string): Promise<number> {
  const { host, prompter, backend } = deps;
  const { folders, state, services } = installation;
  prompter.intro('Remembrancer Installer · update');
  const installed = (await readBundle(host, folders.app))?.version;
  if (installed !== undefined && compareVersions(to, installed) <= 0) {
    prompter.outro(`Remembrancer ${installed} is installed, and this is ${to}. An older version cannot read what a newer one has saved, so nothing was changed.`);
    return EXIT_BLOCKED;
  }
  const from = installed ?? 'the installed version';
  if (state === null || services.length === 0) {
    await swap(folders);
    await discardReplaced(folders);
    prompter.outro(`Remembrancer ${to} is in ${folders.app}, in place of ${from}. It is not set up yet. To do that, run \`${installerCommand(host, 'install', deps.dataDir)}\`.`);
    return EXIT_OK;
  }
  const manager = plannedManager(state.plan.services);
  if (!deps.sudo && manager === 'systemd' && !prompter.interactive) {
    prompter.outro('With --no-sudo, updating needs a terminal: you run the commands that stop and start the services while it waits. Nothing was changed.');
    return EXIT_BLOCKED;
  }
  const size = await databaseBytes(installation.databases);
  const full = await fullDisk(host, installation.databases);
  if (full !== null) {
    prompter.outro(`Updating copies the databases first. That takes ${formatBytes(full.needed)} in ${full.folder}, and only ${formatBytes(full.free)} is free there. Nothing was changed.`);
    return EXIT_BLOCKED;
  }

  const names = services.map(service => service.name).join(' and ');
  prompter.note([
    `What is new: ${RELEASES}/tag/v${to}`,
    '',
    `Stops ${names}. That can take a minute or two while Engine finishes its work.`,
    `Copies ${services.length === 1 ? 'its database' : 'their databases'} (${formatBytes(size)}), then puts ${to} in ${folders.app} and starts ${names} again.`,
    `If ${to} does not start, puts ${from} and the databases back.`,
    'Your notes, settings and keys stay as they are.',
  ].join('\n'), `Update Remembrancer from ${from} to ${to}`);
  const approved = prompter.interactive ? await prompter.confirm({ message: `Update to ${to} now?`, initialValue: true }) : deps.yes;
  if (!approved) {
    prompter.outro(`Nothing was changed.${prompter.interactive ? '' : ' Run again with --yes to update.'} The download stays in ${folders.next} for the next time.`);
    return EXIT_OK;
  }

  try {
    for (const service of [...services].reverse()) await stopService(backend, service);
    await withSpinner(prompter, 'Copying the databases…', () => copyDatabases(installation.databases), () => 'Copied the databases.');
    await swap(folders);
  } catch (error) {
    if (error instanceof ServicePausedError || error instanceof CancelledError) throw error;
    const down: string[] = [];
    for (const { unit } of services) await backend.resume(unit).catch(() => { down.push(startCommand(manager, unit)); });
    throw new UpdateError([
      (error as Error).message,
      `Nothing was replaced: Remembrancer ${from} is still installed.`,
      ...(down.length > 0 ? ['Start it again with:', ...down.map(line => `  ${line}`)] : []),
    ].join('\n'));
  }
  if (!await finish(deps, installation)) return EXIT_BLOCKED;
  prompter.outro(`Remembrancer is updated from ${from} to ${to}. Checking it (free, read-only):`);
  // By the version in place, since this process runs from `next`, which is gone. So is the folder
  // the user is in, when that was `app`: a program cannot start there.
  return await host.runAttached(launcherIn(folders), ['status', '--data-dir', deps.dataDir], { cwd: folders.home }) ?? EXIT_BLOCKED;
}

/**
 * Start the version in `app` and wait until it answers. Then the one in `replaced` is no longer
 * needed; when it does not answer, that one comes back. Returns whether the newer one runs.
 */
async function finish(deps: UpdateDeps, installation: Installation): Promise<boolean> {
  const { host, prompter } = deps;
  const { folders } = installation;
  const to = await versionIn(host, folders.app);
  const from = (await readBundle(host, folders.replaced))?.version ?? 'the older version';
  try {
    await startServices(deps, installation, `Going back to ${from}.`);
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    prompter.warn(error.message);
    // Left by an earlier try of the same version: from here on, what is there is this one's.
    const kept = installation.databases.flatMap(path => filesOf(keptDatabase(path, to)));
    await Promise.all(kept.map(path => rm(path, { force: true })));
    await rename(folders.replaced, folders.returning);
    await goBack(deps, installation);
    return false;
  }
  if (installation.state !== null) await refreshPlugin(prompter, installation.state, folders.app);
  await discardReplaced(folders);
  await Promise.all(installation.databases.flatMap(path => filesOf(databaseCopy(path))).map(path => rm(path, { force: true })));
  return true;
}

/**
 * Put the version in `returning` and the databases it had back, and start it. It may have been cut
 * off anywhere before, so each step finds out whether it was done.
 */
async function goBack(deps: UpdateDeps, installation: Installation): Promise<void> {
  const { host, prompter, backend } = deps;
  const { folders, services } = installation;
  const from = (await readBundle(host, folders.returning))?.version ?? 'the older version';
  const to = await versionIn(host, folders.app);
  try {
    for (const service of [...services].reverse()) await stopService(backend, service);
    for (const path of installation.databases) await restoreDatabase(path, to);
    await removeDiscarded(folders);
    await rename(folders.app, folders.discarded);
    await rename(folders.returning, folders.app);
  } catch (error) {
    if (error instanceof ServicePausedError || error instanceof CancelledError) throw error;
    throw new UpdateError([
      `Remembrancer ${to} did not start, and going back to ${from} stopped: ${(error as Error).message}`,
      `Run \`${installerCommand(host, 'update', deps.dataDir)}\` again to finish going back.`,
    ].join('\n'));
  }
  await startServices(deps, installation, `Remembrancer ${from} is in place again, with its databases, but it does not start either.`);
  await removeDiscarded(folders);
  const kept = await existing(installation.databases.flatMap(path => filesOf(keptDatabase(path, to))));
  prompter.outro([
    `Remembrancer ${to} did not start, so ${from} is running again, with its databases as they were before the update.`,
    ...(kept.length > 0
      ? [`What ${to} did to the databases is kept in case you need it. Remove it with: ${shellCommand(['rm', '-f', ...kept])}`]
      : []),
  ].join('\n'));
}

/** Start what going back had put in place when it was cut off. Another version may be the way out when it does not start. */
async function startAfterGoingBack(deps: UpdateDeps, installation: Installation): Promise<void> {
  try {
    await startServices(deps, installation, 'It has not started since an earlier update went back to it.');
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    deps.prompter.warn(error.message);
  }
  await removeDiscarded(installation.folders);
}

async function startServices(deps: UpdateDeps, { services }: Installation, whenItFails: string): Promise<void> {
  for (const service of services) {
    await deps.backend.resume(service.unit);
    await waitUntilAnswering(deps, service.port, { ...service, whenItFails });
  }
}

async function stopService(backend: ServiceBackend, { unit, name }: Service): Promise<void> {
  await backend.stop(unit);
  const { stopped, detail } = await backend.health(unit);
  // Its database is copied next, and a running service would still be writing it.
  if (!stopped) throw new ServiceError(`${name} is still running: ${detail}.`);
}

/**
 * Give the Obsidian plugin the installer added its newer files. Its settings and tokens, in
 * `data.json`, stay. A plugin the installer did not add, or that is gone, is left alone.
 */
async function refreshPlugin(prompter: Prompter, state: InstallState, repoRoot: string): Promise<void> {
  const handoff = state.stages.handoff;
  const vault = state.plan.vault?.path;
  if (!vault || handoff?.obsidian_plugin !== 'installed' || handoff.obsidian_plugin_id !== OBSIDIAN_PLUGIN_ID) return;
  const folder = obsidianPluginDir(vault);
  try {
    if (!await exists(join(folder, 'manifest.json'))) return;
    for (const file of PLUGIN_BUNDLE) await copyFile(join(pluginPackageDir(repoRoot), file), join(folder, file));
    prompter.info('Updated the Remembrancer plugin in Obsidian. Restart Obsidian to use it.');
  } catch (error) {
    prompter.warn(`The Remembrancer plugin in Obsidian could not be updated: ${(error as Error).message}.`);
  }
}

/** `next` becomes `app`, and `app` becomes `replaced`. */
async function swap(folders: DownloadFolders): Promise<void> {
  await rename(folders.app, folders.replaced);
  try {
    await rename(folders.next, folders.app);
  } catch (error) {
    await rename(folders.replaced, folders.app);
    throw error;
  }
}

/** Remove the older version, under another name first: half removed, it must not be found as `replaced`. */
async function discardReplaced(folders: DownloadFolders): Promise<void> {
  await removeDiscarded(folders);
  await rename(folders.replaced, folders.discarded);
  await removeDiscarded(folders);
}

/** What cannot be removed only takes up space, and the next update tries again. */
async function removeDiscarded(folders: DownloadFolders): Promise<void> {
  await rm(folders.discarded, { recursive: true, force: true }).catch(() => {});
}

/** The services this installation started and whose definitions are still installed. */
async function installedServices(host: Host, state: InstallState | null): Promise<Service[]> {
  if (state === null) return [];
  const { plan, stages } = state;
  const services: Service[] = [
    ...(stages.engine ? [{ ...engineService(plan.services), port: plan.services.engine_port }] : []),
    ...(plan.curator && stages.curator ? [{ ...curatorService(plan.services), port: plan.services.curator_port }] : []),
  ];
  const installed = await Promise.all(services.map(({ unit }) => host.pathExists(plannedServicePath(plan.services, unit))));
  return services.filter((_, index) => installed[index]);
}

/** A service definition that runs from `app`, of an installation whose data directory is not known. */
async function installedDefinition(host: Host): Promise<string | null> {
  const manager = serviceManagerFor(host.platform);
  for (const unit of [SERVICE_UNITS, FORMER_SERVICE_UNITS].flatMap(({ engine, curator }) => [engine, curator])) {
    const path = join(serviceDirFor(manager, host.homeDir), serviceFileName(manager, unit));
    // The part of the path that neither systemd nor launchd writes any differently.
    if ((await host.readText(path))?.includes('/.remembrancer/app/')) return path;
  }
  return null;
}

/** The databases the services use, as their env files name them, whether they exist now or not. */
async function databases(host: Host, state: InstallState | null): Promise<string[]> {
  if (state === null) return [];
  const { plan } = state;
  const named = async (envFile: string, variable: string, otherwise: string) => {
    const text = await host.readText(envFile);
    // Both services run in the data directory.
    return resolve(plan.data_dir, (text === null ? undefined : parseEnvFile(text).get(variable)?.trim()) || otherwise);
  };
  return [
    // Where each service keeps its database when its env file does not say.
    ...(plan.vault ? [await named(engineEnvPath(plan.data_dir), 'DB_PATH', join(plan.vault.path, '.vault-engine', 'vault.db'))] : []),
    ...(plan.curator ? [await named(curatorEnvPath(plan.data_dir), 'CURATOR_DB_PATH', join('.state', 'curator.db'))] : []),
  ];
}

/** Beside the database, so on the same disk: many file systems then copy it without using space. */
function databaseCopy(path: string): string {
  return `${path}.before-update`;
}

/** Where going back keeps the database a newer version used. */
function keptDatabase(path: string, version: string): string {
  return `${path}.from-${version}`;
}

/** A SQLite database's files that hold data. The third, `-shm`, is made again from them. */
function filesOf(database: string): string[] {
  return [database, `${database}-wal`];
}

async function databaseBytes(paths: readonly string[]): Promise<number> {
  const sizes = await Promise.all((await existing(paths.flatMap(filesOf))).map(async path => (await stat(path)).size));
  return sizes.reduce((total, size) => total + size, 0);
}

/** A disk that has no room for a copy of each database on it, or null when all have. */
async function fullDisk(host: Host, paths: readonly string[]): Promise<{ folder: string; needed: number; free: number } | null> {
  const disks = new Map<number, { folder: string; needed: number; free: number }>();
  for (const path of await existing(paths)) {
    const folder = dirname(path);
    const { dev } = await stat(folder);
    const disk = disks.get(dev) ?? { folder, needed: 0, free: await host.freeDiskBytes(folder) ?? Infinity };
    disk.needed += await databaseBytes([path]);
    disks.set(dev, disk);
  }
  return [...disks.values()].find(disk => disk.needed > disk.free) ?? null;
}

/**
 * Copy each database, with its services stopped. An earlier update's copies are replaced. An
 * installation that was cut off early may have no database yet: an empty copy says so.
 */
async function copyDatabases(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    const [from, to] = [filesOf(path), filesOf(databaseCopy(path))];
    for (const [index, file] of from.entries()) {
      await rm(to[index] as string, { force: true });
      if (await exists(file)) await copyFile(file, to[index] as string, constants.COPYFILE_FICLONE);
    }
    if (!await exists(path)) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(databaseCopy(path), '');
    }
  }
}

/**
 * Put a database's copy back, and keep what the newer version made of it: it may have run for a
 * while, and saved something. Renames only, so it takes no space. The main file moves last each
 * time, so where it is says which half was finished when this was cut off.
 */
async function restoreDatabase(path: string, version: string): Promise<void> {
  const [copy, kept] = [databaseCopy(path), keptDatabase(path, version)];
  if (await exists(copy) && !await exists(kept)) await moveDatabase(path, kept);
  // There was none, and Engine sets a new installation up only when it finds none.
  if (await databaseBytes([copy]) === 0) await rm(copy, { force: true });
  else await moveDatabase(copy, path);
}

async function moveDatabase(from: string, to: string): Promise<void> {
  if (!await exists(from)) return;
  await rm(`${from}-shm`, { force: true });
  const [sources, targets] = [filesOf(from), filesOf(to)];
  for (const index of [1, 0]) {
    if (await exists(sources[index] as string)) await rename(sources[index] as string, targets[index] as string);
  }
}

/** Negative when `a` is the older version. As in npm, 0.2.0-beta.1 comes before 0.2.0. */
export function compareVersions(a: string, b: string): number {
  const [first, second] = [a, b].map(version => {
    const [, core = '', label = ''] = /^([\d.]+)(?:-([^+]*))?/.exec(version) ?? [];
    return { numbers: core.split('.').map(Number), label };
  }) as [{ numbers: number[]; label: string }, { numbers: number[]; label: string }];
  for (let index = 0; index < Math.max(first.numbers.length, second.numbers.length); index++) {
    const difference = (first.numbers[index] ?? 0) - (second.numbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (first.label === '' || second.label === '') return Number(first.label === '') - Number(second.label === '');
  return first.label.localeCompare(second.label, 'en', { numeric: true });
}

async function versionIn(host: Host, folder: string): Promise<string> {
  return (await readBundle(host, folder))?.version ?? 'the newer version';
}

async function realPath(host: Host, path: string): Promise<string> {
  return host.realPath(path).catch(() => path);
}

async function existing(paths: readonly string[]): Promise<string[]> {
  const found = await Promise.all(paths.map(exists));
  return paths.filter((_, index) => found[index]);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
