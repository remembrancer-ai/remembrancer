import { mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT_BLOCKED, EXIT_OK } from '../src/exit.js';
import type { Host } from '../src/host.js';
import { PLUGIN_BUNDLE } from '../src/obsidian.js';
import { createProgressPrompter } from '../src/prompter.js';
import { ServiceError, ServicePausedError, type ServiceBackend } from '../src/services.js';
import type { InstallState } from '../src/state.js';
import { compareVersions, installedHost, runUpdate, UpdateError } from '../src/update.js';
import { makeTree, realFilesystemHost, removeTrees, replayPrompter } from './helpers.js';

afterEach(removeTrees);

const [ENGINE, CURATOR] = ['remembrancer-engine.service', 'remembrancer-curator.service'];
const PORTS: Record<number, string> = { 3334: ENGINE, 3335: CURATOR };

/** A release download's files, as far as an update looks at them. */
function download(version: string): Record<string, string> {
  return {
    'bundle.json': JSON.stringify({ version, target: 'linux-x64' }),
    ...Object.fromEntries(PLUGIN_BUNDLE.map(file => [`packages/obsidian-plugin/${file}`, `${file} of ${version}`])),
  };
}

interface Options {
  /** The versions in `app`, `next` and `replaced`. */
  app?: string;
  next?: string;
  replaced?: string;
  /** Services that stop at once, as `<version> <unit>`. */
  broken?: string[];
  /** A unit whose stop command fails, or does nothing. */
  stopFails?: string;
  ignoresStop?: string;
  /** Whether the install was finished: without it nothing is set up, and there is no state. */
  setUp?: boolean;
  running?: string[];
  /** What a command the update starts exits with. */
  exit?: number;
  host?: Partial<Host>;
}

/**
 * A computer with Remembrancer installed by the one-line command. The folders, databases and
 * plugin are real files; the services answer while they run, and starting one writes its
 * version into its database, as a migration would.
 */
