import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { useDismissOnOutside } from '@vault/viz-ui';
import { usePhone } from '../lib/phone.js';
import { Icon, type Glyph } from './icon.js';
import { Link } from './link.js';

export type Look = 'ghost' | 'outline' | 'primary' | 'danger';
interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  icon?: Glyph;
  look?: Look;
  /** Says a menu opens. */
  caret?: boolean;
  /** Icon-only: what it does, for the tooltip and screen readers. */
  label?: string;
  pressed?: boolean;
  submit?: boolean;
}

export function Button({ icon, look = 'ghost', caret, label, pressed, submit, className = '', children, ...rest }: ButtonProps) {
  return (
    <button type={submit ? 'submit' : 'button'} className={`wa-btn is-${look}${children === undefined ? ' is-icon' : ''} ${className}`}
      aria-label={children === undefined ? label : undefined} title={label} aria-pressed={pressed} {...rest}>
      {icon && <Icon name={icon} />}{children}{caret && <Icon name="down" size={14} className="wa-caret" />}
    </button>
  );
}

export function ButtonLink({ to, icon, look = 'ghost', label, children }: { to: string; icon?: Glyph; look?: Look; label?: string; children?: ReactNode }) {
  return <Link to={to} className={`wa-btn is-${look}${children === undefined ? ' is-icon' : ''}`} aria-label={children === undefined ? label : undefined} title={label}>{icon && <Icon name={icon} />}{children}</Link>;
}

export type Tone = 'todo' | 'progress' | 'blocked' | 'done';

/** A state, in the look of a status label (`.spill` in @vault/viz-ui), or with no tone a plain word such as a type. */
export function Pill({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`wa-pill${tone ? ` is-${tone}` : ''}`}>{tone && <span className={`wa-dot is-${tone}`} />}{children}</span>;
}

export function Chip({ on, onClick, children, label }: { on?: boolean; onClick?: () => void; children: ReactNode; label?: string }) {
  return <button type="button" className={`wa-chip${on ? ' is-on' : ''}`} aria-pressed={on ?? false} aria-label={label} onClick={onClick}>{children}</button>;
}

/** A filter that is on, and the way to take it off. */
export function FilterChip({ children, onRemove }: { children: string; onRemove: () => void }) {
  return <button type="button" className="wa-chip is-on" aria-label={`Remove the filter ${children}`} title="Remove this filter" onClick={onRemove}>{children}<Icon name="close" size={13} /></button>;
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className="wa-switch" onClick={() => onChange(!on)} />;
}

export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const share = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return <div className="wa-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}><div style={{ width: `${share}%` }} /></div>;
}

export function Card({ title, icon, actions, children, className = '' }: { title: ReactNode; icon?: Glyph; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`wa-card ${className}`}>
      <header className="wa-card-head">{icon && <Icon name={icon} className="wa-faint" />}<h2>{title}</h2>{actions}</header>
      {children}
    </section>
  );
}

export function Stat({ label, value, note, to }: { label: string; value: ReactNode; note?: ReactNode; to?: string }) {
  const body = <><span className="wa-dim">{label}</span><strong>{value}</strong><span className="wa-dim">{note ?? '\u00a0'}</span></>;
  return to ? <Link to={to} className="wa-stat">{body}</Link> : <div className="wa-stat">{body}</div>;
}

/** One line of a list: what it is, a quieter second line, and what can be done. With `to`, a button named
 *  `action` leads there; on a phone the whole line does. */
export function Row({ icon, title, note, to, action, children }: { icon?: Glyph; title: ReactNode; note?: ReactNode; to?: string; action?: string; children?: ReactNode }) {
  const phone = usePhone();
  const what = <>{icon && <Icon name={icon} className="wa-faint" />}<div className="wa-row-text"><div>{title}</div>{note !== undefined && note !== null && note !== '' && <div className="wa-note">{note}</div>}</div></>;
  if (phone && to !== undefined) return <Link to={to} className="wa-row">{what}<Icon name="right" className="wa-faint" /></Link>;
  return (
    <div className="wa-row">
      {what}
      {(children || to !== undefined) && <div className="wa-row-actions">{children}{to !== undefined && <ButtonLink look="outline" to={to}>{action}</ButtonLink>}</div>}
    </div>
  );
}

/** One thing in a list on a phone, where a table has no room: its name, then one quiet line. All of it opens the thing. */
export function Item({ title, to, onClick, children }: { title: ReactNode; to?: string; onClick?: () => void; children?: ReactNode }) {
  const what = <><span>{title}</span><span className="wa-item-line">{children}</span></>;
  return to !== undefined ? <Link to={to} className="wa-item">{what}</Link> : <button type="button" className="wa-item" onClick={onClick}>{what}</button>;
}

/** A name and its value, as a property list shows them. */
export function Pair({ name, children }: { name: ReactNode; children: ReactNode }) {
  return <div className="wa-pair"><dt>{name}</dt><dd>{children}</dd></div>;
}

