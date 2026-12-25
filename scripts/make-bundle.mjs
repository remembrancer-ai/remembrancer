#!/usr/bin/env node
// Makes a release download: one archive with everything an install runs, so the person
// installing needs no checkout, Node.js, npm or build.
//
//   node scripts/make-bundle.mjs <output-dir> [--target linux-x64|darwin-arm64] [--no-build]
//
// Run it on the Node.js major version in .nvmrc, from a checkout with its dependencies
// installed. It writes remembrancer-<version>-<target>.tar.gz and its .sha256 into
// <output-dir>. The version is the root package.json's. --no-build uses the build that is
// already there.
//
// The archive holds one folder with the repository's layout, which is how the installer and the
// services find their files:
//
//   remembrancer      starts the installer on the Node.js that comes with it
//   bundle.json       version, target, Node.js version and commit; tells the installer this is
//                     a download, where nothing is built (readBundle in packages/installer)
//   runtime/node      the newest official Node.js of the major version in .nvmrc, checked
//                     against its published SHA-256
//   packages/*/dist   the build, with the Obsidian plugin ready to copy
//   node_modules      what the build needs to run, with the target's native binaries only
//
// The target does not have to be this computer: npm and better-sqlite3 fetch another system's
// ready-made binaries, and checkNativeFiles refuses an archive that holds the wrong ones.
// Try the result with scripts/check-bundle.mjs. scripts/make-release.mjs makes every target's.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TARGETS = {
  'linux-x64': { platform: 'linux', arch: 'x64' },
  'darwin-arm64': { platform: 'darwin', arch: 'arm64' },
};
/** What runs on the user's computer; npm installs what these need and nothing else. */
const INSTALLED = ['vault-engine', 'vault-curator', 'vault-installer'];
/** Never part of an install. */
const LEFT_OUT_PACKAGES = ['bench'];
const PLUGIN_FILES = ['main.js', 'manifest.json', 'styles.css', 'README.md'];