async function computer(options: Options = {}) {
  const { app = '0.1.0', next, replaced, broken = [], setUp = true } = options;
  const under = (folder: string, version: string | undefined) => (version === undefined ? {}
    : Object.fromEntries(Object.entries(download(version)).map(([path, text]) => [`.remembrancer/${folder}/${path}`, text])));
  const home = await makeTree({
    ...under('app', app), ...under('next', next), ...under('replaced', replaced),
    ...(setUp ? {
      'data/engine.env': 'DB_PATH="vault.db"\n',
      'data/curator.env': 'CURATOR_DB_PATH="curator.db"\n',
      'data/vault.db': 'notes', 'data/curator.db': 'wikis',
      'notes/.obsidian/plugins/remembrancer/manifest.json': 'manifest.json of 0.1.0',
      'notes/.obsidian/plugins/remembrancer/data.json': 'tokens',
      'units/remembrancer-engine.service': '', 'units/remembrancer-curator.service': '',
    } : {}),
  });
  const [folder, dataDir, plugin] = [join(home, '.remembrancer'), join(home, 'data'), join(home, 'notes/.obsidian/plugins/remembrancer')];
  const text = (path: string) => readFile(path, 'utf8').catch(() => null);
  const version = async (name: string) => (JSON.parse(await text(join(folder, name, 'bundle.json')) ?? '{}') as { version?: string }).version ?? null;
  const events: string[] = [];
  const running = new Set(options.running ?? (setUp ? [ENGINE, CURATOR] : []));
  const crashed = new Set<string>();

  const backend: ServiceBackend = {
    start: async () => { throw new Error('an update installs no service'); },
    restart: async () => { throw new Error('an update restarts no service'); },
    stop: async unit => {
      events.push(`stop ${unit}`);
      if (options.stopFails === unit) throw new ServiceError('sudo systemctl stop failed (exit 1).');
      if (options.ignoresStop !== unit) running.delete(unit);
      crashed.delete(unit);
    },
    resume: async unit => {
      const now = await version('app');
      events.push(`start ${unit} ${now}`);
      if (running.has(unit)) return;
      const database = join(dataDir, unit === ENGINE ? 'vault.db' : 'curator.db');
      for (const file of [database, `${database}-wal`]) {
        const saved = await text(file);
        if (saved !== null) await writeFile(file, `${saved} + ${now}`);
        // A service makes its database when it finds none.
        else if (file === database) await writeFile(file, `made by ${now}`);
      }
      if (broken.includes(`${now} ${unit}`)) crashed.add(unit);
      else running.add(unit);
    },
    health: async unit => ({ stopped: !running.has(unit), restarts: 0, detail: running.has(unit) ? 'running' : 'exited (code 1)' }),
    startedAt: async () => null,
    recentLogs: async unit => (crashed.has(unit) ? 'Error: it broke' : ''),
    logCommand: unit => `journalctl -u ${unit}`,
  };
  const ran: string[][] = [];
  let script: string | null = null;
  let ranIn: string | undefined;
  const host = realFilesystemHost({
    homeDir: home,
    httpStatus: async url => (running.has(PORTS[Number(new URL(url).port)] as string) ? 200 : null),
    runAttached: async (command, args, runOptions) => {
      ran.push([command, ...args]);
      ranIn = runOptions?.cwd;
      if (command === 'sh') script = await text(args[0] as string);
      return options.exit ?? 0;
    },
    env: name => (name === 'VAULT_INSTALLER_COMMAND' ? join(folder, next ? 'next' : 'app', 'remembrancer') : undefined),
    ...options.host,
  });
  const state = {
    plan: {
      repo_root: join(folder, 'app'),
      data_dir: dataDir,
      services: { service_manager: 'systemd', service_dir: join(home, 'units'), engine_unit: ENGINE, curator_unit: CURATOR, engine_port: 3334, curator_port: 3335 },
      vault: { path: join(home, 'notes') },
      curator: {},
    },
    stages: {
      engine: { started_at: '', completed_at: '' }, curator: { started_at: '', completed_at: '' },
      handoff: { started_at: '', completed_at: '', obsidian_plugin: 'installed', obsidian_plugin_id: 'remembrancer' },
    },
  } as unknown as InstallState;

  /** Runs `update` from a folder: `next` when there is one, as get-remembrancer.sh does. */
  const update = async (input: { from?: string; yes?: boolean; sudo?: boolean; confirms?: boolean[]; state?: InstallState | null; dataDir?: string } = {}) => {
    const lines: string[] = [];
    const repoRoot = join(folder, input.from ?? (next ? 'next' : 'app'));
    const replay = replayPrompter({}, input.confirms ?? []);
    const say = (message: string) => { lines.push(message); };
    const prompter = input.confirms
      ? { ...replay.prompter, note: say, info: say, warn: say, outro: say }
      : createProgressPrompter(say);
    const code = await runUpdate({
      host: installedHost(host, repoRoot), prompter, backend, repoRoot, dataDir: input.dataDir ?? dataDir,
      yes: input.yes ?? true, sudo: input.sudo ?? true, pollMs: 1,
    }, input.state !== undefined ? input.state : setUp ? state : null);
    return { code, output: lines.join('\n') };
  };
  return {
    home, folder, dataDir, plugin, events, ran, state, text, version, update, running,
    script: () => script,
    ranIn: () => ranIn,
    folders: async () => (await readdir(folder)).sort(),
    data: async () => (await readdir(dataDir)).sort(),
  };
}

const DATA = ['curator.db', 'curator.env', 'engine.env', 'vault.db'];

