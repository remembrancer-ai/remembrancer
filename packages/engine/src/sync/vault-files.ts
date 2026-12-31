// src/sync/vault-files.ts
//
// What is in the vault folder, and what can't be told (#1085).
//
// A node ends when its file is gone, and with it the memories drawn from it. A folder that can't
// be read, or a vault on a disk that isn't there, looks the same to a caller that only asks "is
// the file in the list?" or "does the path exist?". So the start, the sweep and the watcher ask
// here instead, and what couldn't be looked at keeps its nodes until it can be.

import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type Database from 'better-sqlite3';
import { shouldIgnore } from '../indexer/ignore.js';

export interface VaultFiles {
  /** Vault-relative paths of the files that count. */
  files: Set<string>;
  /** Vault-relative folders that could not be listed; `''` is the vault itself. */
  unreadable: string[];
}

/** Every file of the vault: its notes, or with `allowNonMarkdown` its attachments too. Hidden folders are left out. */
export function readVaultFiles(vaultPath: string, options: { allowNonMarkdown?: boolean } = {}): VaultFiles {
  const files = new Set<string>();
  const unreadable: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      const folder = relative(vaultPath, dir);
      // One that is left out of the vault anyway is not missed.
      if (folder === '' || !shouldIgnore(join(folder, 'any.md'))) unreadable.push(folder);
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        walk(path);
      } else if (entry.isFile()) {
        const relPath = relative(vaultPath, path);
        if (!shouldIgnore(relPath, options)) files.add(relPath);
      }
    }
  };
  walk(vaultPath);
  return { files, unreadable };
}

/** The folder among `unreadable` that a path is in, or null. A path that is left out of the vault anyway is in none. */
export function unreadableFolderOf(relPath: string, unreadable: readonly string[]): string | null {
  if (unreadable.length === 0 || shouldIgnore(relPath)) return null;
  return unreadable.find(folder => folder === '' || relPath.startsWith(folder + sep)) ?? null;
}

/** Folders the Engine makes itself, also where the vault should be and isn't. */
const OWN_FOLDERS = new Set(['.vault-engine', '.schemas']);

/**
 * Why the vault can't be the one this database describes, or null when it can: its folder can't be
 * read, or it holds nothing while the database holds nodes. The second is what a disk that isn't
 * mounted leaves behind. A database kept inside the vault shows that the vault is there.
 */
export function vaultAway(db: Database.Database, vaultPath: string): string | null {
  let names: string[];
  try {
    names = readdirSync(vaultPath);
  } catch (err) {
    return `The vault folder ${vaultPath} can't be read: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (names.some(name => !OWN_FOLDERS.has(name))) return null;
  if (resolve(db.name).startsWith(resolve(vaultPath) + sep) && existsSync(db.name)) return null;
  const { nodes } = db.prepare('SELECT COUNT(*) AS nodes FROM nodes').get() as { nodes: number };
  return nodes === 0 ? null : `The vault folder ${vaultPath} is empty, and the database holds ${nodes} nodes`;
}

/**
 * Whether a file that doesn't seem to be there is gone. False when it can't be told: the vault is
 * away, or the file or a folder above it can't be reached.
 */
export function fileIsGone(db: Database.Database, vaultPath: string, relPath: string): boolean {
  try {
    lstatSync(join(vaultPath, relPath));
    return false;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    return (code === 'ENOENT' || code === 'ENOTDIR') && vaultAway(db, vaultPath) === null;
  }
}

/** Nothing new is written where the vault should be and isn't: it would make an empty vault look like one that is there. */
export class VaultAwayError extends Error {
  constructor(reason: string) {
    super(`${reason}. Nothing was written.`);
    this.name = 'VaultAwayError';
  }
}

export function assertVaultThere(db: Database.Database, vaultPath: string): void {
  const away = vaultAway(db, vaultPath);
  if (away !== null) throw new VaultAwayError(away);
}

/**
 * Makes a folder for files of the Engine's own. One beside the database is made only while the
 * database's folder is there: with the vault around it moved away, that would be made again (#1112).
 */
export function makeOwnFolder(db: Database.Database, dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: dirname(resolve(dir)) !== dirname(resolve(db.name)) });
}

/** One line for the log about folders that couldn't be read. */
export function unreadableFoldersLine(unreadable: readonly string[], kept: number): string {
  const shown = unreadable.slice(0, 5).map(folder => (folder === '' ? 'the vault itself' : folder)).join(', ');
  const more = unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : '';
  return `${unreadable.length} folder${unreadable.length === 1 ? '' : 's'} could not be read (${shown}${more}).`
    + (kept === 0 ? '' : ` ${kept} node${kept === 1 ? '' : 's'} in there kept as they were.`);
}
