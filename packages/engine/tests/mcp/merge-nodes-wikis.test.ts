import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { createTempVault } from '../helpers/vault.js';
import { cleanupReport, cleanupRowNotes } from '../../src/cleanup/report.js';
import { registerMergeNodes } from '../../src/mcp/tools/merge-nodes.js';
import { registerUndoOperations } from '../../src/mcp/tools/undo-operations.js';
import { executeDeletion } from '../../src/pipeline/delete.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { processFileChange } from '../../src/sync/watcher.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';
import { ensureWikiSchema } from '../../src/wiki/bootstrap.js';
import { getWikiConfig } from '../../src/wiki/config.js';
import { fetchExistingWiki } from '../../src/wiki/digest.js';
import { findWikiHome } from '../../src/wiki/status.js';

/** Merging notes that each have a wiki (#883). */

let db: Database.Database;
let vaultPath: string;
let cleanup: () => void;
let writeLock: WriteLockManager;
let server: McpServer;

beforeEach(() => {
  db = createTestDb();
  ({ vaultPath, cleanup } = createTempVault());
  writeLock = new WriteLockManager();
  server = new McpServer({ name: 'merge-wikis-test', version: '0' });
  registerMergeNodes(server, db, writeLock, vaultPath, undefined, undefined, 'Settings');
  registerUndoOperations(server, db, writeLock, vaultPath);
  ensureWikiSchema(db, getWikiConfig(db));
});

