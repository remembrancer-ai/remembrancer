#!/usr/bin/env node
// Tries a release download made by make-bundle.mjs on this computer, as someone without Node.js
// has it:
//
//   node scripts/check-bundle.mjs <remembrancer-<version>-<target>.tar.gz>
//
// It unpacks the archive into a temporary folder and runs everything with a PATH that has no
// node, npm or git: the installer, Engine and Curator on a copy of the sample notes, the token
// commands, the web app, and the search model over every note. It installs no service and makes
// no paid call (no provider key is set). Engine downloads its search model from Hugging Face,
// as it does on any first start.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const archive = resolve(process.argv[2] ?? '');
if (!archive.endsWith('.tar.gz') || !existsSync(archive)) {
  console.error('check-bundle: name the .tar.gz to try');
  process.exit(2);
}

const scratch = mkdtempSync(join(tmpdir(), 'remembrancer-check-'));
const running = [];
let failed = false;

function check(name, ok, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${ok || !detail ? '' : `\n${detail}`}`);
  if (!ok) failed = true;
  return ok;
}

function freePort() {
  return new Promise((done, stop) => {
    const server = createServer().once('error', stop);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function until(seconds, test) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const found = await test();
    if (found) return found;
    await new Promise(done => setTimeout(done, 250));
  }
  return null;
}

/** The status an MCP endpoint gives a client that opens a session with this token. */
async function openSession(port, token) {
  const response = await fetch(`http://localhost:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check-bundle', version: '1' } } }),
  }).catch(() => null);
  await response?.body?.cancel();
  return response?.status ?? 0;
}

