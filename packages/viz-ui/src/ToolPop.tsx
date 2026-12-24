import type { ReactNode } from 'react';
import { Icon } from './icon.js';

/** What a toolbar button opens: a box under it, or on a phone a sheet that rises from the bottom of the
 *  screen, with its name, a way out, and room for `clear` beside it and `done` below. */
export function ToolPop({ phone, name, label = name, role = 'dialog', className, onClose, clear, done, children }: {
  phone?: boolean; name: string; label?: string; role?: 'dialog' | 'menu'; className: string; onClose: () => void;
  clear?: ReactNode; done?: ReactNode; children: ReactNode;
}) {
  if (!phone) return <div className={`viz-pop ${className}`} role={role} aria-label={label}>{children}</div>;
  return (
    <>
      <div className="viz-scrim" onClick={onClose} />
      <div className="viz-sheet" role="dialog" aria-modal="true" aria-label={label}>
        <div className="viz-sheet-head"><strong>{name}</strong>{clear}<button type="button" className="viz-tb-btn viz-tb-icon" aria-label="Close" title="Close" onClick={onClose}><Icon name="b-x" /></button></div>
        <div className={`viz-sheet-in ${className}`}>{children}</div>
        {done && <div className="viz-sheet-foot">{done}</div>}
      </div>
    </>
  );
}
