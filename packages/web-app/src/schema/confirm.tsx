import { useEffect, useState, type ReactNode } from 'react';
import { wrote } from '../lib/toasts.js';
import { Button, Dialog, Loading, Trouble } from '../ui/parts.js';
import { Refused } from './refused.js';
import type { Changed } from './schema.js';

/** Says what a change would do, from a look that writes nothing, then does it. */
export function Confirm({ title, action, danger, known, look, act, said, ready = true, refused = (error) => <Refused error={error} />, children, onClose, onDone }: {
  title: string; action: string; danger?: boolean;
  /** False while something under what will happen is still to be picked. */
  ready?: boolean;
  refused?: (error: unknown) => ReactNode; children?: ReactNode;
  /** What can be said before the look answers. */
  known?: ReactNode;
  /** What will happen, one line each. */
  look: () => Promise<ReactNode>;
  act: () => Promise<Changed | void>;
  said: string; onClose: () => void;
  /** Can answer what to do once the change was undone from the message that says it was made. */
  onDone?: () => void | (() => void);
}) {
  const [found, setFound] = useState<ReactNode>(null);
  const [error, setError] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let live = true;
    look().then((lines) => { if (live) setFound(lines); }, (failure: unknown) => { if (live) setError(refused(failure)); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
    // Looked at once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const go = (): void => {
    setBusy(true);
    setError(null);
    act().then((done) => {
      onClose();
      const undone = onDone?.();
      wrote(said, done?.operation_id, undefined, typeof undone === 'function' ? undone : undefined);
    }, (failure: unknown) => { setError(refused(failure)); setBusy(false); });
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="wa-form">
        {known}
        {found === null && !error ? <Loading>Checking what would change…</Loading> : found}
        {children}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look={danger ? 'danger' : 'primary'} disabled={busy || found === null || !ready} onClick={go}>{action}</Button></div>
      </div>
    </Dialog>
  );
}

export function Lines({ children }: { children: Array<string | false | null | undefined> }) {
  return <>{children.map((line) => line && <p key={line}>{line}</p>)}</>;
}
