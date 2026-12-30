import type Database from 'better-sqlite3';
import { assertToolMutationFilePresent, ContentHashMismatchError } from './execute.js';
import { assertFileAsIndexed } from './file-as-indexed.js';
import { byPath, type LinkingChange } from './link-rewrite.js';

/** A node whose links a change rewrites, and whose file can't be written now. */
export interface LinkingFile {
  node_id: string;
  title: string;
  file_path: string;
  /** No file on disk, or a file saved since the Engine last read it (#852). */
  file: 'missing' | 'unread';
}

/**
 * A change refused over the files of the nodes whose links it rewrites: all of them, not only
 * the first (#1009). It is a content-hash mismatch on one of them, as each write would
 * refuse on its own: a missing file's when there is one, since waiting doesn't help there.
 */
export class LinkingFilesError extends ContentHashMismatchError {
  constructor(public readonly change: LinkingChange, public readonly linkingFiles: readonly LinkingFile[], first: ContentHashMismatchError) {
    super(first.nodeId, first.expectedHash, first.currentHash);
    this.name = 'LinkingFilesError';
  }
}

/** Refuse unless every one of `nodes` has its file, and it is the one the Engine last read or wrote. */
export function assertLinkingFilesWritable(
  db: Database.Database,
  vaultPath: string,
  change: LinkingChange,
  nodes: Iterable<{ nodeId: string; title: string; filePath: string; /** Written in the database only, by an earlier step of a preview. */ simulated: boolean }>,
): void {
  const found: Array<{ file: LinkingFile; error: ContentHashMismatchError }> = [];
  for (const { nodeId, title, filePath, simulated } of nodes) {
    try {
      assertToolMutationFilePresent(db, vaultPath, { source: 'tool', node_id: nodeId, file_path: filePath });
      if (!simulated) assertFileAsIndexed(db, vaultPath, nodeId, filePath);
    } catch (error) {
      if (!(error instanceof ContentHashMismatchError)) throw error;
      found.push({ error, file: { node_id: nodeId, title, file_path: filePath, file: error.currentHash === null ? 'missing' : 'unread' } });
    }
  }
  if (found.length === 0) return;
  const files = byPath(found.map(({ file }) => file));
  const first = files.find(file => file.file === 'missing') ?? files[0];
  throw new LinkingFilesError(change, files, found.find(({ file }) => file === first)!.error);
}
