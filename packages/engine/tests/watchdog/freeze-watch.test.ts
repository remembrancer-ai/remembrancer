/** #1100: a crash was noticed by the service manager, and a freeze by nobody. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type Database from 'better-sqlite3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { registerVaultDoctor } from '../../src/mcp/tools/vault-doctor.js';
import { reportLastFreeze } from '../../src/watchdog/freeze-watch.js';

let dir: string;
let record: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'freeze-watch-')); record = join(dir, 'frozen.json'); });
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

/** Half a second without a sign of life counts as frozen here. */
function run(how: string, ms = 0, options: { args?: string[]; env?: Record<string, string>; begun?: (pid: number) => void } = {}) {
  return new Promise<{ code: number | null; signal: string | null; out: string }>((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', ...(options.args ?? []), resolve('tests/fixtures/freezing-engine.ts'), how, record, String(ms)], { env: { ...process.env, ...options.env } });
    let out = '';
    const heard = (data: Buffer): void => { if (!out.includes('begins') && String(data).includes('begins')) options.begun?.(child.pid!); out += data; };
    child.stdout.on('data', heard);
    child.stderr.on('data', heard);
    child.on('close', (code, signal) => done({ code, signal, out }));
  });
}

describe('the freeze watch', () => {
  it('ends a process that shows no sign of life, and says where it was', async () => {
    const { signal, out } = await run('forever');
    expect(signal).toBe('SIGKILL');
    expect(out).toContain('Engine shows no sign of life');
    expect(out).toContain('countForever');
    const kept = JSON.parse(readFileSync(record, 'utf8'));
    expect(kept).toMatchObject({ at: expect.any(String), where: expect.stringMatching(/^countForever \S*freezing-engine\.ts:\d+ < /) });
  }, 20_000);

  it('leaves work alone that is short, that goes on node by node, or that waits', async () => {
    for (const [how, ms] of [['busy', 100], ['node-by-node', 2_000], ['idle', 2_000]] as const) {
      expect(await run(how, ms), how).toMatchObject({ code: 0, out: expect.stringContaining('answers again') });
    }
    expect(existsSync(record)).toBe(false);
  }, 30_000);

  it.skipIf(process.platform === 'win32')('doesn\'t take a computer that slept for a freeze', async () => {
    const { code } = await run('idle', 2_500, { begun: (pid) => { process.kill(pid, 'SIGSTOP'); setTimeout(() => process.kill(pid, 'SIGCONT'), 1_500); } });
    expect(code).toBe(0);
  }, 20_000);

  it('is off with FREEZE_WATCH=off, and under a debugger', async () => {
    expect(await run('busy', 2_000, { env: { FREEZE_WATCH: 'off' } })).toMatchObject({ code: 0 });
    expect(await run('busy', 2_000, { args: ['--inspect=127.0.0.1:0'] })).toMatchObject({ code: 0 });
  }, 30_000);
});

describe('the start after a freeze', () => {
  let db: Database.Database;
  beforeEach(() => { db = createTestDb(); });
  afterEach(() => db.close());
  const rows = () => db.prepare(`SELECT timestamp, details FROM edits_log WHERE event_type = 'engine-frozen'`).all() as Array<{ timestamp: number; details: string }>;
  const doctor = async () => {
    let check!: (args: object) => Promise<{ content: Array<{ text: string }> }>;
    registerVaultDoctor({ tool: (_n: string, _d: string, _s: unknown, handler: typeof check) => { check = handler; } } as unknown as McpServer, db);
    return JSON.parse((await check({})).content[0]!.text).data.invariants.find((one: { name: string }) => one.name === 'engine_froze');
  };

  it('puts it in the log once, and the health check says so for a week', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await doctor()).toMatchObject({ ok: true, count: 0 });
    const at = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(record, JSON.stringify({ at, minutes: 10, where: 'joinAll duplicates/find.js:12' }));

    reportLastFreeze(db, record);
    reportLastFreeze(db, record);
    expect(rows()).toEqual([{ timestamp: Date.parse(at), details: JSON.stringify({ minutes: 10, where: 'joinAll duplicates/find.js:12' }) }]);
    expect(warn.mock.calls.join()).toContain('joinAll duplicates/find.js:12');
    expect(existsSync(record)).toBe(false);
    expect(await doctor()).toMatchObject({ ok: false, count: 1, detail: expect.stringContaining('joinAll duplicates/find.js:12') });

    db.prepare(`UPDATE edits_log SET timestamp = ?`).run(Date.now() - 8 * 86_400_000);
    expect(await doctor()).toMatchObject({ ok: true, count: 0 });
  });

  it('goes on when the record can\'t be read', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeFileSync(record, '{"at": "20');
    reportLastFreeze(db, record);
    expect(rows()).toEqual([]);
    expect(existsSync(record)).toBe(false);
  });
});
