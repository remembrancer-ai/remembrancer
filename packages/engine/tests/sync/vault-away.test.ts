/**
 * #1085: a folder the Engine can't read, and a vault that isn't there, were taken for deleted.
 * Every node in them ended, with the memories drawn from it and nothing to undo, and came back
 * later under a new id. The start, the sweep and the watcher each did it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { setExcludeDirs } from '../../src/indexer/ignore.js';
import { fullIndex } from '../../src/indexer/indexer.js';
import { registerEmbedAttachment } from '../../src/mcp/tools/embed-attachment.js';
import { registerVaultDoctor } from '../../src/mcp/tools/vault-doctor.js';
import { executeDeletion } from '../../src/pipeline/delete.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { setSettingsChangeHook } from '../../src/settings/hook.js';
import { IndexMutex } from '../../src/sync/mutex.js';
import { startReconciler } from '../../src/sync/reconciler.js';
import { fileIsGone, readVaultFiles, vaultAway, VaultAwayError } from '../../src/sync/vault-files.js';
import { startWatcher, type VaultWatcher } from '../../src/sync/watcher.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { createOperation, finalizeOperation } from '../../src/undo/operation.js';
import { restoreMany } from '../../src/undo/restore.js';

/** The superuser reads every folder, whatever its permissions. */
const READS_EVERYTHING = process.getuid?.() === 0;

let base: string;
let vault: string;
let db: Database.Database;
let watcher: VaultWatcher | undefined;

const FILES = ['Garden.md', 'Notes/Beds.md', 'Notes/Tools.md', 'Notes/Old/Shed.md'];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'vault-away-'));
  vault = join(base, 'vault');
  mkdirSync(join(vault, 'Notes', 'Old'), { recursive: true });
  mkdirSync(join(vault, '.obsidian'));
  for (const file of FILES) writeFileSync(join(vault, file), `About ${file}\n`);
  db = createTestDb();
  fullIndex(vault, db);
  for (const { id } of db.prepare('SELECT id FROM nodes').all() as Array<{ id: string }>) {
    db.prepare(`INSERT INTO memories (source, scope, content, created_at, updated_at, valid_at, evidence_kind, evidence_node_id)
      VALUES ('curator', 'global', 'A fact', '2026-12-01', '2026-12-01', '2026-12-01', 'node', ?)`).run(id);
  }
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  await watcher?.close();
  watcher = undefined;
  setExcludeDirs([]);
  setSettingsChangeHook(null);
  vi.restoreAllMocks();
  if (existsSync(join(vault, 'Notes'))) chmodSync(join(vault, 'Notes'), 0o755);
  db.close();
  rmSync(base, { recursive: true, force: true });
});

const nodes = () => db.prepare('SELECT file_path, id FROM nodes ORDER BY file_path').all();
const paths = () => (nodes() as Array<{ file_path: string }>).map(node => node.file_path);
const liveMemories = () => (db.prepare('SELECT COUNT(*) AS n FROM memories WHERE expired_at IS NULL').get() as { n: number }).n;
const logged = () => vi.mocked(console.error).mock.calls.map(call => String(call[0])).join('\n');
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

async function sweep(): Promise<void> {
  const reconciler = startReconciler(vault, db, new IndexMutex(), new WriteLockManager(), undefined, undefined, { initialDelayMs: 1, intervalMs: 60_000 });
  await wait(100);
  reconciler.stop();
}
const lastRow = (type: string) => JSON.parse((db.prepare('SELECT details FROM edits_log WHERE event_type = ? ORDER BY id DESC LIMIT 1').get(type) as { details: string }).details);

const AWAY: Array<[string, () => void]> = [
  ['is not there', () => renameSync(vault, `${vault}-elsewhere`)],
  ['is an empty folder, as an unmounted disk leaves it', () => { renameSync(vault, `${vault}-elsewhere`); mkdirSync(vault); }],
  ['holds only what the Engine puts there itself', () => { renameSync(vault, `${vault}-elsewhere`); mkdirSync(join(vault, '.vault-engine', 'reports'), { recursive: true }); mkdirSync(join(vault, '.schemas')); }],
];
const bringBack = () => { rmSync(vault, { recursive: true, force: true }); renameSync(`${vault}-elsewhere`, vault); };