describe('putting a newer version in place', () => {
  it('stops both services, swaps the folders at the same path, starts them, and leaves nothing behind', async () => {
    const pc = await computer({ next: '0.2.0' });

    const { code, output } = await pc.update();

    expect(code).toBe(EXIT_OK);
    expect(pc.events).toEqual([`stop ${CURATOR}`, `stop ${ENGINE}`, `start ${ENGINE} 0.2.0`, `start ${CURATOR} 0.2.0`]);
    expect(await pc.version('app')).toBe('0.2.0');
    expect(await pc.folders()).toEqual(['app']);
    expect(await pc.data()).toEqual(DATA);
    expect(await pc.text(join(pc.dataDir, 'vault.db'))).toBe('notes + 0.2.0');
    expect(output).toContain('Remembrancer is updated from 0.1.0 to 0.2.0.');
    expect(pc.ran).toEqual([[join(pc.folder, 'app', 'remembrancer'), 'status', '--data-dir', pc.dataDir]]);
    // The user may be in the older version's folder, which is gone.
    expect(pc.ranIn()).toBe(pc.folder);
  });

  it('gives the Obsidian plugin its new files and keeps its settings', async () => {
    const pc = await computer({ next: '0.2.0' });
    expect((await pc.update()).output).toContain('Updated the Remembrancer plugin in Obsidian.');
    expect(await pc.text(join(pc.plugin, 'main.js'))).toBe('main.js of 0.2.0');
    expect(await pc.text(join(pc.plugin, 'manifest.json'))).toBe('manifest.json of 0.2.0');
    expect(await pc.text(join(pc.plugin, 'data.json'))).toBe('tokens');
  });

  it('leaves a plugin alone that the user removed or the installer did not add', async () => {
    const removed = await computer({ next: '0.2.0' });
    await rm(removed.plugin, { recursive: true });
    const kept = await computer({ next: '0.2.0' });
    kept.state.stages.handoff!.obsidian_plugin = 'kept';
    for (const pc of [removed, kept]) {
      expect((await pc.update()).output).not.toContain('plugin');
      expect(await pc.text(join(pc.plugin, 'main.js'))).toBeNull();
    }
  });

  it('asks first, and headlessly needs --yes', async () => {
    const asked = await computer({ next: '0.2.0' });
    const declined = await asked.update({ confirms: [false] });
    expect(declined.code).toBe(EXIT_OK);
    expect(declined.output).toContain('releases/tag/v0.2.0');
    expect(declined.output).toContain('Nothing was changed.');
    expect((await asked.update({ yes: false })).output).toContain('Run again with --yes to update.');
    expect(asked.events).toEqual([]);
    expect(await asked.folders()).toEqual(['app', 'next']);

    expect((await asked.update({ confirms: [true] })).code).toBe(EXIT_OK);
    expect(await asked.version('app')).toBe('0.2.0');
  });

  it('never replaces a version with an older or equal one', async () => {
    for (const next of ['0.1.0', '0.0.9']) {
      const pc = await computer({ next });
      const { code, output } = await pc.update();
      expect(code).toBe(EXIT_BLOCKED);
      expect(output).toContain('An older version cannot read what a newer one has saved');
      expect(pc.events).toEqual([]);
      expect(await pc.version('app')).toBe('0.1.0');
    }
  });

  it('reports a check that fails after it, without going back', async () => {
    const pc = await computer({ next: '0.2.0', exit: EXIT_BLOCKED });
    const { code, output } = await pc.update();
    expect(code).toBe(EXIT_BLOCKED);
    expect(output).toContain('updated from 0.1.0 to 0.2.0');
    expect(await pc.version('app')).toBe('0.2.0');
  });

  it('only swaps the folders when nothing is set up yet, and says how to set it up', async () => {
    const pc = await computer({ next: '0.2.0', setUp: false });
    const { code, output } = await pc.update({ yes: false });
    expect(code).toBe(EXIT_OK);
    expect(output).toContain('It is not set up yet.');
    // The folder this ran from is gone, so the command names the one that stays.
    expect(output).toContain(`${join(pc.folder, 'app', 'remembrancer')} install`);
    expect(await pc.version('app')).toBe('0.2.0');
    expect(await pc.folders()).toEqual(['app']);
  });
});

