import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fillScript } from './make-release.mjs';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(join(SCRIPTS, 'get-remembrancer.sh'), 'utf8');
const scratch = mkdtempSync(join(tmpdir(), 'get-remembrancer-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

function executable(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
}

/**
 * A computer with nothing installed, and a release to install on it: a small archive whose
 * launcher prints its arguments. `uname`, `id` and `systemctl` say what the test wants.
 */
function computer({ system = 'Linux', machine = 'x86_64', version = '1.2.3', node = 'exit 0', uid = 1000, systemd = 'running', translated = 0, launcher = null } = {}) {
  const root = mkdtempSync(join(scratch, 'computer '));
  const [home, bin, release] = ['home folder', 'bin', 'release'].map(name => join(root, name));
  for (const folder of [home, bin, release]) mkdirSync(folder);
  executable(join(bin, 'uname'), `case "$1" in -m) echo ${machine} ;; *) echo ${system} ;; esac`);
  executable(join(bin, 'id'), `echo ${uid}`);
  executable(join(bin, 'systemctl'), `echo ${systemd}`);
  executable(join(bin, 'sysctl'), `echo ${translated}`);

  const sums = {};
  for (const target of ['linux-x64', 'darwin-arm64']) {
    const name = `remembrancer-${version}-${target}`;
    executable(join(root, name, 'remembrancer'), launcher ?? `echo "installer for ${target}:"; for argument; do echo "[$argument]"; done; exit 7`);
    executable(join(root, name, 'runtime', 'node'), node);
    writeFileSync(join(root, name, 'bundle.json'), `${JSON.stringify({ version, target }, null, 2)}\n`);
    const archive = join(release, `${name}.tar.gz`);
    execFileSync('tar', ['-czf', archive, '-C', root, name]);
    sums[target] = createHash('sha256').update(readFileSync(archive)).digest('hex');
  }
  const script = fillScript(SOURCE, {
    VERSION: version, DOWNLOADS: 'https://example.invalid/releases', SHA256_LINUX_X64: sums['linux-x64'], SHA256_DARWIN_ARM64: sums['darwin-arm64'],
  });
  const env = { PATH: `${bin}:/usr/bin:/bin:/usr/sbin`, HOME: home, REMEMBRANCER_DOWNLOADS: `file://${release.replaceAll(' ', '%20')}` };
  /** As `curl … | sh -s -- <args>` runs it. */
  const run = (args = [], { text = script, extra = {} } = {}) => spawnSync('/bin/sh', ['-s', '--', ...args], { input: text, encoding: 'utf8', env: { ...env, ...extra } });
  const app = join(home, '.remembrancer', 'app');
  return { home, release, script, env, run, app };
}

test('it unpacks the download for this computer and hands its options to the installer', () => {
  for (const [system, machine, target] of [['Linux', 'x86_64', 'linux-x64'], ['Darwin', 'arm64', 'darwin-arm64']]) {
    const { run, app, home } = computer({ system, machine });
    const result = run(['--answers', 'my answers.json', '--yes']);
    assert.equal(result.stdout, `installer for ${target}:\n[--answers]\n[my answers.json]\n[--yes]\n`, result.stderr);
    assert.equal(result.status, 7, 'the installer\'s exit status is the script\'s');
    assert.deepEqual(readdirSync(join(home, '.remembrancer')), ['app'], 'only the program is left');
    assert.ok(existsSync(join(app, 'bundle.json')));
  }
});

// Python's pty module is the one way both Linux and macOS have to give a command a terminal.
const python = spawnSync('python3', ['-c', 'import pty']).status === 0;
test('piped into sh at a terminal, the installer can still ask questions there', { skip: !python && 'python3 is not here' }, () => {
  const { home, script, env } = computer({ launcher: 'if [ -t 0 ]; then printf "name? "; read name; echo "hello $name"; else echo "no terminal"; fi' });
  const file = join(home, 'get-remembrancer.sh');
  writeFileSync(file, script);
  const result = spawnSync('python3', ['-c', `
import os, pty, sys
child, terminal = pty.fork()
if child == 0:
    os.execv('/bin/sh', ['sh', '-c', 'cat "$1" | sh', 'sh', sys.argv[1]])
seen = b''
while True:
    try:
        part = os.read(terminal, 1024)
    except OSError:
        break
    if not part:
        break
    seen += part
    if seen.endswith(b'name? '):
        os.write(terminal, b'Ada\\n')
os.waitpid(child, 0)
sys.stdout.write(seen.decode())
`, file], { encoding: 'utf8', env, timeout: 20_000 });
  assert.match(result.stdout, /hello Ada/, result.stderr);
});

test('a Mac shell running under Rosetta still gets the Apple Silicon download', () => {
  const result = computer({ system: 'Darwin', machine: 'x86_64', translated: 1 }).run();
  assert.match(result.stdout, /installer for darwin-arm64/);
});

test('a computer without a download is told why, before anything is downloaded', () => {
  const cases = [
    [{ system: 'Darwin', machine: 'x86_64' }, /needs an Apple Silicon Mac/],
    [{ system: 'Linux', machine: 'aarch64' }, /none yet for this one \(aarch64\)/],
    [{ system: 'FreeBSD', machine: 'amd64' }, /this is FreeBSD/],
    [{ systemd: 'offline' }, /not running systemd/],
  ];
  for (const [options, message] of cases) {
    const { run, home } = computer(options);
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(readdirSync(home), []);
  }
});

test('it refuses sudo, which would leave the files with root', () => {
  const { run, home } = computer({ uid: 0 });
  assert.match(run([], { extra: { SUDO_USER: 'someone' } }).stderr, /run this without sudo/);
  assert.deepEqual(readdirSync(home), []);
});

test('a damaged, missing or unusable download leaves nothing behind', () => {
  const damaged = computer();
  writeFileSync(join(damaged.release, 'remembrancer-1.2.3-linux-x64.tar.gz'), 'not the archive');
  const missing = computer();
  rmSync(join(missing.release, 'remembrancer-1.2.3-linux-x64.tar.gz'));
  const cases = [
    [damaged, /does not match its published SHA-256/],
    [missing, /could not download/],
    [computer({ node: 'exit 127' }), /does not start here.*glibc/],
  ];
  for (const [{ run, home }, message] of cases) {
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, '');
    assert.deepEqual(readdirSync(join(home, '.remembrancer')), []);
  }
});

test('running it again starts the same version again, without a download', () => {
  const { run, release } = computer();
  run();
  rmSync(release, { recursive: true });
  const again = run(['status']);
  assert.equal(again.stdout, 'installer for linux-x64:\n[status]\n', again.stderr);
  assert.equal(again.stderr, '');
});

/** A computer whose installed version says it is 1.0.0. */
function withOlderVersion() {
  const pc = computer({ launcher: 'echo "$(basename "$(dirname "$0")"):"; for argument; do echo "[$argument]"; done; exit 7' });
  pc.run();
  const versionIn = folder => JSON.parse(readFileSync(join(pc.home, '.remembrancer', folder, 'bundle.json'), 'utf8')).version;
  writeFileSync(join(pc.app, 'bundle.json'), readFileSync(join(pc.app, 'bundle.json'), 'utf8').replace('1.2.3', '1.0.0'));
  return { ...pc, versionIn };
}

test('it puts this version beside another one and starts its update, which decides', () => {
  const { run, release, versionIn } = withOlderVersion();
  const result = run(['--data-dir', 'my data', '--yes']);
  assert.equal(result.stdout, 'next:\n[update]\n[--data-dir]\n[my data]\n[--yes]\n', result.stderr);
  assert.equal(result.status, 7);
  assert.equal(versionIn('app'), '1.0.0');
  assert.equal(versionIn('next'), '1.2.3');
  // Again, as after answering no: what is there already is not downloaded again.
  rmSync(release, { recursive: true });
  assert.equal(run().stdout, 'next:\n[update]\n');
});

test('it replaces a version left beside the installed one by an earlier update', () => {
  const { run, home, versionIn } = withOlderVersion();
  const next = join(home, '.remembrancer', 'next');
  executable(join(next, 'remembrancer'), 'echo old');
  writeFileSync(join(next, 'bundle.json'), '{\n  "version": "1.1.0"\n}\n');
  assert.equal(run().stdout, 'next:\n[update]\n');
  assert.equal(versionIn('next'), '1.2.3');
});

test('it never deletes a folder of someone\'s own that is where the download goes', () => {
  const { run, home } = withOlderVersion();
  const data = join(home, '.remembrancer', 'next', 'data');
  mkdirSync(data, { recursive: true });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /next is in the way/);
  assert.ok(existsSync(data));
});

