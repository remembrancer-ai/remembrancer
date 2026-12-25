import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Host } from './host.js';
import { shellCommand } from './text.js';

/** Conventional ports from the reference deployment. */
export const ENGINE_PORT = 3334;
export const CURATOR_PORT = 3335;

/** Engine's settings folder unless the vault already uses that name. */
export const DEFAULT_SETTINGS_DIR = 'Settings';
/** Where Engine writes wiki pages (the vault map's wikiDir default) and Curator its journal. */
export const DEFAULT_WIKI_DIR = 'Wikis';
/** The folder offered for Curator's topic notes (the vault map's topicDir). */
export const DEFAULT_TOPIC_DIR = 'Topics';

export function defaultDataDir(homeDir: string): string {
  return join(homeDir, 'vault-suite-data');
}

/**
 * install.sh sets this to its own path. The `vault-installer` bin exists only inside the
 * workspace, so messages name the script instead.
 */
export const INSTALLER_COMMAND_VAR = 'VAULT_INSTALLER_COMMAND';

/**
 * install.sh moves into the checkout to build, so it sets this to the folder it was run
 * from; relative paths and the vault folder's starting suggestion mean that folder.
 */
export const INSTALLER_CWD_VAR = 'VAULT_INSTALLER_CWD';

/** Whether `path` is `folder` or inside it (both absolute). */
export function isWithin(path: string, folder: string): boolean {
  const relativePath = relative(folder, path);
  return relativePath === ''
    || (relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath));
}

/**
 * A command line that runs the installer's `command` the way this run was started:
 * install.sh's path when it started the installer, otherwise `node <path>/dist/cli.js`.
 * A data directory other than the default is passed along, since the saved install
 * lives there.
 */
export function installerCommand(host: Pick<Host, 'env' | 'homeDir'>, command: string, dataDir?: string): string {
  const script = host.env(INSTALLER_COMMAND_VAR);
  // The built entrypoint, also when this run is from source (`tsx src/cli.ts`).
  const program = script ? [script] : ['node', fileURLToPath(new URL('../dist/cli.js', import.meta.url))];
  const otherDataDir = dataDir !== undefined && resolve(dataDir) !== defaultDataDir(host.homeDir);
  return shellCommand([...program, command, ...(otherDataDir ? ['--data-dir', dataDir] : [])]);
}

/** The checkout or release download this installer runs from (`packages/installer/{src,dist}/…`). */
export function repoRootFromModule(moduleUrl: string): string {
  return resolve(fileURLToPath(new URL('.', moduleUrl)), '..', '..', '..');
}

/** What a release download says about itself, in `bundle.json` at its top folder. */
export interface Bundle {
  /** The release's version. */
  version: string;
  /** The system it was built for, such as `linux-x64` or `darwin-arm64`. */
  target: string;
}

/**
 * The release download the installer runs from, or null in a checkout. A download has
 * everything built already and no npm, so nothing in it is built or installed again
 * (`scripts/make-bundle.mjs` makes it).
 */
export async function readBundle(host: Pick<Host, 'readText'>, repoRoot: string): Promise<Bundle | null> {
  const text = await host.readText(join(repoRoot, 'bundle.json'));
  if (text === null) return null;
  try {
    const { version, target } = JSON.parse(text) as Partial<Bundle>;
    return typeof version === 'string' && typeof target === 'string' ? { version, target } : null;
  } catch {
    return null;
  }
}

/** `path` with symlinks resolved, for a path whose last parts may not exist yet. */
export async function existingRealPath(host: Pick<Host, 'pathExists' | 'realPath'>, path: string): Promise<string> {
  if (await host.pathExists(path)) return host.realPath(path);
  const parent = dirname(path);
  return parent === path ? path : join(await existingRealPath(host, parent), basename(path));
}

/**
 * Where the one-line command keeps what it installs (scripts/get-remembrancer.sh). Updating
 * replaces and deletes folders in it, so nothing of the user's goes there.
 */
export function programFolder(homeDir: string): string {
  return join(homeDir, '.remembrancer');
}

/** The folders in it. */
export interface DownloadFolders {
  home: string;
  /** The version in use; the services run from here, so its path never changes. */
  app: string;
  /** A newer version, unpacked, before an update puts it in place. */
  next: string;
  /** The version in use until now, while an update waits for the newer one to start. */
  replaced: string;
  /** That version, once the newer one did not start and an update is putting it back. */
  returning: string;
  /** A version an update no longer needs, until the other one's services run. */
  discarded: string;
}

export function downloadFolders(home: string): DownloadFolders {
  return { home, app: join(home, 'app'), next: join(home, 'next'), replaced: join(home, 'replaced'), returning: join(home, 'returning'), discarded: join(home, 'discarded') };
}

/** The Node.js major version the services must run on, from the checkout's `.nvmrc`. */
export async function requiredNodeMajor(repoRoot: string): Promise<number | null> {
  try {
    const pinned = (await readFile(join(repoRoot, '.nvmrc'), 'utf8')).trim().replace(/^v/, '');
    const major = Number.parseInt(pinned, 10);
    return Number.isInteger(major) ? major : null;
  } catch {
    return null;
  }
}

/** Expand a leading `~` and resolve relative paths against `cwd`. */
export function resolveUserPath(input: string, homeDir: string, cwd: string): string {
  const trimmed = input.trim();
  const expanded = trimmed === '~'
    ? homeDir
    : trimmed.startsWith('~/') ? join(homeDir, trimmed.slice(2)) : trimmed;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}
