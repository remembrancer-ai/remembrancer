// Real Engine and Curator MCP boundaries for the nightly memory check (memory plan step 4): what the
// Engine hands out reaches the model, and the model's answer comes back as a change that can be undone.
// Disposable storage, a synthetic provider and an embedder that knows a few words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createTestDb } from '../packages/engine/tests/helpers/db.js';
import { createTempVault } from '../packages/engine/tests/helpers/vault.js';
import { executeMutation } from '../packages/engine/src/pipeline/execute.js';
import { WriteLockManager } from '../packages/engine/src/sync/write-lock.js';
import { registerGetNode } from '../packages/engine/src/mcp/tools/get-node.js';
import { registerMemoriesTools } from '../packages/engine/src/mcp/tools/memories.js';
import { registerQueryNodes } from '../packages/engine/src/mcp/tools/query-nodes.js';
import { nightlyCheckRuns } from '../packages/engine/src/memories/attention.js';
import { MemoryService } from '../packages/engine/src/memories/service.js';
import type { Embedder } from '../packages/engine/src/search/embedder.js';
import { setStoredSettings } from '../packages/engine/src/settings/store.js';
import { BackgroundBuilds } from '../packages/curator/src/background-builds.js';
import { DailyBudget, createRunBudget, dailyBudgetPolicy } from '../packages/curator/src/budget.js';
import type { Config } from '../packages/curator/src/config.js';
import type { CoreDeps } from '../packages/curator/src/core.js';
import { runMigrations } from '../packages/curator/src/db/migrate.js';
import { recentCheckRuns } from '../packages/curator/src/db/memory-check.js';
import { Engine } from '../packages/curator/src/engine.js';
import { ActionRecorder } from '../packages/curator/src/journal/recorder.js';
import type { LlmClient, StructuredCallRequest } from '../packages/curator/src/llm/types.js';
import { MemoryNight } from '../packages/curator/src/memory-check/night.js';
import { applyMemoryCheck, startMemoryCheck, undoMemoryCheck, viewMemoryCheck } from '../packages/curator/src/memory-check/run.js';
import { CurationQueue } from '../packages/curator/src/queue.js';

const WORDS = ['pilot', 'renewal', 'travel', 'agenda'];
const vector = (text: string): Float32Array => {
  const v = new Float32Array(256);
  WORDS.forEach((word, i) => { if (text.toLowerCase().includes(word)) v[i] = 1; });
  v[50 + [...text].reduce((sum, c, i) => (sum + c.charCodeAt(0) * (i + 1)) % 200, 0)] = 0.4;
  return v;
};
const embedder: Embedder = { isReady: () => true, embedQuery: async text => vector(text), embedDocument: async text => [vector(text)] };

type Say = (request: StructuredCallRequest) => unknown;