describe.skipIf(READS_EVERYTHING)('a folder that can\'t be read', () => {
  it.each([['the start', async () => { fullIndex(vault, db); }], ['the sweep', sweep]])('keeps its nodes and memories at %s, while a file that is gone elsewhere still ends its node', async (_, look) => {
    const before = nodes();
    chmodSync(join(vault, 'Notes'), 0);
    unlinkSync(join(vault, 'Garden.md'));
    writeFileSync(join(vault, 'Seeds.md'), 'New\n');
    await look();

    expect(paths()).toEqual(['Notes/Beds.md', 'Notes/Old/Shed.md', 'Notes/Tools.md', 'Seeds.md']);
    expect(liveMemories()).toBe(3);
    expect(logged()).toContain('1 folder could not be read (Notes). 3 nodes in there kept as they were.');

    // Back again: the same nodes, and a file deleted in the meantime ends now.
    chmodSync(join(vault, 'Notes'), 0o755);
    unlinkSync(join(vault, 'Notes', 'Tools.md'));
    await look();
    expect(paths()).toEqual(['Notes/Beds.md', 'Notes/Old/Shed.md', 'Seeds.md']);
    for (const node of nodes().slice(0, 2)) expect(before).toContainEqual(node);
    expect(liveMemories()).toBe(2);
  });

  it('is named in the sweep\'s record and the health check', async () => {
    const doctor = async () => {
      let run!: (args: object) => Promise<{ content: Array<{ text: string }> }>;
      registerVaultDoctor({ tool: (_n: string, _d: string, _s: unknown, handler: typeof run) => { run = handler; } } as unknown as McpServer, db, vault);
      const { data } = JSON.parse((await run({})).content[0]!.text);
      return data.invariants.find((check: { name: string }) => check.name === 'vault_folders_not_readable');
    };
    expect(await doctor()).toMatchObject({ ok: true, count: 0 });
    chmodSync(join(vault, 'Notes', 'Old'), 0);
    await sweep();
    expect(lastRow('reconciler-sweep')).toMatchObject({ deleted: 0, unreadable_folders: [join('Notes', 'Old')], kept: 1 });
    const found = await doctor();
    expect(found).toMatchObject({ ok: false, count: 1 });
    expect(found.detail).toContain(`${join('Notes', 'Old')} (1 node)`);
    chmodSync(join(vault, 'Notes', 'Old'), 0o755);
  });

  it('doesn\'t keep nodes that are left out of the vault, nor is it reported', () => {
    setExcludeDirs(['Notes']);
    chmodSync(join(vault, 'Notes'), 0);
    fullIndex(vault, db);
    expect(paths()).toEqual(['Garden.md']);
    expect(logged()).toBe('');
  });

  it('isn\'t read as a move when a copy of its files appears elsewhere', () => {
    const before = nodes();
    writeFileSync(join(vault, 'Beds copy.md'), 'About Notes/Beds.md\n');
    chmodSync(join(vault, 'Notes'), 0);
    fullIndex(vault, db);
    expect(nodes()).toEqual(expect.arrayContaining(before));
    expect(nodes()).toHaveLength(5);
  });
});

describe('a vault that isn\'t there', () => {
  it.each(AWAY)('keeps every node and memory when it %s', async (_, goAway) => {
    const before = nodes();
    goAway();
    expect(fullIndex(vault, db)).toMatchObject({ deleted: 0, kept: 4 });
    await sweep();
    expect(nodes()).toEqual(before);
    expect(liveMemories()).toBe(4);
    expect(lastRow('reconciler-error')).toMatchObject({ step: 'sweep', error: expect.stringContaining(vault) });

    bringBack();
    await sweep();
    expect(nodes()).toEqual(before);
  });

  it.each(AWAY)('gets no new file when it %s', async (_, goAway) => {
    const id = (db.prepare(`SELECT id FROM nodes WHERE file_path = 'Garden.md'`).get() as { id: string }).id;
    const operation_id = createOperation(db, { source_tool: 'delete-node', description: 'delete' });
    executeDeletion(db, new WriteLockManager(), vault, { source: 'tool', node_id: id, file_path: 'Garden.md', unlink_file: true }, { operation_id });
    finalizeOperation(db, operation_id);
    goAway();
    const holds = () => (existsSync(vault) ? readdirSync(vault).sort() : null);
    const before = holds();

    expect(() => executeMutation(db, new WriteLockManager(), vault, { source: 'tool', node_id: null, file_path: 'Inbox/New.md', title: 'New', types: [], fields: {}, body: 'x' })).toThrow(VaultAwayError);
    expect(() => restoreMany(db, new WriteLockManager(), vault, { operation_ids: [operation_id] })).toThrow(VaultAwayError);
    let attach!: (args: object) => Promise<{ content: Array<{ text: string }> }>;
    registerEmbedAttachment({ tool: (_n: string, _d: string, _s: unknown, handler: typeof attach) => { attach = handler; } } as unknown as McpServer, db, vault, 'Files');
    const answer = JSON.parse((await attach({ filename: 'a.png', mime: 'image/png', data_base64: 'iVBORw0K' })).content[0]!.text);
    expect(answer).toMatchObject({ ok: false, error: { message: expect.stringContaining('Nothing was written') } });

    expect(holds()).toEqual(before);
    expect(nodes()).toHaveLength(3);
  });

  it('is told from a new vault, and from one whose database is inside it', () => {
    const empty = join(base, 'new');
    mkdirSync(empty);
    const none = createTestDb();
    expect(vaultAway(none, empty)).toBeNull();
    none.close();

    mkdirSync(join(empty, '.vault-engine'));
    const inside = new Database(join(empty, '.vault-engine', 'vault.db'));
    inside.exec('CREATE TABLE nodes (id TEXT)');
    inside.prepare('INSERT INTO nodes VALUES (?)').run('n1');
    expect(vaultAway(inside, empty)).toBeNull();
    inside.close();
  });

  it.each([['beside it', 'engine.db'], ['inside it, as an install has it', 'vault/.vault-engine/vault.db']])('keeps the Engine from starting, and says what to do, with the database %s', (_, database) => {
    const dbPath = join(base, database);
    const start = () => spawnSync(process.execPath, ['--import', 'tsx', resolve('src/index.ts'), dbPath, '--normalize'], {
      cwd: process.cwd(), env: { ...process.env, VAULT_PATH: vault, DOTENV_CONFIG_QUIET: 'true' }, encoding: 'utf8', timeout: 120_000,
    });
    const first = start();
    expect(first.status, first.stderr + first.stdout).toBe(0);
    renameSync(vault, `${vault}-elsewhere`);

    const refused = start();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`The vault folder ${vault} isn't there`);
    expect(refused.stderr).toContain('connect it');
    expect(existsSync(vault)).toBe(false);

    bringBack();
    expect(start().status).toBe(0);
    const opened = new Database(dbPath, { readonly: true });
    expect(opened.prepare(`SELECT COUNT(*) AS n FROM edits_log WHERE event_type = 'file-deleted'`).get()).toEqual({ n: 0 });
    opened.close();
  }, 60_000);
});

