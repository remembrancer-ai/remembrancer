import { useEffect, useState, type ReactNode } from 'react';
import { wrote } from '../lib/toasts.js';
import { Button, Dialog, Loading, Trouble } from '../ui/parts.js';
import { schemaTrouble, type Changed } from './schema.js';

/** Says what a change would do, from a look that writes nothing, then does it. */
export function Confirm({ title, action, danger, look, act, said, onClose, onDone }: {
  title: string; action: string; danger?: boolean;
  /** What will happen, one line each. */
  look: () => Promise<ReactNode>;
  act: () => Promise<Changed | void>;
  said: string; onClose: () => void; onDone?: () => void;
}) {
  const [found, setFound] = useState<ReactNode>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let live = true;
    look().then((lines) => { if (live) setFound(lines); }, (failure: unknown) => { if (live) setError(schemaTrouble(failure)); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
    // Looked at once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const go = (): void => {
    setBusy(true);
    setError(null);
    act().then((done) => { wrote(said, done?.operation_id); onClose(); onDone?.(); }, (failure: unknown) => { setError(schemaTrouble(failure)); setBusy(false); });
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="wa-form">
        {found === null && !error ? <Loading>Checking what would change…</Loading> : found}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look={danger ? 'danger' : 'primary'} disabled={busy || found === null} onClick={go}>{action}</Button></div>
      </div>
    </Dialog>
  );
}

export function Lines({ children }: { children: Array<string | false | null | undefined> }) {
  return <>{children.map((line) => line && <p key={line}>{line}</p>)}</>;
}