test('an update cut off between moving one version away and the other one in is put right first', () => {
  for (const older of ['replaced', 'returning']) {
    const { run, app, home, versionIn } = withOlderVersion();
    renameSync(app, join(home, '.remembrancer', older));
    assert.equal(run().stdout, 'next:\n[update]\n');
    assert.equal(versionIn('app'), '1.0.0');
  }
});

test('an update to this very version that was cut off is finished, not taken for an install', () => {
  for (const folder of ['replaced', 'returning', 'discarded']) {
    const { run, home, release } = computer();
    run();
    rmSync(release, { recursive: true });
    mkdirSync(join(home, '.remembrancer', folder));
    assert.equal(run(['--yes']).stdout, 'installer for linux-x64:\n[update]\n[--yes]\n');
  }
});

test('a copy of the script that was cut off anywhere does nothing', () => {
  const { run, home, script } = computer();
  const lines = script.split('\n');
  for (let count = 0; count < lines.length - 2; count++) {
    run([], { text: lines.slice(0, count).join('\n') });
    assert.deepEqual(readdirSync(home), [], `cut off after line ${count}`);
  }
  // The start of the last line, `main "$@"`.
  run([], { text: script.trimEnd().slice(0, -'in "$@"'.length) });
  assert.deepEqual(readdirSync(home), []);
});

// The bash macOS has as sh takes the first byte of a character such as … for a letter, so in
// "$version…" it looks for another variable. No shell on Linux does.
test('no variable in a script a Mac runs is directly followed by a character that is not ASCII', () => {
  for (const script of ['get-remembrancer.sh', 'check-install.sh', '../install.sh']) {
    const found = readFileSync(join(SCRIPTS, script), 'utf8').match(/\$\w+[^\x00-\x7f].*/g);
    assert.equal(found, null, `${script}: write \${name} there`);
  }
});

test('the source itself does not run, and a release fills in every value', () => {
  const { run, script } = computer();
  assert.match(run([], { text: SOURCE }).stderr, /this is the source of the script/);
  assert.doesNotMatch(script, /'@[A-Z0-9_]+@'/);
  assert.throws(() => fillScript(SOURCE, { VERSION: '1.2.3' }), /DOWNLOADS has no usable value/);
  assert.throws(() => fillScript("version='@VERSION@'", { VERSION: "1'; rm" }), /VERSION has no usable value/);
});