function fixture(says: Record<string, Say>) {
  const db = createTestDb(), vault = createTempVault(), writeLock = new WriteLockManager();
  setStoredSettings(db, 'curator', { tz: 'UTC', memoryCheckEnabled: true });
  for (const kind of ['person', 'meeting']) db.prepare("INSERT INTO schemas(name,display_name,field_claims) VALUES (?,?,'[]')").run(kind, kind);
  const write = (title: string, day: string, body: string) => executeMutation(db, writeLock, vault.vaultPath,
    { source: 'tool', node_id: null, file_path: `Meetings/${title}.md`, title, types: ['meeting'], fields: { date: day }, body }).node_id;
  const service = new MemoryService(db, { embedder });
  const remember = async (content: string, from: string, extra: Record<string, unknown> = {}): Promise<number> => {
    const { result } = await service.create({ source: 'curator', scope: 'vault', content,
      evidence: { kind: 'note', node_id: from, hash: db.prepare('SELECT content_hash FROM nodes WHERE id=?').pluck().get(from) as string }, ...extra });
    assert.equal(result.ok, true, JSON.stringify(result));
    return (result as { ok: true; data: { id: number } }).data.id;
  };
  const config = { model: 'claude-haiku-5-5', modelProviders: { 'claude-haiku-5-5': 'anthropic' }, memoryCheckEnabled: true, memoryDailyBudgetCents: 30, dailyBudgetCents: 100, runDailyBudgetCents: 500,
    memorySweepEnabled: true, memorySweepTypes: ['meeting'], memorySweepPaths: [], memorySweepCap: 10, memorySweepNoteCap: 3, memorySweepMaxTokens: 4000, memorySweepExtractionCap: 50,
    bodyCharCap: null, curatorTz: 'UTC', vault: { ownerNote: 'Avery Stone', dateField: 'date' } } as unknown as Config;
  const engine = new Engine(config, () => {
    const server = new McpServer({ name: 'engine-fixture', version: '1' });
    registerGetNode(server, db); registerMemoriesTools(server, service, {}); registerQueryNodes(server, db);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'curator-engine-fixture', version: '1' });
    return { transport: ct, client: { connect: async () => { await server.connect(st); await client.connect(ct); },
      callTool: async req => ({ content: (await client.callTool(req)).content }) } };
  });
  engine.usageReport = (async () => ({ data: { groups: [], group_count: 0, totals: { cost_usd: 0 } }, warnings: [] })) as never;
  const requests: StructuredCallRequest[] = [];
  const llm = { structuredCall: async (request: StructuredCallRequest) => {
    requests.push(request);
    return { usage: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 }, output: (says[request.toolName] ?? (() => ({ facts: [] })))(request) };
  } } as unknown as LlmClient;
  const curatorDb = new Database(join(vault.vaultPath, 'test-curator.db')); runMigrations(curatorDb);
  const running: Array<Promise<unknown>> = [];
  const deps: CoreDeps = { engine, llm, config, db: curatorDb, queue: new CurationQueue(), recorder: new ActionRecorder(curatorDb), builds: new BackgroundBuilds(work => { running.push(work); }),
    runBudget: run => createRunBudget({ llm, policy: dailyBudgetPolicy(config), engine, limitUsd: run.limitUsd, runRef: run.runRef, budgets: new Set<DailyBudget>() }) };
  const row = (id: number) => db.prepare('SELECT * FROM memories WHERE id=?').get(id) as { content: string; valid_at: string | null; expired_at: string | null; superseded_by: number | null; owner_word_json: string | null };
  return { db, deps, curatorDb, requests, write, remember, row, done: () => Promise.all(running), close: () => { curatorDb.close(); db.close(); vault.cleanup(); } };
}