describe('going back', () => {
  it.each([ENGINE, CURATOR])('puts the older version and its databases back when the newer %s does not start', async unit => {
    const pc = await computer({ next: '0.2.0', broken: [`0.2.0 ${unit}`] });

    const { code, output } = await pc.update();

    expect(code).toBe(EXIT_BLOCKED);
    expect(await pc.version('app')).toBe('0.1.0');
    expect(await pc.folders()).toEqual(['app']);
    expect([...pc.running].sort()).toEqual([CURATOR, ENGINE]);
    // Nothing the newer version wrote is in the databases the older one reads.
    expect(await pc.text(join(pc.dataDir, 'vault.db'))).toBe('notes + 0.1.0');
    expect(await pc.text(join(pc.dataDir, 'curator.db'))).toBe('wikis + 0.1.0');
    // It is kept beside them, and named.
    const aside = join(pc.dataDir, 'vault.db.from-0.2.0');
    expect(await pc.text(aside)).toBe('notes + 0.2.0');
    expect(output).toContain('Error: it broke');
    expect(output).toContain('Remembrancer 0.2.0 did not start, so 0.1.0 is running again');
    expect(output).toContain(aside);
    expect(output).not.toContain('run the install again');
    expect(await pc.text(join(pc.plugin, 'manifest.json'))).toBe('manifest.json of 0.1.0');
  });

  it('finds a database where the service keeps it when its env file does not say', async () => {
    const pc = await computer({ next: '0.2.0', broken: [`0.2.0 ${CURATOR}`] });
    const [engine, curator] = [join(pc.home, 'notes', '.vault-engine', 'vault.db'), join(pc.dataDir, '.state', 'curator.db')];
    for (const [env, name, path] of [['engine.env', 'vault.db', engine], ['curator.env', 'curator.db', curator]] as const) {
      await writeFile(join(pc.dataDir, env), 'PORT=1\n');
      await mkdir(dirname(path), { recursive: true });
      await rename(join(pc.dataDir, name), path);
      // The services here write where a link says.
      await symlink(path, join(pc.dataDir, name));
    }
    await pc.update();
    expect(await pc.text(engine)).toBe('notes + 0.1.0');
    expect(await pc.text(curator)).toBe('wikis + 0.1.0');
  });

  it('leaves the older version no database of the newer one when there was none before', async () => {
    const pc = await computer({ next: '0.2.0', broken: [`0.2.0 ${CURATOR}`] });
    await rm(join(pc.dataDir, 'curator.db'));
    await pc.update();
    expect(await pc.version('app')).toBe('0.1.0');
    expect(await pc.text(join(pc.dataDir, 'curator.db'))).toBe('made by 0.1.0');
    expect(await pc.text(join(pc.dataDir, 'curator.db.from-0.2.0'))).toBe('made by 0.2.0');
    expect(await pc.data()).not.toContain('curator.db.before-update');

    // Cut off once the newer version's was set aside.
    const cut = await computer({ app: '0.2.0' });
    await rename(join(cut.dataDir, 'curator.db'), join(cut.dataDir, 'curator.db.from-0.2.0'));
    await writeFile(join(cut.dataDir, 'curator.db.before-update'), '');
    await mkdir(join(cut.folder, 'returning'));
    await writeFile(join(cut.folder, 'returning', 'bundle.json'), JSON.stringify({ version: '0.1.0', target: 'linux-x64' }));
    await cut.update();
    expect(await cut.version('app')).toBe('0.1.0');
    expect(await cut.text(join(cut.dataDir, 'curator.db'))).toBe('made by 0.1.0');
    expect(await cut.data()).not.toContain('curator.db.before-update');

    // An update that works leaves nothing of it.
    const works = await computer({ next: '0.2.0' });
    await rm(join(works.dataDir, 'curator.db'));
    await works.update();
    expect(await works.text(join(works.dataDir, 'curator.db'))).toBe('made by 0.2.0');
    expect(await works.data()).toEqual(DATA);
  });

  it('keeps what a stopped service left in its write-ahead log', async () => {
    const pc = await computer({ next: '0.2.0', broken: [`0.2.0 ${ENGINE}`] });
    await writeFile(join(pc.dataDir, 'vault.db-wal'), 'not in the main file yet');
    await pc.update();
    expect(await pc.text(join(pc.dataDir, 'vault.db-wal'))).toBe('not in the main file yet + 0.1.0');
  });

  it('says so when the older version does not start either', async () => {
    const pc = await computer({ next: '0.2.0', broken: [`0.2.0 ${ENGINE}`, `0.1.0 ${ENGINE}`] });
    await expect(pc.update()).rejects.toThrow(/Remembrancer 0\.1\.0 is in place again, with its databases, but it does not start either/);
    expect(await pc.version('app')).toBe('0.1.0');
  });

  it('replaces nothing when a service cannot be stopped, and starts what it stopped', async () => {
    for (const options of [{ stopFails: ENGINE }, { ignoresStop: ENGINE }]) {
      const pc = await computer({ next: '0.2.0', ...options });
      await expect(pc.update()).rejects.toThrow(UpdateError);
      expect(await pc.version('app')).toBe('0.1.0');
      expect([...pc.running].sort()).toEqual([CURATOR, ENGINE]);
      expect(await pc.data()).toEqual(DATA);
    }
  });

  it('stops before it changes anything when the databases do not fit on the disk twice', async () => {
    const pc = await computer({ next: '0.2.0', host: { freeDiskBytes: async () => 5 } });
    const { code, output } = await pc.update();
    expect(code).toBe(EXIT_BLOCKED);
    expect(output).toContain(`That takes 10 bytes in ${pc.dataDir}, and only 5 bytes is free there. Nothing was changed.`);
    expect(pc.events).toEqual([]);
  });
});

