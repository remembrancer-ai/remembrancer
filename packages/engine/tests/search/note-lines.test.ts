import { afterEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { linesOf, searchNoteLines, startNoteLinesSync, syncNoteLines } from '../../src/search/note-lines.js';
import { getVaultSettings } from '../../src/settings/vault.js';
import { setStoredSettings } from '../../src/settings/store.js';

let db: Database.Database | undefined;
afterEach(() => { db?.close(); db = undefined; });

function setup() {
  const database = db = createTestDb();
  const note = (id: string, body: string, opts: { type?: string; path?: string; fields?: Record<string, string>; mtime?: number } = {}) => {
    database.prepare(`INSERT INTO nodes (id, file_path, title, body, content_hash, file_mtime, indexed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)`)
      .run(id, opts.path ?? `Notes/${id}.md`, id, body, `hash of ${body}`, opts.mtime ?? 0);
    if (opts.type) database.prepare('INSERT INTO node_types (node_id, schema_type) VALUES (?, ?)').run(id, opts.type);
    for (const [name, value] of Object.entries(opts.fields ?? {})) {
      database.prepare(`INSERT INTO node_fields (node_id, field_name, value_text, source) VALUES (?, ?, ?, 'frontmatter')`).run(id, name, value);
    }
  };
  const sync = () => syncNoteLines(database, { vault: getVaultSettings(database), settingsDir: 'Settings' });
  const lines = (id: string) => database.prepare('SELECT line FROM note_lines WHERE node_id = ? ORDER BY id').pluck().all(id) as string[];
  return { db: database, note, sync, lines };
}

describe('linesOf', () => {
  it('gives each line its own words: no list marks, links as the words they show', () => {
    expect(linesOf([
      '## Too short', '- [ ] Send [[People/Dana W|Dana]] the revised pilot deck', '> Lee said the budget is settled for now',
      '<!-- note --> The [[Acme]] contract renews in the spring', '| --- | --- | --- | --- | --- | --- |', 'https://example.com/a/very/long/address/without/words',
      'Project: [[Pilot rollout]]. Builds on [[2026-01-02 Kickoff]]. Related: [[Acme]]',
    ].join('\n'))).toEqual([
      'Send Dana the revised pilot deck', 'Lee said the budget is settled for now', 'The Acme contract renews in the spring',
    ]);
  });

  it('cuts a long paragraph between sentences, and one with none between words', () => {
    const sentence = 'The quick brown fox jumps over the lazy dog near the old stone mill. ';
    const parts = linesOf(sentence.repeat(20));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 480 && part.endsWith('.'))).toBe(true);
    const words = linesOf('word '.repeat(300));
    expect(words.every((part) => part.length <= 480)).toBe(true);
    expect(words.join(' ').split(' ').filter(Boolean)).toHaveLength(300);
  });
});