function fail(message) {
  console.error(`make-bundle: ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'], ...options });
}

/** Every file under a folder, not following links. */
function* files(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

/** Source maps and type declarations: only an editor or a debugger reads them. */
export function isDeveloperFile(path) {
  return /\.map$|\.d\.[cm]?ts$/.test(path);
}

/** What a native file runs on, from its first bytes: 'linux-x64', 'darwin-arm64', 'other', or null when it is not one. */
export function nativeTarget(head) {
  if (head.length < 20) return null;
  if (head.readUInt32BE(0) === 0x7f454c46) return head.readUInt16LE(18) === 62 ? 'linux-x64' : 'other';
  if (head.readUInt32LE(0) === 0xfeedfacf) return head.readUInt32LE(4) === 0x0100000c ? 'darwin-arm64' : 'other';
  // Another Mac format (universal or 32-bit), or Windows.
  if ([0xcafebabe, 0xfeedface].includes(head.readUInt32BE(0)) || head.toString('latin1', 0, 2) === 'MZ') return 'other';
  return null;
}

function readHead(path) {
  const head = Buffer.alloc(20);
  const file = openSync(path, 'r');
  try {
    return head.subarray(0, readSync(file, head, 0, 20, 0));
  } finally {
    closeSync(file);
  }
}

/** Remove what npm installs but this target never loads. */
function trimModules(modules, target) {
  const { platform, arch } = TARGETS[target];
  // onnxruntime-node ships every system's binaries in one package.
  const runtimes = join(modules, 'onnxruntime-node', 'bin', 'napi-v6');
  for (const system of readdirSync(runtimes)) {
    for (const cpu of readdirSync(join(runtimes, system))) {
      if (system !== platform || cpu !== arch) rmSync(join(runtimes, system, cpu), { recursive: true });
    }
    if (readdirSync(join(runtimes, system)).length === 0) rmSync(join(runtimes, system), { recursive: true });
  }
  // The search model's library names it for browsers; on Node.js it loads onnxruntime-node.
  rmSync(join(modules, 'onnxruntime-web'), { recursive: true, force: true });
  // Binaries for Alpine (musl), which the bundled Node.js does not run on.
  for (const scope of readdirSync(modules).filter(name => name.startsWith('@'))) {
    for (const name of readdirSync(join(modules, scope))) {
      if (/-(linux)?musl(-|$)/.test(name)) rmSync(join(modules, scope, name), { recursive: true });
    }
  }
}

/** Every native file must be the target's: a missing prebuilt binary can leave this computer's in its place. */
function checkNativeFiles(folder, target) {
  const wrong = [];
  let right = 0;
  for (const path of files(folder)) {
    const found = nativeTarget(readHead(path));
    if (found === target) right++;
    else if (found !== null) wrong.push(path.slice(folder.length + 1));
  }
  if (wrong.length > 0) fail(`these files are not for ${target}:\n  ${wrong.join('\n  ')}`);
  for (const name of ['better-sqlite3/build/Release/better_sqlite3.node', 'onnxruntime-node', `sqlite-vec-${target}`, `@img/sharp-${target}`]) {
    if (!existsSync(join(folder, 'node_modules', name))) fail(`node_modules/${name} is missing`);
  }
  return right;
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) fail(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * The newest release of a Node.js major version, from nodejs.org's list. A download carries its
 * own Node.js, so its security fixes reach people only through a new download: each one takes
 * the newest there is, not the version that happens to be installed where it is made.
 */
export function newestNode(releases, major) {
  const parts = version => version.slice(1).split('.').map(Number);
  return releases.map(release => release.version)
    .filter(version => parts(version)[0] === Number(major))
    .sort((a, b) => parts(b)[1] - parts(a)[1] || parts(b)[2] - parts(a)[2])[0] ?? null;
}

/** That official Node.js. Native modules work across a major version. */
async function addNode(folder, target, scratch, version) {
  const name = `node-${version}-${target}`;
  const from = `https://nodejs.org/dist/${version}`;
  const [archive, sums] = [await download(`${from}/${name}.tar.gz`), (await download(`${from}/SHASUMS256.txt`)).toString('utf8')];
  const published = sums.split('\n').map(line => line.split(/\s+/)).find(([, file]) => file === `${name}.tar.gz`)?.[0];
  const actual = createHash('sha256').update(archive).digest('hex');
  if (published !== actual) fail(`${name}.tar.gz does not match its published SHA-256`);
  const path = join(scratch, 'node.tar.gz');
  writeFileSync(path, archive);
  run('tar', ['-xzf', path, '-C', scratch, `${name}/bin/node`, `${name}/LICENSE`]);
  mkdirSync(join(folder, 'runtime'));
  cpSync(join(scratch, name, 'bin', 'node'), join(folder, 'runtime', 'node'));
  cpSync(join(scratch, name, 'LICENSE'), join(folder, 'runtime', 'LICENSE'));
}

const LAUNCHER = `#!/bin/sh
# Starts Remembrancer Installer on the Node.js that comes with this download.
set -e
self="$0"
# Follow links, so a link to this file from a folder on PATH works.
while [ -h "$self" ]; do
  link="$(readlink "$self")"
  case "$link" in /*) self="$link" ;; *) self="$(dirname "$self")/$link" ;; esac
done
root="$(cd "$(dirname "$self")" && pwd -P)"
# With no command, or only options, install is meant.
case "\${1:-}" in
  plan | install | status | update | undo | uninstall | -h | --help | --version) ;;
  *) set -- install "$@" ;;
esac
# The installer's messages name this file.
export VAULT_INSTALLER_COMMAND="$root/remembrancer"
exec "$root/runtime/node" "$root/packages/installer/dist/cli.js" "$@"
`;

async function main(argv) {
  const options = { build: true, target: `${process.platform}-${process.arch}` };
  const paths = [];
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--no-build') options.build = false;
    else if (argv[index] === '--target') options.target = argv[++index];
    else if (argv[index].startsWith('-')) fail(`unknown option ${argv[index]}`);
    else paths.push(argv[index]);
  }
  if (paths.length !== 1) fail('name one output folder');
  const { target } = options;
  if (!Object.hasOwn(TARGETS, target)) fail(`no download is made for ${target}; choose ${Object.keys(TARGETS).join(' or ')}`);
  const major = readFileSync(join(ROOT, '.nvmrc'), 'utf8').trim().replace(/^v/, '').split('.')[0];
  if (process.versions.node.split('.')[0] !== major) fail(`run this on Node.js ${major}; this is ${process.version}`);
  const node = newestNode(JSON.parse(await download('https://nodejs.org/dist/index.json')), major);
  if (node === null) fail(`nodejs.org lists no Node.js ${major}`);

  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const name = `remembrancer-${version}-${target}`;
  const output = resolve(paths[0]);
  mkdirSync(output, { recursive: true });

  if (options.build) {
    console.log('Building…');
    run('npm', ['run', 'build']);
    run('npm', ['run', 'build', '-w', 'vault-obsidian']);
  }

  const scratch = mkdtempSync(join(tmpdir(), 'remembrancer-bundle-'));
  try {
    const folder = join(scratch, name);
    mkdirSync(join(folder, 'packages'), { recursive: true });
    for (const file of ['package.json', 'package-lock.json', '.npmrc', '.nvmrc', 'LICENSE']) cpSync(join(ROOT, file), join(folder, file));
    const packages = readdirSync(join(ROOT, 'packages')).filter(entry => existsSync(join(ROOT, 'packages', entry, 'package.json')));
    for (const entry of packages) {
      mkdirSync(join(folder, 'packages', entry));
      cpSync(join(ROOT, 'packages', entry, 'package.json'), join(folder, 'packages', entry, 'package.json'));
    }

    console.log(`Installing what runs, for ${target}…`);
    const { platform, arch } = TARGETS[target];
    run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund', `--os=${platform}`, `--cpu=${arch}`, ...INSTALLED.flatMap(workspace => ['-w', workspace])], {
      cwd: folder,
      env: {
        ...process.env,
        // better-sqlite3 fetches the ready-made binary for the system these name.
        npm_config_platform: platform,
        npm_config_arch: arch,
        SHARP_IGNORE_GLOBAL_LIBVIPS: '1',
        ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip',
      },
    });
    trimModules(join(folder, 'node_modules'), target);

    for (const entry of packages) {
      const from = join(ROOT, 'packages', entry);
      const to = join(folder, 'packages', entry);
      if (LEFT_OUT_PACKAGES.includes(entry)) {
        rmSync(to, { recursive: true });
      } else if (entry === 'obsidian-plugin') {
        for (const file of PLUGIN_FILES) cpSync(join(from, file), join(to, file));
      } else {
        if (!existsSync(join(from, 'dist'))) fail(`packages/${entry} is not built`);
        cpSync(join(from, 'dist'), join(to, 'dist'), { recursive: true });
      }
    }
    cpSync(join(ROOT, 'examples'), join(folder, 'examples'), { recursive: true });
    // npm's own files: nothing is installed in a download.
    for (const file of ['package-lock.json', '.npmrc']) rmSync(join(folder, file));
    for (const path of [...files(join(folder, 'node_modules')), ...files(join(folder, 'packages'))]) {
      if (isDeveloperFile(path)) rmSync(path);
    }

    console.log(`Adding Node.js ${node}…`);
    await addNode(folder, target, scratch, node);
    writeFileSync(join(folder, 'remembrancer'), LAUNCHER, { mode: 0o755 });
    const commit = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(join(folder, 'bundle.json'), `${JSON.stringify({ version, target, node: node.slice(1), commit }, null, 2)}\n`);
    const native = checkNativeFiles(folder, target);

    const archive = join(output, `${name}.tar.gz`);
    run('tar', ['-czf', archive, '-C', scratch, name]);
    const sum = createHash('sha256').update(readFileSync(archive)).digest('hex');
    writeFileSync(`${archive}.sha256`, `${sum}  ${basename(archive)}\n`);
    console.log(`${archive}\n${Math.round(statSync(archive).size / 1e6)} MB, ${native} native files for ${target}, sha256 ${sum}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