describe('an update that was interrupted', () => {
  const page = "version='0.2.0'\n";

  it('is finished by the next run when the newer version answers', async () => {
    const pc = await computer({ app: '0.2.0', replaced: '0.1.0', running: [], host: { readPage: async () => page } });
    await writeFile(join(pc.dataDir, 'vault.db.before-update'), 'notes');
    const { code, output } = await pc.update({ yes: false });
    expect(code).toBe(EXIT_OK);
    expect(output).toContain('An earlier update did not finish');
    expect(output).toContain('Remembrancer 0.2.0 is the newest version.');
    expect(await pc.folders()).toEqual(['app']);
    expect(await pc.data()).toEqual(DATA);
    expect(pc.running.size).toBe(2);
    expect(await pc.text(join(pc.plugin, 'main.js'))).toBe('main.js of 0.2.0');
  });

  it('goes back when the newer version does not answer, and offers it no second time', async () => {
    const pc = await computer({ app: '0.2.0', replaced: '0.1.0', running: [], broken: [`0.2.0 ${ENGINE}`], host: { readPage: async () => page } });
    await writeFile(join(pc.dataDir, 'vault.db.before-update'), 'notes');
    const { code } = await pc.update();
    expect(code).toBe(EXIT_BLOCKED);
    expect(await pc.version('app')).toBe('0.1.0');
    expect(await pc.text(join(pc.dataDir, 'vault.db'))).toBe('notes + 0.1.0');
    expect(pc.ran).toEqual([]);
  });

  /** As going back leaves things when it is cut off after `done` of its steps. */
  async function cutOffGoingBack(done: number, options: Options = {}) {
    const pc = await computer({ app: '0.2.0', replaced: '0.1.0', running: [], host: { readPage: async () => "version='0.1.0'\n" }, ...options });
    const [vault, curator] = [join(pc.dataDir, 'vault.db'), join(pc.dataDir, 'curator.db')];
    for (const [path, text] of [[vault, 'notes'], [curator, 'wikis']] as const) {
      for (const file of ['', '-wal']) {
        await writeFile(`${path}${file}`, `${text} + 0.2.0`);
        await writeFile(`${path}.before-update${file}`, text);
      }
    }
    const steps = [
      [join(pc.folder, 'replaced'), join(pc.folder, 'returning')],
      ...[vault, curator].flatMap(path => [
        [`${path}-wal`, `${path}.from-0.2.0-wal`], [path, `${path}.from-0.2.0`],
        [`${path}.before-update-wal`, `${path}-wal`], [`${path}.before-update`, path],
      ]),
      [join(pc.folder, 'app'), join(pc.folder, 'discarded')], [join(pc.folder, 'returning'), join(pc.folder, 'app')],
    ] as Array<[string, string]>;
    for (const [from, to] of steps.slice(0, done)) await rename(from, to);
    return { ...pc, steps: steps.length };
  }

  // Between the last two steps there is no `app` to run; get-remembrancer.sh puts that right.
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 11])('goes on going back from after step %i, never through the newer version', async done => {
    const pc = await cutOffGoingBack(done);
    expect(pc.steps).toBe(11);

    await pc.update();

    expect(await pc.version('app')).toBe('0.1.0');
    expect(await pc.folders()).toEqual(['app']);
    expect(pc.events.filter(event => event.startsWith('start'))).toEqual([`start ${ENGINE} 0.1.0`, `start ${CURATOR} 0.1.0`]);
    for (const [name, text] of [['vault.db', 'notes'], ['curator.db', 'wikis']]) {
      for (const file of ['', '-wal']) {
        expect(await pc.text(join(pc.dataDir, `${name}${file}`))).toBe(`${text} + 0.1.0`);
        expect(await pc.text(join(pc.dataDir, `${name}.from-0.2.0${file}`))).toBe(`${text} + 0.2.0`);
        expect(await pc.text(join(pc.dataDir, `${name}.before-update${file}`))).toBeNull();
      }
    }
  });

  it('can still be updated when the version it went back to does not start', async () => {
    const pc = await cutOffGoingBack(11, { next: '0.3.0', broken: [`0.1.0 ${ENGINE}`] });
    const { code, output } = await pc.update();
    expect(code).toBe(EXIT_OK);
    expect(output).toContain('It has not started since an earlier update went back to it.');
    expect(await pc.version('app')).toBe('0.3.0');
  });

  it('keeps nothing of an earlier try of the same version in what it sets aside', async () => {
    const pc = await computer({ next: '0.2.0', broken: [`0.2.0 ${ENGINE}`] });
    await writeFile(join(pc.dataDir, 'vault.db.from-0.2.0'), 'an earlier try');
    await writeFile(join(pc.dataDir, 'vault.db.from-0.2.0-wal'), 'of another day');
    await pc.update();
    expect(await pc.text(join(pc.dataDir, 'vault.db.from-0.2.0'))).toBe('notes + 0.2.0');
    expect(await pc.text(join(pc.dataDir, 'vault.db.from-0.2.0-wal'))).toBeNull();
  });

  it('gives way to a third version, after the second one was dealt with', async () => {
    const pc = await computer({ app: '0.2.0', replaced: '0.1.0', next: '0.3.0', running: [], broken: [`0.2.0 ${ENGINE}`] });
    await writeFile(join(pc.dataDir, 'vault.db.before-update'), 'notes');
    const { code, output } = await pc.update();
    expect(code).toBe(EXIT_OK);
    expect(output).toContain('Remembrancer is updated from 0.1.0 to 0.3.0.');
    expect(await pc.version('app')).toBe('0.3.0');
    expect(await pc.folders()).toEqual(['app']);
  });

  it('never restores a copy from an update that stopped before the folders were swapped', async () => {
    const pc = await computer({ next: '0.2.0', broken: [`0.2.0 ${ENGINE}`] });
    await writeFile(join(pc.dataDir, 'vault.db.before-update'), 'half a copy');
    await writeFile(join(pc.dataDir, 'vault.db.before-update-wal'), 'of another day');
    await pc.update();
    expect(await pc.text(join(pc.dataDir, 'vault.db'))).toBe('notes + 0.1.0');
    expect(await pc.text(join(pc.dataDir, 'vault.db-wal'))).toBeNull();
  });
});