afterEach(() => {
  writeLock.clearRecentWrites();
  db.close();
  cleanup();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(name: string, args: Record<string, unknown>): Promise<any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tool = (server as any)._registeredTools[name];
  const result = await (tool.callback ? tool.callback(args) : tool.handler(args));
  return JSON.parse(result.content[0].text);
}
const merge = (args: Record<string, unknown>) => call('merge-nodes', args);

function note(path: string, types: string[] = [], fields: Record<string, unknown> = {}, body = ''): string {
  return executeMutation(db, writeLock, vaultPath, {
    source: 'tool', node_id: null, file_path: path, title: path.split('/').pop()!.replace(/\.md$/, ''), types, fields, body,
  }).node_id;
}
const abs = (path: string): string => join(vaultPath, path);
const file = (path: string): string | null => (existsSync(abs(path)) ? readFileSync(abs(path), 'utf8') : null);
const titleOf = (id: string | null | undefined): string | undefined =>
  (db.prepare('SELECT title FROM nodes WHERE id = ?').get(id ?? '') as { title: string } | undefined)?.title;
/** The wiki each reader finds for a note. They must agree. */
function wikiOf(id: string): { home: string | undefined; subpages: string[] } {
  const config = getWikiConfig(db);
  const wiki = fetchExistingWiki(db, id, config);
  expect(findWikiHome(db, id, config.wikiType!)?.id ?? null).toBe(wiki.home_id);
  return { home: titleOf(wiki.home_id), subpages: wiki.subpages.map(page => page.title) };
}
const section = (text: string): string => `<!-- ve:managed:Now -->\n${text}\n<!-- /ve:managed:Now -->`;

const project = (name: string): string => note(`Projects/${name}.md`, ['project'], {}, `About ${name}.`);
function wiki(name: string): { home: string; timeline: string } {
  const home = note(`Wikis/${name} Wiki.md`, ['wiki'], { wiki_for: `Projects/${name}.md` }, section(`${name} now.`));
  const timeline = note(`Wikis/${name} — Timeline.md`, ['wiki'], { wiki_for: `Projects/${name}.md`, wiki_parent: `${name} Wiki` }, section(`${name} dates.`));
  // Equal file times, so only the merge's own writes make one page newer than another.
  db.prepare('UPDATE nodes SET file_mtime = 1000').run();
  return { home, timeline };
}

describe('merge-nodes with wikis', () => {
  it('previews the wiki pages it would delete, and changes nothing', async () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    wiki('Alpha');
    const pages = wiki('Beta');
    const before = db.serialize();

    const preview = await merge({ keep: alpha, merge: [beta] });

    expect(preview.ok).toBe(true);
    expect(preview.data.wiki).toEqual({
      removed: [
        { id: pages.home, title: 'Beta Wiki', path: 'Wikis/Beta Wiki.md', pinned: false, own_text: false },
        { id: pages.timeline, title: 'Beta — Timeline', path: 'Wikis/Beta — Timeline.md', pinned: false, own_text: false },
      ],
      moved: [],
      links_left: 0,
    });
    expect(db.serialize()).toEqual(before);
    expect(file('Wikis/Beta Wiki.md')).not.toBeNull();
  });

  it('keeps the kept note\'s wiki, deletes the other, and undoes both in one call', async () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    wiki('Alpha');
    const pages = wiki('Beta');
    const log = note('Notes/Log.md', [], {}, 'See [[Beta Wiki]], [[Beta Wiki#Now|the wiki]] and [[Beta — Timeline]]. Filed under [[Beta]].');
    const files = ['Wikis/Beta Wiki.md', 'Wikis/Beta — Timeline.md', 'Notes/Log.md', 'Projects/Alpha.md', 'Projects/Beta.md'];
    const before = files.map(file);

    const done = await merge({ keep: alpha, merge: [beta], dry_run: false });

    expect(done.ok).toBe(true);
    expect(done.data.wiki.links_left).toBe(1);
    expect(wikiOf(alpha)).toEqual({ home: 'Alpha Wiki', subpages: ['Alpha — Timeline'] });
    expect([pages.home, pages.timeline].map(titleOf)).toEqual([undefined, undefined]);
    expect(file('Wikis/Beta Wiki.md')).toBeNull();
    expect(file('Wikis/Beta — Timeline.md')).toBeNull();
    // A link to the removed home names the home that stays; a removed sub-page has no counterpart.
    expect(file('Notes/Log.md')).toContain('See [[Alpha Wiki]], [[Alpha Wiki#Now|the wiki]] and [[Beta — Timeline]]. Filed under [[Alpha]].');

    const undone = await call('undo-operations', { operation_ids: [done.data.operation_id], dry_run: false });
    expect(undone.ok).toBe(true);
    expect(files.map(file)).toEqual(before);
    expect(wikiOf(alpha)).toEqual({ home: 'Alpha Wiki', subpages: ['Alpha — Timeline'] });
    expect(wikiOf(beta)).toEqual({ home: 'Beta Wiki', subpages: ['Beta — Timeline'] });
    expect((db.prepare('SELECT COUNT(*) AS n FROM relationships WHERE source_id = ? AND resolved_target_id IS NULL').get(log) as { n: number }).n).toBe(0);
  });

  it('binds a link that already reads as the surviving home, when the homes share a name', async () => {
    const alpha = project('Alpha');
    const copy = note('Archive/Alpha.md', ['project'], {}, 'An older Alpha.');
    const gone = note('Archive/Alpha Wiki.md', ['wiki'], { wiki_for: 'Archive/Alpha.md' }, section('Older.'));
    const log = note('Notes/Log.md', [], {}, 'See [[Alpha Wiki]].');
    const stays = note('Wikis/Alpha Wiki.md', ['wiki'], { wiki_for: 'Projects/Alpha.md' }, section('Now.'));
    const bound = (): string | null => (db.prepare("SELECT resolved_target_id AS id FROM relationships WHERE source_id = ? AND target = 'Alpha Wiki'").get(log) as { id: string | null }).id;
    expect(bound()).toBe(gone);

    const done = await merge({ keep: alpha, merge: [copy], dry_run: false });

    expect(done.data.wiki.removed.map((page: { id: string }) => page.id)).toEqual([gone]);
    expect(bound()).toBe(stays);
    await call('undo-operations', { operation_ids: [done.data.operation_id], dry_run: false });
    expect(bound()).toBe(gone);
  });

  it('marks pages that are pinned or hold text a person added', async () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    wiki('Alpha');
    wiki('Beta');
    note('Wikis/Beta — Risks.md', ['wiki'], { wiki_for: 'Projects/Beta.md', wiki_parent: 'Beta Wiki', wiki_pinned: true }, section('Risks.'));
    note('Wikis/Beta — People.md', ['wiki'], { wiki_for: 'Projects/Beta.md', wiki_parent: 'Beta Wiki' }, `${section('People.')}\n\nMy own line.`);

    const preview = await merge({ keep: alpha, merge: [beta] });

    const flags = Object.fromEntries(preview.data.wiki.removed.map((page: { title: string; pinned: boolean; own_text: boolean }) => [page.title, [page.pinned, page.own_text]]));
    expect(flags).toEqual({
      'Beta Wiki': [false, false], 'Beta — Timeline': [false, false], 'Beta — Risks': [true, false], 'Beta — People': [false, true],
    });
  });

  it('gives the kept note the merged note\'s wiki when it has none', async () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    const pages = wiki('Beta');

    const done = await merge({ keep: alpha, merge: [beta], dry_run: false });

    expect(done.data.wiki).toMatchObject({ removed: [], moved: [{ id: pages.home }, { id: pages.timeline }], links_left: 0 });
    expect(wikiOf(alpha)).toEqual({ home: 'Beta Wiki', subpages: ['Beta — Timeline'] });
    expect(file('Wikis/Beta Wiki.md')).toContain('wiki_for: "[[Alpha]]"');
  });

  it('keeps one wiki when several merged notes have one', async () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    const gamma = project('Gamma');
    wiki('Beta');
    wiki('Gamma');

    const done = await merge({ keep: alpha, merge: [beta, gamma], dry_run: false });

    expect(done.data.wiki.moved.map((page: { title: string }) => page.title)).toEqual(['Beta Wiki', 'Beta — Timeline']);
    expect(done.data.wiki.removed.map((page: { title: string }) => page.title)).toEqual(['Gamma Wiki', 'Gamma — Timeline']);
    expect(wikiOf(alpha)).toEqual({ home: 'Beta Wiki', subpages: ['Beta — Timeline'] });
    expect(file('Wikis/Gamma Wiki.md')).toBeNull();
  });

  it('refuses while a wiki page it would delete has an edit the Engine has not read', async () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    wiki('Alpha');
    wiki('Beta');
    writeFileSync(abs('Wikis/Beta — Timeline.md'), `${file('Wikis/Beta — Timeline.md')}\nJust typed.\n`);

    const refused = await merge({ keep: alpha, merge: [beta], dry_run: false });

    expect(refused).toMatchObject({ ok: false, error: { code: 'CONTENT_HASH_MISMATCH', details: { node_file_path: 'Wikis/Beta — Timeline.md' } } });
    expect(titleOf(beta)).toBe('Beta');
    expect(file('Wikis/Beta — Timeline.md')).toContain('Just typed.');
  });

  it('logs which note a merged note went into', async () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    const pages = wiki('Beta');
    wiki('Alpha');
    await merge({ keep: alpha, merge: [beta], dry_run: false });
    const details = (id: string): Record<string, unknown> => JSON.parse((db.prepare(
      "SELECT details FROM edits_log WHERE node_id = ? AND event_type = 'file-deleted'",
    ).get(id) as { details: string }).details) as Record<string, unknown>;
    expect(details(beta)).toMatchObject({ merged_into: alpha });
    expect(details(pages.home)).not.toHaveProperty('merged_into');
  });
});