try {
  const published = readFileSync(`${archive}.sha256`, 'utf8').split(/\s+/)[0];
  check('the archive matches its .sha256', createHash('sha256').update(readFileSync(archive)).digest('hex') === published);

  // A space in the path, as in a Mac's "Application Support".
  const apps = join(scratch, 'My Apps');
  const home = join(scratch, 'home');
  const bin = join(scratch, 'bin');
  for (const folder of [apps, home, bin]) mkdirSync(folder);
  spawnSync('tar', ['-xzf', archive, '-C', apps], { stdio: 'inherit' });
  const root = join(apps, readdirSync(apps)[0] ?? '');
  const bundle = JSON.parse(readFileSync(join(root, 'bundle.json'), 'utf8'));
  console.log(`  ${basename(archive)}: version ${bundle.version}, ${bundle.target}, Node.js ${bundle.node}`);
  const here = `${process.platform}-${process.arch}`;
  if (bundle.target !== here) throw new Error(`this download is for ${bundle.target}, and this computer is ${here}; try it on the system it is for`);

  // Only what a bare system has.
  for (const tool of ['sh', 'dirname', 'readlink', 'df', 'uname', 'systemctl', 'launchctl', 'sudo', 'vm_stat', 'sysctl']) {
    const path = ['/usr/bin', '/bin', '/usr/sbin'].map(folder => join(folder, tool)).find(existsSync);
    if (path) symlinkSync(path, join(bin, tool));
  }
  const env = { PATH: bin, HOME: home, USER: process.env.USER ?? 'tester', TMPDIR: scratch };
  const node = join(root, 'runtime', 'node');
  const runNode = (args, extra = {}, cwd = root) => spawnSync(node, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8' });

  symlinkSync(join(root, 'remembrancer'), join(bin, 'remembrancer'));
  const version = spawnSync(join(bin, 'remembrancer'), ['--version'], { cwd: home, env, encoding: 'utf8' });
  check('the installer starts through a link and says its version', version.stdout?.trim() === bundle.version, version.stderr);

  const vault = join(home, 'notes');
  cpSync(join(root, 'examples', 'sample-vault'), vault, { recursive: true });
  const answers = join(home, 'answers.json');
  writeFileSync(answers, JSON.stringify({ version: 1, vault: { path: vault } }));
  const plan = spawnSync(join(root, 'remembrancer'), ['plan', '--answers', answers, '--json', '--skip-network-check', '--data-dir', join(home, 'data')], { cwd: home, env, encoding: 'utf8' });
  let report = null;
  try { report = JSON.parse(plan.stdout); } catch { /* reported by the check */ }
  const build = report?.preflight?.find(entry => entry.id === 'build');
  check('the practice run accepts the download', build?.status === 'pass', JSON.stringify(build) ?? plan.stderr);
  check('the practice run reads the notes', (report?.structure?.typed_notes ?? 0) > 100, plan.stderr);

  const loads = ['better-sqlite3', 'sqlite-vec', 'sharp', 'onnxruntime-node', 'officeparser', 'unpdf', 'mammoth', 'xlsx'];
  for (const name of loads) {
    const loaded = runNode(['--input-type=module', '-e', `await import('${name}')`], {}, join(root, 'packages', 'engine'));
    check(`${name} loads`, loaded.status === 0, loaded.stderr);
  }

  const start = (service, entry, args, extra) => {
    const log = { text: '' };
    const child = spawn(node, [join(root, 'packages', service, 'dist', entry), ...args], { cwd: home, env: { ...env, ...extra } });
    running.push(child);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log.text += chunk; });
    return log;
  };
  const tail = log => log.text.split('\n').filter(line => !line.startsWith('[embedder-worker] #')).slice(-25).join('\n');
  const [enginePort, curatorPort] = [await freePort(), await freePort()];
  const password = 'check-bundle-only-check-bundle-only';
  const engineDb = { VAULT_PATH: vault, DB_PATH: join(home, 'engine.db') };
  const engine = start('engine', 'index.js', ['--transport', 'http', '--port', String(enginePort)], {
    ...engineDb, EMBEDDER_MODELS_DIR: join(home, 'models'), OAUTH_OWNER_PASSWORD: password, OAUTH_ISSUER_URL: `http://localhost:${enginePort}`,
  });
  const page = await until(60, async () => {
    const response = await fetch(`http://localhost:${enginePort}/app/`).catch(() => null);
    return response?.status === 200 ? response.text() : null;
  });
  check('Engine starts and serves the web app', page?.includes('<script') ?? false, tail(engine));

  const mint = (service, args, extra) => /Bearer ([0-9a-f]{64})/.exec(runNode([join('packages', service, 'dist', 'auth', 'issue-service-token.js'), ...args], extra).stdout)?.[1] ?? '';
  const engineToken = mint('engine', ['--name', 'check'], engineDb);
  check('Engine\'s token command makes a token Engine accepts', await openSession(enginePort, engineToken) === 200);

  const curatorDb = { CURATOR_DB_PATH: join(home, 'curator.db') };
  const curator = start('curator', 'server.js', [], {
    ...curatorDb, ENGINE_URL: `http://localhost:${enginePort}`, ENGINE_TOKEN: engineToken, CURATOR_PORT: String(curatorPort),
    OAUTH_OWNER_PASSWORD: password, OAUTH_ISSUER_URL: `http://localhost:${curatorPort}`,
  });
  await until(60, () => curator.text.includes('HTTP listening'));
  const curatorToken = mint('curator', ['--name', 'check', '--scope', 'curate:read'], curatorDb);
  check('Curator starts, and its token command makes a token it accepts', await openSession(curatorPort, curatorToken) === 200, tail(curator));
  check('Curator reaches Engine', !/invalid_token|engine unreachable|ECONNREFUSED/.test(curator.text), tail(curator));

  const embedded = await until(300, () => /Embedded (\d+) items \(\d+ unchanged, (\d+) failed\)/.exec(engine.text));
  check('the search model reads every note', embedded !== null && Number(embedded[1]) > 100 && embedded[2] === '0', tail(engine));
} catch (error) {
  check('the check ran to its end', false, error.message);
} finally {
  await Promise.all(running.map(child => new Promise(done => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    const kill = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.once('exit', () => { clearTimeout(kill); done(); });
    child.kill('SIGTERM');
  })));
  rmSync(scratch, { recursive: true, force: true });
}
console.log(failed ? 'This download does not work.' : 'This download works.');
process.exit(failed ? 1 : 0);