describe('looking for a newer version', () => {
  const release = (version: string) => `#!/bin/sh\nversion='${version}'\nmain "$@"\n`;

  it('runs the newest release\'s own script with this run\'s options', async () => {
    const asked: string[] = [];
    const pc = await computer({ host: { readPage: async url => { asked.push(url); return release('0.2.0'); } } });
    expect((await pc.update({ sudo: false })).code).toBe(EXIT_OK);
    expect(asked).toEqual(['https://github.com/remembrancer-ai/remembrancer/releases/latest/download/get-remembrancer.sh']);
    expect(pc.ran).toEqual([['sh', expect.stringContaining('get-remembrancer.sh'), '--data-dir', pc.dataDir, '--yes', '--no-sudo']]);
    expect(pc.script()).toBe(release('0.2.0'));
  });

  it('only says that there is one, headlessly without --yes', async () => {
    const pc = await computer({ host: { readPage: async () => release('0.2.0') } });
    expect((await pc.update({ yes: false })).output).toContain('Remembrancer 0.2.0 is out, and this is 0.1.0. Run again with --yes to update.');
    expect(pc.ran).toEqual([]);
  });

  it('stops at the newest version, an older release, and a page it cannot read', async () => {
    for (const [page, code, message] of [
      [release('0.1.0'), EXIT_OK, 'Remembrancer 0.1.0 is the newest version.'],
      [release('0.0.9'), EXIT_OK, 'Remembrancer 0.1.0 is the newest version.'],
      ['<html>Sign in to this network</html>', EXIT_BLOCKED, 'Could not read the newest release'],
      [null, EXIT_BLOCKED, 'Could not read the newest release'],
    ] as const) {
      const pc = await computer({ host: { readPage: async () => page } });
      const result = await pc.update();
      expect(result.code).toBe(code);
      expect(result.output).toContain(message);
      expect(pc.ran).toEqual([]);
    }
  });
});

