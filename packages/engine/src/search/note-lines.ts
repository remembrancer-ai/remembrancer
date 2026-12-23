import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { VaultSettings } from '@vault/settings-registry';
import { withoutWikiLinks } from '@vault/contract';
import { userNotesWhere } from '../notes/user-notes.js';
import { getVaultSettings } from '../settings/vault.js';

/**
 * The user's notes as single lines, searchable by their words (memory plan step 2): what a chat
 * puts beside the memories a question needs, and what the memory check reads. A memory retells a
 * note and can be out of date; the lines are the notes' own words with their day.
 *
 * Kept up by comparison, not by every writer: `syncNoteLines` reads again each note whose version
 * or hash moved since its lines were stored, in the background at startup and before each search.
 * So no write path has to know about it.
 */

/** The longest line kept: a paragraph past it is cut between sentences. */
const LINE_CHARS = 480;
/** A shorter line says too little to be found by itself. */
const MIN_LINE_CHARS = 30;
/** A note is read this far: past it is pasted material, not writing. */
const NOTE_CHARS = 60_000;
/** Raise it when the lines a note gives change, so every note is read again. */
const LINES_VERSION = 1;

export function createNoteLines(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS note_lines (
      id INTEGER PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      line TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_note_lines_node ON note_lines(node_id);
    CREATE TABLE IF NOT EXISTS note_line_reads (
      node_id TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
      stamp TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE VIRTUAL TABLE IF NOT EXISTS note_lines_fts USING fts5(
      line, title, content='', contentless_delete=1, tokenize='porter unicode61'
    );
    CREATE TRIGGER IF NOT EXISTS note_lines_ad AFTER DELETE ON note_lines BEGIN
      DELETE FROM note_lines_fts WHERE rowid = old.id;
    END;
  `);
}

const letters = (text: string): number => (text.match(/\p{L}/gu) ?? []).length;
/** Whether a line is mostly names of other notes ("Project: [[Pilot]]. Builds on [[Kickoff]]."): it says nothing, and matches every question that has the name. */
const namesNotes = (raw: string): boolean => raw.includes('[[') && letters(raw.replace(/!?\[\[[^\]]*\]\]/g, '')) < letters(withoutWikiLinks(raw)) / 2;

/** A note's text as the lines worth finding: links as the words they show, no list marks. */
export function linesOf(body: string): string[] {
  const out: string[] = [];
  for (const raw of body.slice(0, NOTE_CHARS).split(/\r?\n/)) {
    if (namesNotes(raw)) continue;
    const line = withoutWikiLinks(raw).replace(/data:[\w.+/-]+;base64,[\w+/=]+/g, '').replace(/<!--.*?-->/g, '').replace(/^[\s>#*+-]*(?:\[.\]\s+)?/, '').trim();
    if (line.length < MIN_LINE_CHARS || line.split(/\s+/).filter((part) => /\p{L}{3}/u.test(part)).length < 2) continue;
    if (line.length <= LINE_CHARS) { out.push(line); continue; }
    let part = '';
    for (const sentence of line.split(/(?<=[.!?…])\s+/)) {
      if (part !== '' && part.length + 1 + sentence.length > LINE_CHARS) { out.push(part); part = ''; }
      part = part === '' ? sentence : `${part} ${sentence}`;
      while (part.length > LINE_CHARS) {
        const space = part.lastIndexOf(' ', LINE_CHARS);
        const cut = space > LINE_CHARS / 2 ? space : LINE_CHARS;
        out.push(part.slice(0, cut));
        part = part.slice(cut).trimStart();
      }
    }
    if (part.length >= MIN_LINE_CHARS) out.push(part);
  }
  return out;
}

/** How a project or a task gives its status. */
export const statusLine = (title: string, status: string): string => `${title}: status is ${status}`;

export interface NoteLinesScope { vault: VaultSettings; settingsDir: string | undefined }

/** What besides the note itself decides its lines. A change to it reads every note again. */
function scopeKey({ vault, settingsDir }: NoteLinesScope): string {
  const parts = [LINES_VERSION, settingsDir ?? null, vault.wikiType, vault.transcriptType, vault.projectType, vault.projectStatusField, vault.taskType, vault.taskStatusField];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 8);
}

/**
 * Read up to `limit` notes whose lines are missing or older than the note. The suite's own notes,
 * the settings and the wiki pages give none: they retell the user's notes. Nor do transcripts: one
 * line of speech, with nobody and no day beside it, was a poor answer (32 of 71 test questions got one)
 * and a third of the index. A project or a task also gives its status as a line, which its text
 * often leaves out.
 */
export function syncNoteLines(db: Database.Database, scope: NoteLinesScope, limit = 200): { read: number; done: boolean } {
  const { vault } = scope;
  const key = scopeKey(scope);
  const stale = db.prepare(
    `SELECT n.id, n.rowid AS at, n.title, n.version || ':' || COALESCE(n.content_hash, '') || ':' || ? AS stamp
       FROM nodes n LEFT JOIN note_line_reads r ON r.node_id = n.id
      WHERE r.stamp IS NULL OR r.stamp <> n.version || ':' || COALESCE(n.content_hash, '') || ':' || ?
      ORDER BY n.file_mtime DESC LIMIT ?`,
  ).all(key, key, limit) as Array<{ id: string; title: string | null; stamp: string }>;
  if (stale.length === 0) return { read: 0, done: true };

  const user = userNotesWhere(scope);
  const body = db.prepare(`SELECT n.body FROM nodes n WHERE n.id = ? AND ${user.sql}
      AND NOT EXISTS (SELECT 1 FROM node_types t WHERE t.node_id = n.id AND t.schema_type = ?)`);
  const status = db.prepare(
    `SELECT COALESCE(f.value_text, f.value_json) AS value FROM node_fields f
      WHERE f.node_id = @id AND ((f.field_name = @projectField AND EXISTS (SELECT 1 FROM node_types t WHERE t.node_id = @id AND t.schema_type = @projectType))
        OR (f.field_name = @taskField AND EXISTS (SELECT 1 FROM node_types t WHERE t.node_id = @id AND t.schema_type = @taskType))) LIMIT 1`,
  );
  const clear = db.prepare('DELETE FROM note_lines WHERE node_id = ?');
  const add = db.prepare('INSERT INTO note_lines (node_id, line) VALUES (?, ?)');
  const index = db.prepare('INSERT INTO note_lines_fts (rowid, line, title) VALUES (?, ?, ?)');
  const stamp = db.prepare('INSERT INTO note_line_reads (node_id, stamp) VALUES (?, ?) ON CONFLICT(node_id) DO UPDATE SET stamp = excluded.stamp');
  db.transaction(() => {
    for (const note of stale) {
      clear.run(note.id);
      const own = body.get(note.id, ...user.params, vault.transcriptType ?? '') as { body: string | null } | undefined;
      if (own) {
        const title = note.title ?? '';
        const lines = linesOf(own.body ?? '');
        const state = status.get({
          id: note.id, projectField: vault.projectStatusField, projectType: vault.projectType, taskField: vault.taskStatusField, taskType: vault.taskType,
        }) as { value: string | null } | undefined;
        if (state?.value) lines.unshift(statusLine(title, state.value));
        for (const line of lines) index.run(add.run(note.id, line).lastInsertRowid, line, title);
      }
      stamp.run(note.id, note.stamp);
    }
  })();
  return { read: stale.length, done: stale.length < limit };
}

/** Bring every note's lines up to date in the background, a batch at a time: at startup, and by
 *  `again` when the vault map changes which notes count. */
export function startNoteLinesSync(db: Database.Database, settingsDir: string | undefined, batch = 50): { again: () => void; stop: () => void } {
  let timer: NodeJS.Timeout | undefined;
  let started = 0;
  let read = 0;
  const step = (): void => {
    try {
      const done = syncNoteLines(db, { vault: getVaultSettings(db), settingsDir }, batch);
      read += done.read;
      if (!done.done) { timer = setTimeout(step, 20); return; }
      if (read > 0) console.log(`[note-lines] read ${read} notes in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (error) {
      console.warn(`[note-lines] stopped: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const start = (wait: number): void => {
    clearTimeout(timer);
    started = Date.now();
    read = 0;
    timer = setTimeout(step, wait);
  };
  start(1000);
  return { again: () => start(20), stop: () => clearTimeout(timer) };
}

export interface NoteLine { id: number; node_id: string; title: string; line: string; /** Lower is better. */ rank: number }

/** FTS5 terms, each in quotes, so nothing in a question is read as query syntax. */
const anyOf = (words: readonly string[]): string => `(${words.map((word) => `"${word.replaceAll('"', '')}"`).join(' OR ')})`;

/** Lines that hold any of `words`, best match first; with `names`, only lines whose text or note title holds one of them. */
export function searchNoteLines(db: Database.Database, query: { words?: readonly string[]; names?: readonly string[]; limit: number }): NoteLine[] {
  const words = query.words ?? [];
  const names = query.names ?? [];
  const parts = [...(names.length > 0 ? [words.length > 0 ? anyOf(names) : `line : ${anyOf(names)}`] : []), ...(words.length > 0 ? [`line : ${anyOf(words)}`] : [])];
  if (parts.length === 0) return [];
  return db.prepare(
    `SELECT l.id, l.node_id, COALESCE(n.title, n.file_path) AS title, l.line, f.rank AS rank
       FROM note_lines_fts f JOIN note_lines l ON l.id = f.rowid JOIN nodes n ON n.id = l.node_id
      WHERE note_lines_fts MATCH ? ORDER BY f.rank LIMIT ?`,
  ).all(parts.join(' AND '), query.limit) as NoteLine[];
}

/** A note's own lines, in its order. */
export function linesOfNote(db: Database.Database, nodeId: string): NoteLine[] {
  return db.prepare(
    `SELECT l.id, l.node_id, COALESCE(n.title, n.file_path) AS title, l.line, 0 AS rank
       FROM note_lines l JOIN nodes n ON n.id = l.node_id WHERE l.node_id = ? ORDER BY l.id`,
  ).all(nodeId) as NoteLine[];
}

/** The notes that write a name in full, word after word: in a line, and in their title. */
export function notesNaming(db: Database.Database, name: string): { inText: string[]; inTitle: string[] } {
  const phrase = `"${name.replaceAll('"', ' ')}"`;
  if (!/[\p{L}\p{N}]/u.test(phrase)) return { inText: [], inTitle: [] };
  const naming = db.prepare('SELECT DISTINCT l.node_id FROM note_lines_fts f JOIN note_lines l ON l.id = f.rowid WHERE note_lines_fts MATCH ?').pluck();
  return { inText: naming.all(`line : ${phrase}`) as string[], inTitle: naming.all(`title : ${phrase}`) as string[] };
}

/** How well each of these lines, with its note's title, matches the words, against the best of them (0 to 1). */
export function wordMatch(db: Database.Database, words: readonly string[], ids: readonly number[]): Map<number, number> {
  if (words.length === 0 || ids.length === 0) return new Map();
  // The unary plus keeps SQLite from looking the words up once for every line: 5 ms, not 215.
  const rows = db.prepare('SELECT rowid AS id, rank FROM note_lines_fts WHERE note_lines_fts MATCH ? AND +rowid IN (SELECT value FROM json_each(?))')
    .all(anyOf(words), JSON.stringify(ids)) as Array<{ id: number; rank: number }>;
  const best = Math.min(...rows.map((row) => row.rank));
  return new Map(rows.map((row) => [row.id, row.rank / best]));
}