describe('the watcher', () => {
  const settingsEvents: string[] = [];
  beforeEach(async () => {
    settingsEvents.length = 0;
    setSettingsChangeHook((path, kind) => { settingsEvents.push(`${kind} ${path}`); });
    watcher = startWatcher(vault, db, new IndexMutex(), new WriteLockManager(), undefined, undefined, undefined, { debounceMs: 20, maxWaitMs: 50, renameGraceMs: 100 });
    await watcher.waitUntilReady();
  });
  const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) await wait(50); };

  it.each(AWAY)('keeps every node when the vault %s, and writes no setting back', async (_, goAway) => {
    const before = nodes();
    goAway();
    await until(() => logged().includes('kept'));
    expect(logged()).toMatch(/\[watcher\] 4 nodes kept/);
    expect(nodes()).toEqual(before);
    expect(settingsEvents).toEqual([]);
  }, 15_000);

  it.skipIf(READS_EVERYTHING)('keeps the nodes of a folder that can\'t be read', async () => {
    const before = nodes();
    chmodSync(join(vault, 'Notes'), 0);
    await until(() => logged().includes('kept'));
    expect(nodes()).toEqual(before);
    expect(liveMemories()).toBe(4);
  }, 15_000);

  it.skipIf(READS_EVERYTHING)('starts while a folder can\'t be read, says so once, and still sees the others', async () => {
    await watcher!.close();
    chmodSync(join(vault, 'Notes', 'Old'), 0);
    try {
      watcher = startWatcher(vault, db, new IndexMutex(), new WriteLockManager(), undefined, undefined, undefined, { debounceMs: 20, maxWaitMs: 50, renameGraceMs: 100 });
      await watcher.waitUntilReady();
      writeFileSync(join(vault, 'Notes', 'New.md'), 'Typed now\n');
      await until(() => paths().includes('Notes/New.md'));
      expect(paths()).toEqual([...FILES, 'Notes/New.md'].sort());
      expect(logged().match(/\[watcher\] Changes here are read by the sweep/g)).toHaveLength(1);
      expect(logged()).toContain(join(vault, 'Notes', 'Old'));
    } finally {
      chmodSync(join(vault, 'Notes', 'Old'), 0o755);
    }
  }, 15_000);

  it('still ends the nodes of files that are gone, one or a whole folder', async () => {
    unlinkSync(join(vault, 'Garden.md'));
    renameSync(join(vault, 'Notes'), join(base, 'Notes'));
    await until(() => nodes().length === 0);
    expect(paths()).toEqual([]);
    expect(liveMemories()).toBe(0);
  }, 15_000);
});

it('tells a file that is gone from one it can\'t reach', () => {
  expect(fileIsGone(db, vault, 'Garden.md')).toBe(false);
  expect(fileIsGone(db, vault, 'Nothing.md')).toBe(true);
  expect(fileIsGone(db, vault, 'Garden.md/Under.md')).toBe(true);
  if (!READS_EVERYTHING) {
    chmodSync(join(vault, 'Notes'), 0);
    expect(fileIsGone(db, vault, 'Notes/Beds.md')).toBe(false);
    expect(readVaultFiles(vault)).toEqual({ files: new Set(['Garden.md']), unreadable: ['Notes'] });
  }
});
