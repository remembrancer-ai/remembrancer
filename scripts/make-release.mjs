#!/usr/bin/env node
// Makes every file of a release, ready to attach to it:
//
//   node scripts/make-release.mjs <empty-output-dir> [--no-build]
//
//   remembrancer-<version>-<target>.tar.gz   the download for each system (make-bundle.mjs)
//   ….tar.gz.sha256                          its SHA-256
//   get-remembrancer.sh                      the one-line install command's script, holding this
//                                            release's version, address and SHA-256s
//
// The version is the root package.json's, and the release's tag is v<version>. The release
// workflow (.github/workflows/release.yml) runs this and tries the result.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS } from './make-bundle.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASES = 'https://github.com/remembrancer-ai/remembrancer/releases';

/** get-remembrancer.sh for one release: each @NAME@ in the source gets its value. */
export function fillScript(source, values) {
  const filled = source.replace(/'@([A-Z0-9_]+)@'/g, (_, name) => {
    const value = values[name];
    // The values go between single quotes in a shell script.
    if (!/^[\w.:/+-]+$/.test(value ?? '')) throw new Error(`${name} has no usable value: ${value}`);
    return `'${value}'`;
  });
  for (const name of Object.keys(values)) {
    if (!source.includes(`'@${name}@'`)) throw new Error(`the script has no place for ${name}`);
  }
  return filled;
}

function main(argv) {
  const build = !argv.includes('--no-build');
  const [folder, ...rest] = argv.filter(argument => argument !== '--no-build');
  if (!folder || folder.startsWith('-') || rest.length > 0) throw new Error('name one output folder');
  const output = resolve(folder);
  // Everything in the folder is attached to the release.
  if (existsSync(output) && readdirSync(output).length > 0) throw new Error(`${output} is not empty`);
  mkdirSync(output, { recursive: true });

  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const values = { VERSION: version, DOWNLOADS: `${RELEASES}/download/v${version}` };
  Object.keys(TARGETS).forEach((target, index) => {
    // One build serves every target.
    const options = build && index === 0 ? [] : ['--no-build'];
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'make-bundle.mjs'), output, '--target', target, ...options], { stdio: 'inherit' });
    const sum = readFileSync(join(output, `remembrancer-${version}-${target}.tar.gz.sha256`), 'utf8').split(/\s+/)[0];
    values[`SHA256_${target.toUpperCase().replace('-', '_')}`] = sum;
  });
  const script = join(output, 'get-remembrancer.sh');
  writeFileSync(script, fillScript(readFileSync(join(ROOT, 'scripts', 'get-remembrancer.sh'), 'utf8'), values), { mode: 0o755 });
  console.log(script);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`make-release: ${error.message}`);
    process.exit(1);
  }
}