describe('linesOf on pasted data', () => {
  it('drops an image in the text, and reads a line without a space at once', () => {
    const image = 'QUJD'.repeat(15_000);
    const started = performance.now();
    expect(linesOf(`![Our new office](data:image/png;base64,${image})`)).toEqual([]);
    expect(linesOf(image)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('startNoteLinesSync', () => {
  it('reads again when it is told to, as after a change to the vault map', async () => {
    vi.useFakeTimers();
    try {
      const t = setup();
      t.note('Call', 'Dana leads the rollout of the pilot', { type: 'recording' });
      const sync = startNoteLinesSync(t.db, 'Settings');
      await vi.advanceTimersByTimeAsync(1100);
      expect(t.lines('Call')).toHaveLength(1);
      setStoredSettings(t.db, 'vault', { transcriptType: 'recording' });
      sync.again();
      await vi.advanceTimersByTimeAsync(100);
      expect(t.lines('Call')).toEqual([]);
      sync.stop();
    } finally { vi.useRealTimers(); }
  });
});

describe('syncNoteLines', () => {
  it('reads a note again only when it changed, and drops a deleted note\'s lines', () => {
    const t = setup();
    t.note('Plan', 'Dana leads the rollout of the pilot');
    expect(t.sync()).toEqual({ read: 1, done: true });
    expect(t.sync()).toEqual({ read: 0, done: true });
    t.db.prepare(`UPDATE nodes SET body = 'Lee leads the rollout of the pilot', version = version + 1 WHERE id = 'Plan'`).run();
    expect(t.sync().read).toBe(1);
    expect(t.lines('Plan')).toEqual(['Lee leads the rollout of the pilot']);
    expect(searchNoteLines(t.db, { words: ['dana'], limit: 5 })).toEqual([]);
    expect(searchNoteLines(t.db, { words: ['rollouts'], limit: 5 })).toMatchObject([{ node_id: 'Plan', title: 'Plan' }]);
    t.db.prepare(`DELETE FROM nodes WHERE id = 'Plan'`).run();
    expect(searchNoteLines(t.db, { words: ['rollout'], limit: 5 })).toEqual([]);
  });

  it('takes the newest notes first, a batch at a time', () => {
    const t = setup();
    t.note('Old', 'An old line about the pilot rollout', { mtime: 1 });
    t.note('New', 'A new line about the pilot rollout', { mtime: 2 });
    const scope = { vault: getVaultSettings(t.db), settingsDir: 'Settings' };
    expect(syncNoteLines(t.db, scope, 1)).toEqual({ read: 1, done: false });
    expect(t.lines('New')).toHaveLength(1);
    expect(t.lines('Old')).toHaveLength(0);
  });

  it('leaves out wiki pages, settings and suite notes, and the vault map\'s transcripts', () => {
    const t = setup();
    const said = 'Dana leads the rollout of the pilot';
    t.note('Page', said, { type: getVaultSettings(t.db).wikiType! });
    t.note('Map', said, { path: 'Settings/Vault.md' });
    t.note('Journal', said, { fields: { vault_engine_projection: 'journal' } });
    t.note('Call', said, { type: 'recording' });
    t.note('Plan', said);
    t.sync();
    expect(['Page', 'Map', 'Journal'].flatMap(t.lines)).toEqual([]);
    expect(t.lines('Call')).toHaveLength(1);
    // Naming the kind reads every note again.
    setStoredSettings(t.db, 'vault', { transcriptType: 'recording' });
    expect(t.sync().read).toBe(5);
    expect(t.lines('Call')).toEqual([]);
    expect(t.lines('Plan')).toHaveLength(1);
  });

  it('gives a project\'s and a task\'s status as a line of its own', () => {
    const t = setup();
    const vault = getVaultSettings(t.db);
    t.note('Pilot rollout', '', { type: vault.projectType!, fields: { [vault.projectStatusField!]: 'paused' } });
    t.note('Plain', '', { fields: { [vault.projectStatusField!]: 'paused' } });
    t.sync();
    expect(t.lines('Pilot rollout')).toEqual(['Pilot rollout: status is paused']);
    expect(t.lines('Plain')).toEqual([]);
  });
});

describe('searchNoteLines', () => {
  it('reads nothing in a question as query syntax, and keeps to the names given', () => {
    const t = setup();
    t.note('Acme sync', 'The renewal moves to March at the latest');
    t.note('Globex sync', 'The renewal moves to June at the latest');
    t.sync();
    expect(() => searchNoteLines(t.db, { words: ['"or', 'near(', '*', 'col:umn'], limit: 5 })).not.toThrow();
    expect(searchNoteLines(t.db, { names: ['acme'], words: ['renewal'], limit: 5 }).map((l) => l.title)).toEqual(['Acme sync']);
    expect(searchNoteLines(t.db, { names: ['acme'], limit: 5 })).toEqual([]);
    expect(searchNoteLines(t.db, { limit: 5 })).toEqual([]);
  });
});