describe('a merge made in Obsidian, which the Engine sees as file edits', () => {
  /** Rewrite the links to Beta as Obsidian does, then delete its note. */
  function mergeInObsidian(beta: string, paths: string[]): void {
    for (const path of paths) {
      const text = file(path)!;
      expect(text).toContain('[[Projects/Beta.md]]');
      writeFileSync(abs(path), text.replaceAll('[[Projects/Beta.md]]', '[[Alpha]]'));
      writeLock.clearRecentWrites();
      processFileChange(abs(path), path, db, writeLock, vaultPath);
    }
    rmSync(abs('Projects/Beta.md'));
    executeDeletion(db, writeLock, vaultPath, { source: 'watcher', node_id: beta, file_path: 'Projects/Beta.md', unlink_file: false });
  }

  it('leaves the kept note on its own wiki, and lists the other one\'s pages to clean up', () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    wiki('Alpha');
    const pages = wiki('Beta');
    expect(cleanupReport(db, { settingsDir: 'Settings' }).clear.map(row => row.id)).toContain('leftover-wiki-pages');

    mergeInObsidian(beta, ['Wikis/Beta Wiki.md', 'Wikis/Beta — Timeline.md']);

    expect(wikiOf(alpha)).toEqual({ home: 'Alpha Wiki', subpages: ['Alpha — Timeline'] });
    expect(cleanupReport(db, { settingsDir: 'Settings' }).rows.find(row => row.id === 'leftover-wiki-pages')).toMatchObject({ notes: 2, out_of: 4 });
    const listed = cleanupRowNotes(db, 'leftover-wiki-pages', { settingsDir: 'Settings' });
    expect(listed.notes.map(entry => entry.id).sort()).toEqual([pages.home, pages.timeline].sort());
  });

  it('gives the kept note the other wiki when it has none, with nothing to clean up', () => {
    const alpha = project('Alpha');
    const beta = project('Beta');
    wiki('Beta');
    mergeInObsidian(beta, ['Wikis/Beta Wiki.md', 'Wikis/Beta — Timeline.md']);
    expect(wikiOf(alpha)).toEqual({ home: 'Beta Wiki', subpages: ['Beta — Timeline'] });
    expect(cleanupReport(db, { settingsDir: 'Settings' }).clear.map(row => row.id)).toContain('leftover-wiki-pages');
  });
});