/** An answer about one entry, in the shape the check's tool takes. */
const verdict = (id: number, over: Record<string, unknown> = {}) => ({ id, quote: '', said_by: '', standing: 'settled', reach: '', source_says: 'fully', verdict: 'stands', same_as: 0, rests_on: '', day: '', now_reads: '', ask: '', ...over });
const asked = (text: string): number[] => [...text.matchAll(/^### ENTRY (\d+)$/gm)].map(([, id]) => Number(id));

test('a night reads a new note, brings up to date what it overturns, and can be undone', async () => {
  let older = 0;
  const f = fixture({
    extract_memories: () => ({ facts: [{ quote: 'We agreed the travel budget is frozen until March', said_by: 'the note', standing: 'settled', reach: 'travel', content: 'The travel budget is frozen until March.', category: 'fact', subjects: [] }] }),
    name_entries: ({ user }) => { assert.match(user, new RegExp(`#?${older}\\b`)); return { look_again: [{ id: older, words: 'Lee runs the pilot now' }] }; },
    record_checks: ({ user }) => ({ checked: asked(user).map(id => {
      if (id !== older) return verdict(id);
      const newer = /- (p\d+) \[2026-12-20, [^\n]*Lee runs the pilot now/.exec(user)?.[1];
      assert.ok(newer, `the newer note is not among the passages:\n${user}`);
      return verdict(id, { verdict: 'part_changed', day: '2026-12-20', rests_on: newer, now_reads: 'Lee Okafor runs the pilot.' });
    }) }),
  });
  try {
    const kickoff = f.write('Kickoff', '2026-03-02', 'Dana runs the pilot. Agenda sent ahead.');
    older = await f.remember('Dana Whitfield runs the pilot.', kickoff);
    const stands = await f.remember('The agenda goes out a day ahead.', kickoff);
    f.write('Pilot sync', '2026-12-20', 'Lee runs the pilot now. We agreed the travel budget is frozen until March.');
    assert.equal(nightlyCheckRuns(f.db), false);

    const night = await MemoryNight.open(f.deps, { dryRun: false, trigger: 'scheduled' }, async () => {});
    await night!.finish();
    const [run] = recentCheckRuns(f.curatorDb, 1);
    assert.equal(run!.note, null, run!.note ?? '');
    const changed = run!.items.find(({ result }) => result.memory_id === older);
    assert.equal(changed?.result.outcome, 'changed', JSON.stringify(run));
    const now = f.row(f.row(older).superseded_by!);
    assert.deepEqual([now.content, now.valid_at?.slice(0, 10)], ['Lee Okafor runs the pilot.', '2026-12-20']);
    assert.equal(f.db.prepare("SELECT COUNT(*) FROM memories WHERE content='The travel budget is frozen until March.'").pluck().get(), 1);
    assert.equal(nightlyCheckRuns(f.db), true);
    assert.equal(run!.stood, 2); // the other one, and the new one
    assert.equal(f.row(stands).expired_at, null);

    const [undone] = await undoMemoryCheck(f.deps, { run: run!.run_ref }, false);
    assert.equal(undone?.undone, true, JSON.stringify(undone));
    assert.equal(f.row(older).expired_at, null);
    assert.notEqual(f.db.prepare("SELECT expired_at FROM memories WHERE content='Lee Okafor runs the pilot.'").pluck().get(), null);
  } finally { f.close(); }
});

test('a preview changes nothing until its changes are taken, less the ones left out', async () => {
  const f = fixture({ record_checks: ({ user }) => ({ checked: asked(user).map(id => verdict(id, { source_says: 'no', verdict: 'never_right' })) }) });
  try {
    const note = f.write('Kickoff', '2026-03-02', 'Dana joined late.');
    const [one, two] = [await f.remember('Acme signed the renewal.', note), await f.remember('Dana books all travel.', note)];
    const { run_ref } = startMemoryCheck(f.deps, { mode: 'preview', limitUsd: 0.3, changes: 10 });
    await f.done();
    const view = viewMemoryCheck(f.deps, run_ref);
    assert.deepEqual([view.status, view.proposed, view.changed], ['done', 2, 0], JSON.stringify(view));
    assert.equal(f.row(one).expired_at, null);
    const decided = await applyMemoryCheck(f.deps, run_ref, [two]);
    assert.deepEqual([decided.applied.map(({ result }) => result.memory_id), decided.declined], [[one], [two]]);
    assert.notEqual(f.row(one).expired_at, null);
    assert.equal(f.row(two).expired_at, null);
    assert.match(f.row(two).owner_word_json ?? '', /"act":"confirmed"/);
    await undoMemoryCheck(f.deps, { run: run_ref }, false);
    assert.equal(f.row(one).expired_at, null);
    assert.equal(f.row(one).owner_word_json, null); // a whole run taken back says nothing about each

    // Checked again, the one they turned down stands, and the other one taken back by number does from then on.
    for (const [now, over] of [[1, true], [0, false]] as const) {
      const { run_ref: again } = startMemoryCheck(f.deps, { mode: 'run', limitUsd: 0.3, changes: 10, ids: [one, two] });
      await f.done();
      assert.equal(viewMemoryCheck(f.deps, again).changed, now);
      assert.deepEqual([f.row(one).expired_at !== null, f.row(two).expired_at], [over, null]);
      if (over) await undoMemoryCheck(f.deps, { ids: [one] }, false);
      assert.match(f.row(one).owner_word_json ?? '', /"act":"brought_back"/);
    }
  } finally { f.close(); }
});