export function Section({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return <section className="wa-section"><header><h3>{title}</h3>{actions}</header>{children}</section>;
}

export function Quiet({ children }: { children: ReactNode }) { return <p className="wa-quiet">{children}</p>; }

export function Trouble({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return <div className="wa-trouble" role="alert"><Icon name="alert" size={14} /><span>{children}</span>{retry && <Button onClick={retry}>Try again</Button>}</div>;
}

export function Loading({ children = 'Reading…' }: { children?: ReactNode }) {
  return <p className="wa-quiet" role="status"><span className="wa-spinner" />{children}</p>;
}

/** The usual three states of something read: waiting, failed, and there. */
export function Shown<T>({ read, children, empty }: {
  read: { data: T | undefined; error: string | null; loading: boolean; reload: () => void };
  children: (data: T) => ReactNode;
  empty?: (data: T) => ReactNode | false;
}) {
  if (read.data === undefined) return read.error ? <Trouble retry={read.reload}>{read.error}</Trouble> : read.loading ? <Loading /> : null;
  const nothing = empty?.(read.data);
  return <>{read.error && <Trouble retry={read.reload}>{read.error}</Trouble>}{nothing ? <Quiet>{nothing}</Quiet> : children(read.data)}</>;
}

/** A dialog over the page. Escape and a click outside close it, unless `keep` says work is unsaved or running. */
export function Dialog({ title, onClose, children, wide, keep }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; keep?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current, before = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal?.();
    // The browser would focus the first control, which is Close: Enter would then dismiss what was typed.
    (dialog?.querySelector<HTMLElement>('.wa-form :is(input, textarea, select):not([type=hidden])') ?? dialog?.querySelector<HTMLElement>('h2'))?.focus();
    return () => {
      dialog?.close?.();
      // Back to the text or the button it was opened from: taken off the page while open, a dialog leaves the focus nowhere.
      if (before instanceof HTMLElement && before.isConnected && (document.activeElement === null || document.activeElement === document.body)) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={ref} className={`wa-dialog${wide ? ' is-wide' : ''}`} aria-labelledby={heading}
      onCancel={(event) => { event.preventDefault(); if (!keep) onClose(); }}
      // A browser takes only so many refusals: pressed again, Escape closes it whatever the page says. What is still open here is shown again.
      onClose={() => { if (ref.current && !ref.current.open) ref.current.showModal(); }}
      onMouseDown={(event) => { if (event.target === ref.current && !keep) onClose(); }}>
      <div className="wa-dialog-body">
        <header><h2 id={heading} tabIndex={-1}>{title}</h2><Button icon="close" label="Close" onClick={onClose} /></header>
        {children}
      </div>
    </dialog>
  );
}

/** Moves through a long list a page at a time; nothing when it fits on one. */
export function Pager({ offset, page, total, onChange }: { offset: number; page: number; total: number; onChange: (offset: number) => void }) {
  if (total <= page && offset === 0) return null;
  const n = (value: number): string => value.toLocaleString('en-US');
  return (
    <div className="wa-actions is-start wa-pager">
      <Button disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - page))}>Back</Button>
      <span className="wa-dim">{n(Math.min(offset + 1, total))} to {n(Math.min(offset + page, total))} of {n(total)}</span>
      <Button disabled={offset + page >= total} onClick={() => onChange(offset + page)}>Next</Button>
    </div>
  );
}

/** A button that opens a few controls under it. Escape and a click elsewhere close it. */
export function Popover({ button, label, icon, look, caret, pressed, badge, align = 'left', children }: {
  button: ReactNode; label: string; icon?: Glyph; look?: Look; caret?: boolean; pressed?: boolean; /** A count on the button: how many are set. */ badge?: number; align?: 'left' | 'right'; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const phone = usePhone();
  const ref = useRef<HTMLDivElement>(null);
  // Leaving a box inside is what saves what was typed in it, so it is left before it goes away.
  const dismiss = (): void => { if (ref.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur(); setOpen(false); };
  useDismissOnOutside(ref, open, dismiss);
  const leave = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    setOpen(false);
    ref.current?.querySelector('button')?.focus();
  };
  return (
    <div className="wa-menu" ref={ref} onKeyDown={leave}>
      <Button icon={icon} look={look} caret={caret} pressed={pressed} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>{button}{badge ? <span className="wa-badge">{badge}</span> : null}</Button>
      {open && !phone && <div className={`wa-pop wa-popover is-${align}`} role="dialog" aria-label={label}>{children(() => setOpen(false))}</div>}
      {/* A phone has no room beside the button: the same rises from the bottom of the screen. */}
      {open && phone && <><div className="wa-scrim is-over" onClick={dismiss} /><div className="wa-sheet" role="dialog" aria-modal="true" aria-label={label}>
        <header><h2>{label}</h2><Button icon="close" label="Close" onClick={dismiss} /></header>{children(() => setOpen(false))}</div></>}
    </div>
  );
}

export interface MenuItem { label: ReactNode; icon?: Glyph; danger?: boolean; disabled?: boolean; checked?: boolean; run: () => void }

export function Menu({ button, items, label, look, icon, align = 'left' }: { button?: ReactNode; items: MenuItem[]; label: string; look?: Look; icon?: Glyph; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismissOnOutside(ref, open, () => setOpen(false));
  const close = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    setOpen(false);
    ref.current?.querySelector('button')?.focus();
  };
  return (
    <div className="wa-menu" ref={ref} onKeyDown={close}>
      <Button icon={icon} look={look} caret={button !== undefined} label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{button}</Button>
      {open && (
        <div className={`wa-pop is-${align}`} role="menu" aria-label={label}>
          {items.map((item, i) => (
            <button key={i} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} disabled={item.disabled}
              className={`wa-menu-item${item.danger ? ' is-danger' : ''}`} onClick={() => { setOpen(false); item.run(); }}>
              {item.icon && <Icon name={item.icon} />}<span>{item.label}</span>{item.checked && <Icon name="check" size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs, label }: { value: T; onChange: (value: T) => void; tabs: ReadonlyArray<{ id: T; label: ReactNode; icon?: Glyph }>; label: string }) {
  return (
    <div className="wa-tabs" role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" role="tab" aria-selected={tab.id === value} className={`wa-btn is-ghost${tab.id === value ? ' is-on' : ''}`} onClick={() => onChange(tab.id)}>
          {tab.icon && <Icon name={tab.icon} size={15} />}{tab.label}
        </button>
      ))}
    </div>
  );
}
