import type Database from 'better-sqlite3';
import { ContentHashMismatchError } from '../../pipeline/execute.js';
import { LinkingFilesError } from '../../pipeline/linking-files.js';
import { nameNodes } from '../../pipeline/link-rewrite.js';
import { fail, type Issue } from './errors.js';
import { buildCurrentNodeForStale } from './stale-helpers.js';

export function buildContentHashMismatchDetails(db: Database.Database, err: ContentHashMismatchError): Record<string, unknown> {
  const details: Record<string, unknown> = {
    expected_content_hash: err.expectedHash,
    current_content_hash: err.currentHash,
  };
  const currentNode = buildCurrentNodeForStale(db, err.nodeId);
  if (currentNode !== undefined) details.current_node = currentNode;
  return details;
}

/**
 * The file holds a save the Engine has not read (#852): the hash that was expected is the one the
 * Engine holds for the note, and the file on disk hashes to something else. That is not "the
 * note moved on since you read it": the database has not moved, and reading the note again gives
 * the same answer until the watcher has read the file.
 */
function unreadFileChange(db: Database.Database, err: ContentHashMismatchError): { file_path: string } | null {
  if (err.currentHash === null) return null;
  const row = db.prepare('SELECT content_hash, file_path FROM nodes WHERE id = ?').get(err.nodeId) as
    | { content_hash: string | null; file_path: string }
    | undefined;
  return row !== undefined && row.content_hash === err.expectedHash ? { file_path: row.file_path } : null;
}

const READ_SOON = 'The Engine reads a saved file within a few seconds: try again then. '
  + 'If this keeps happening, the file as saved is one the Engine cannot read (broken frontmatter, for one).';

/**
 * A change refused over the files of the nodes whose links it rewrites (#1009): every one is
 * named. `unread_file_change` tells a client to wait and send the call again (#856), so it is set
 * only when waiting can help, which it can't for a missing file.
 */
function describeLinkingFiles(db: Database.Database, err: LinkingFilesError): { message: string; details: Record<string, unknown> } {
  const missing = err.linkingFiles.filter(node => node.file === 'missing');
  const unread = err.linkingFiles.filter(node => node.file === 'unread');
  const { refused, one, many } = err.change;
  const link = (count: number) => count === 1 ? `${one.charAt(0).toUpperCase()}${one.slice(1)}` : `${count} ${many}`;
  return {
    message: [
      `${refused}, and nothing was written.`,
      ...(missing.length > 0 ? [`${link(missing.length)} ${missing.length === 1 ? 'has' : 'have'} no file on disk: ${nameNodes(missing)}. If ${missing.length === 1 ? 'it was' : 'they were'} deleted, try again in a few seconds; if not, put the file${missing.length === 1 ? '' : 's'} back.`] : []),
      ...(unread.length > 0 ? [`${link(unread.length)} ${unread.length === 1 ? 'holds' : 'hold'} a change the Engine has not read yet: ${nameNodes(unread)}. ${READ_SOON}`] : []),
    ].join(' '),
    details: {
      ...buildContentHashMismatchDetails(db, err),
      ...(missing.length === 0 ? { unread_file_change: true } : {}),
      file_path: (missing[0] ?? unread[0]).file_path,
      linking_nodes: err.linkingFiles,
    },
  };
}

/** The refusal's words and details, for a tool that builds its own failure (#855). */
export function describeContentHashMismatch(db: Database.Database, err: ContentHashMismatchError): { message: string; details: Record<string, unknown> } {
  if (err instanceof LinkingFilesError) return describeLinkingFiles(db, err);
  const unread = unreadFileChange(db, err);
  if (unread !== null) {
    return {
      message: `"${unread.file_path}" holds a change the Engine has not read yet, so nothing was written to it. ${READ_SOON}`,
      details: { ...buildContentHashMismatchDetails(db, err), unread_file_change: true, file_path: unread.file_path },
    };
  }
  return {
    message: `Node ${err.nodeId} changed on disk since you read it — reload or overwrite.`,
    details: buildContentHashMismatchDetails(db, err),
  };
}

export function buildContentHashMismatchEnvelope(db: Database.Database, err: ContentHashMismatchError) {
  const { message, details } = describeContentHashMismatch(db, err);
  return fail('CONTENT_HASH_MISMATCH', message, { details });
}

/** Nodes whose file held a save the Engine had not read were left as they are by a schema change (#855). */
export function unreadFilesSkipped(skipped: ReadonlyArray<{ node_id: string; file_path: string }>): Issue[] {
  if (skipped.length === 0) return [];
  return [{
    code: 'UNREAD_FILES_SKIPPED',
    severity: 'warning',
    message: `${skipped.length} note(s) were left as they are because each holds a change saved moments ago that the Engine has not read yet; the Engine reads them against the new schema within seconds.`,
    details: { notes: skipped.slice(0, 20), total: skipped.length },
  }];
}