describe('what an update refuses', () => {
  it('a checkout, and a download kept anywhere else', async () => {
    const pc = await computer({ next: '0.2.0' });
    await rm(join(pc.folder, 'next', 'bundle.json'));
    expect((await pc.update()).output).toContain('runs from a checkout');

    const elsewhere = await computer({ next: '0.2.0' });
    await rename(join(elsewhere.folder, 'next'), join(elsewhere.folder, 'remembrancer-0.2.0-linux-x64'));
    expect((await elsewhere.update({ from: 'remembrancer-0.2.0-linux-x64' })).output).toContain('updates itself. Nothing was changed.');
    expect(await elsewhere.version('app')).toBe('0.1.0');
  });

  it('an installation that runs from another folder', async () => {
    const pc = await computer({ next: '0.2.0' });
    pc.state.plan.repo_root = join(pc.home, 'checkout');
    const { code, output } = await pc.update();
    expect(code).toBe(EXIT_BLOCKED);
    expect(output).toContain(`runs from ${join(pc.home, 'checkout')}`);
    expect(pc.events).toEqual([]);
  });

  it('an installation that keeps its files or notes in the folder an update deletes', async () => {
    for (const where of ['data', 'notes'] as const) {
      const pc = await computer({ next: '0.2.0' });
      const inside = join(pc.folder, 'app', where);
      await rename(join(pc.home, where), inside);
      if (where === 'notes') pc.state.plan.vault!.path = inside;
      else pc.state.stages = {};
      const { code, output } = await pc.update(where === 'data' ? { dataDir: inside } : {});
      expect(code).toBe(EXIT_BLOCKED);
      expect(output).toContain(`${inside} is inside ${join(pc.folder, 'app')}`);
      expect(await pc.version('app')).toBe('0.1.0');
    }
    // Also in one that only looks like what an update left behind.
    for (const folder of ['next', 'replaced', 'returning', 'discarded']) {
      const pc = await computer();
      const inside = join(pc.folder, folder, 'data');
      await mkdir(join(pc.folder, folder));
      await rename(pc.dataDir, inside);
      expect((await pc.update({ dataDir: inside })).output).toContain(`${inside} is inside ${join(pc.folder, folder)}`);
      expect(await pc.text(join(inside, 'vault.db'))).toBe('notes');
    }
  });

  it('services whose data directory it was not told', async () => {
    for (const name of ['remembrancer-engine', 'vault-engine']) {
      const unit = `/etc/systemd/system/${name}.service`;
      const reads = (text: string): Partial<Host> => {
        const host = realFilesystemHost();
        return { readText: async path => (path === unit ? text : host.readText(path)) };
      };
      const pc = await computer({ next: '0.2.0', host: reads('ExecStart=/srv/ada/.remembrancer/app/runtime/node …') });
      const { code, output } = await pc.update({ state: null });
      expect(code).toBe(EXIT_BLOCKED);
      expect(output).toContain(`${unit} is installed. Pass --data-dir`);
      expect(await pc.version('app')).toBe('0.1.0');

      // One that runs from a checkout does not use the folder this replaces.
      const checkout = await computer({ next: '0.2.0', host: reads('ExecStart=/usr/bin/node /srv/ada/vault-engine/…') });
      expect((await checkout.update({ state: null })).code).toBe(EXIT_OK);
      expect(await checkout.version('app')).toBe('0.2.0');
    }
  });

  it('--no-sudo without a terminal, since the services are down between its commands', async () => {
    const pc = await computer({ next: '0.2.0' });
    expect((await pc.update({ sudo: false })).output).toContain('With --no-sudo, updating needs a terminal');
    expect(pc.events).toEqual([]);
  });
});

it('a user who has not run a printed root command yet is told to, with nothing replaced', async () => {
  const pc = await computer({ next: '0.2.0' });
  const paused: ServiceBackend = { ...({} as ServiceBackend), stop: async () => { throw new ServicePausedError('Run the commands above to stop it.'); } };
  const lines: string[] = [];
  const repoRoot = join(pc.folder, 'next');
  const code = await runUpdate({
    host: realFilesystemHost({ homeDir: pc.home }), prompter: createProgressPrompter(line => lines.push(line)), backend: paused, repoRoot,
    dataDir: pc.dataDir, yes: true, sudo: true,
  }, pc.state);
  expect(code).toBe(EXIT_BLOCKED);
  expect(lines.at(-1)).toBe('Run the commands above to stop it.');
  expect(await pc.version('app')).toBe('0.1.0');
});

it('orders versions as npm does', () => {
  const ordered = ['0.1.0', '0.2.0-beta.2', '0.2.0-beta.10', '0.2.0', '0.10.0', '1.0.0'];
  expect([...ordered].reverse().sort(compareVersions)).toEqual(ordered);
  expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
});
