import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeveloperFile, nativeTarget, newestNode } from './make-bundle.mjs';

test('source maps and type declarations are left out; code, data and licences stay', () => {
  for (const path of ['dist/index.js.map', 'dist/index.d.ts', 'lib/a.d.mts', 'lib/a.d.cts']) assert.equal(isDeveloperFile(path), true, path);
  for (const path of ['dist/index.js', 'LICENSE', 'data/map.json', 'dist/app/index.html', 'src/ads.ts']) assert.equal(isDeveloperFile(path), false, path);
});

test('a native file is told apart by what it runs on', () => {
  const elf = machine => { const head = Buffer.alloc(20); head.writeUInt32BE(0x7f454c46, 0); head.writeUInt16LE(machine, 18); return head; };
  const macho = cpu => { const head = Buffer.alloc(20); head.writeUInt32LE(0xfeedfacf, 0); head.writeUInt32LE(cpu, 4); return head; };
  assert.equal(nativeTarget(elf(62)), 'linux-x64');
  assert.equal(nativeTarget(elf(183)), 'other');
  assert.equal(nativeTarget(macho(0x0100000c)), 'darwin-arm64');
  assert.equal(nativeTarget(macho(0x01000007)), 'other');
  assert.equal(nativeTarget(Buffer.from('MZ' + '\0'.repeat(18))), 'other');
  assert.equal(nativeTarget(Buffer.from('#!/usr/bin/env node\n')), null);
  assert.equal(nativeTarget(Buffer.from('short')), null);
});

test('a download takes the newest Node.js of its major version, by number and not by order', () => {
  const releases = ['v26.15.1', 'v24.9.0', 'v24.24.0', 'v24.22.3', 'v24.24.1'].map(version => ({ version }));
  assert.equal(newestNode(releases, '24'), 'v24.24.1');
  assert.equal(newestNode(releases, '22'), null);
});
