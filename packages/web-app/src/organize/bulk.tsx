import { useEffect, useState } from 'react';
import { count, counted, noteTitle } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Button, Dialog, Loading, Quiet, Row, Trouble } from '../ui/parts.js';
import { schemaTrouble } from '../schema/schema.js';

/** Most notes update-node takes in one call by id. */
const AT_ONCE = 500;

interface Planned { node_id: string; title: string | null; file_path: string; changes: { path_changed?: { from: string; to: string }; fields_set?: Record<string, { from: unknown; to: unknown }>; would_fail?: boolean; error?: string } }
interface Look { matched: number; would_update: number; would_skip: number; would_fail: number; preview: Planned[] }
interface Done { updated: number; skipped: number; errors: Array<{ file_path: string; error: string }>; operation_id?: string }

/** Which notes: a list, or the filters of a query. */
export type Which = { ids: readonly string[] } | { query: object };
const calls = (which: Which): object[] => {
  if ('query' in which) return [which.query];
  return Array.from({ length: Math.ceil(which.ids.length / AT_ONCE) }, (_, i) => ({ node_ids: which.ids.slice(i * AT_ONCE, (i + 1) * AT_ONCE) }));
};

export async function lookAt(which: Which, change: object): Promise<Look> {
  const all: Look = { matched: 0, would_update: 0, would_skip: 0, would_fail: 0, preview: [] };
  for (const query of calls(which)) {
    const { data } = await engine.run<Look>('update-node', { query, ...change, dry_run: true, confirm_large_batch: true });
    for (const key of ['matched', 'would_update', 'would_skip', 'would_fail'] as const) all[key] += data[key] ?? 0;
    all.preview.push(...(data.preview ?? []));
  }
  return all;
}

/** Makes the change, in as many calls as it takes, each its own undo entry. A call that fails leaves those before it done, and says so. */
export async function changeAll(which: Which, change: object): Promise<{ updated: number; failed: Done['errors']; operations: string[]; stopped?: unknown }> {
  const all = { updated: 0, failed: [] as Done['errors'], operations: [] as string[] };
  for (const query of calls(which)) {
    try {
      const { data } = await engine.run<Done>('update-node', { query, ...change, dry_run: false, confirm_large_batch: true });
      all.updated += data.updated ?? 0;
      all.failed.push(...(data.errors ?? []));
      if (data.operation_id) all.operations.push(data.operation_id);
    } catch (error) {
      if (all.operations.length === 0) throw error;
      return { ...all, stopped: error };
    }
  }
  return all;
}

/** What went wrong with some of the notes, with the first reason; empty when nothing did. */
export function failedWords(failed: ReadonlyArray<{ file_path: string; error: string }>): string {
  const [first] = failed;
  return first ? `${counted(failed.length, 'node')} could not be changed. ${noteTitle(first.file_path)}: ${first.error}` : '';
}

const SHOWN = 100;

/** One change on many notes: what it would do to each, then the change, with an undo. */
export function ChangeAll({ title, action, which, change, said, onClose, onDone }: { title: string; action: string; which: Which; change: object; /** After the count: "3 notes are recipes now." */ said: (notes: string) => string; onClose: () => void; onDone?: () => void }) {
  const [look, setLook] = useState<Look | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    lookAt(which, change).then((found) => { if (live) setLook(found); }, (failure: unknown) => { if (live) setError(schemaTrouble(failure)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- looked at once, when the dialog opens
  }, []);
  const go = (): void => {
    setBusy(true);
    changeAll(which, change).then((done) => {
      wrote(`${said(counted(done.updated, 'node'))}${done.stopped ? ` Then it stopped: ${schemaTrouble(done.stopped)}` : ''}`, done.operations);
      if (done.failed.length > 0) sayTrouble(failedWords(done.failed));
      onClose();
      onDone?.();
    }, (failure: unknown) => { setError(schemaTrouble(failure)); setBusy(false); });
  };
  return (
    <Dialog title={title} onClose={onClose} keep={busy} wide>
      <div className="wa-form">
        {!look ? !error && <Loading>Checking what would change…</Loading> : (
          <>
            <p>{look.would_update === 0 ? 'No node would change.' : `${counted(look.would_update, 'node changes', 'nodes change')}.`}{look.would_skip > 0 && ` ${count(look.would_skip)} ${look.would_skip === 1 ? 'needs' : 'need'} no change.`}{look.would_fail > 0 && ` ${count(look.would_fail)} can’t be changed.`}</p>
            {look.preview.length > 0 && <div className="wa-card wa-choices">{look.preview.slice(0, SHOWN).map((note) => <Row key={note.node_id} title={<Link className="wa-link" to={noteHref({ nodeId: note.node_id })}>{note.title ?? note.file_path}</Link>} note={note.changes.would_fail ? note.changes.error ?? 'Can’t be changed' : note.changes.path_changed ? `${note.changes.path_changed.from || 'the top of the vault'} → ${note.changes.path_changed.to || 'the top of the vault'}` : note.file_path} />)}{look.preview.length > SHOWN && <Quiet>And {count(look.preview.length - SHOWN)} more.</Quiet>}</div>}
          </>
        )}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="primary" disabled={busy || !look || look.would_update === 0} onClick={go}>{busy ? 'Working…' : action}</Button></div>
      </div>
    </Dialog>
  );
}
