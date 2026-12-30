import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Icon } from '../Icon.js';
import { useHeldKeys } from './held-keys.js';
import { useFloatingMenu } from './use-floating-menu.js';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  /** Shown, but it can't be chosen. */
  disabled?: boolean;
  /** The heading it stands under, together with its neighbors of the same group. */
  group?: string;
}

export interface SelectProps<V extends string = string> {
  /** What is chosen here, for a screen reader. */
  label: string;
  /** Of the button, for a label that stands elsewhere. */
  id?: string;
  value: V;
  options: ReadonlyArray<SelectOption<V>>;
  onChange: (value: V) => void;
  /** Shown while the value is none of the options. */
  placeholder?: string;
  /** For the place it stands in; the look of the menu is the same everywhere. */
  className?: string;
  title?: string | undefined;
  disabled?: boolean;
  autoFocus?: boolean;
}

/** How long letters typed one after the other count as one word. */
const WORD_MS = 700;
const PAGE = 10;

/** The next option that starts with what was typed. One letter pressed again goes on to the next one with it. */
function findOption(options: ReadonlyArray<SelectOption>, typed: string, from: number): number {
  const word = typed.toLowerCase();
  const again = [...word].every((letter) => letter === word[0]);
  const start = again ? from + 1 : from;
  const text = again ? word[0]! : word;
  for (let i = 0; i < options.length; i += 1) {
    const at = (start + i + options.length) % options.length;
    if (!options[at]!.disabled && options[at]!.label.trim().toLowerCase().startsWith(text)) return at;
  }
  return -1;
}

/** Where a key leads: `to`, or the nearest option beyond it that can be chosen, or else the nearest on this side. */
function reach(options: ReadonlyArray<SelectOption>, to: number, way: 1 | -1): number {
  const start = Math.max(0, Math.min(options.length - 1, to));
  for (const step of [way, -way]) for (let at = start; at >= 0 && at < options.length; at += step) if (!options[at]!.disabled) return at;
  return -1;
}

/**
 * One choice out of a list (#1017): a button that says what is chosen, and a menu in the panel's own look.
 * It replaces the browser's `<select>`, whose list is drawn by the system in colors no theme reaches. The
 * keys are the ones a `<select>` has: the arrows, Home, End and typing the start of a name move through the
 * list, Enter and Space open it and choose, Tab chooses and goes on, Escape closes it and nothing else.
 */
export function Select<V extends string>({ label, id, value, options, onChange, placeholder, className, title, disabled, autoFocus }: SelectProps<V>) {
  const chosen = options.findIndex((option) => option.value === value);
  /** Where the keys are in the open list; null while it is closed. */
  const [at, setAt] = useState<number | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const typed = useRef({ word: '', when: 0 });
  const listId = useId();
  const open = at !== null;

  const show = (index = chosen === -1 ? reach(options, 0, 1) : chosen): void => { if (options.length > 0) setAt(index); };
  const close = (): void => setAt(null);
  const choose = (index: number): void => {
    const option = options[index];
    if (option?.disabled && index !== chosen) return;
    close();
    if (option && option.value !== value) onChange(option.value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const { key } = event;
    if (event.ctrlKey || event.metaKey) return;
    const handled = (): void => { event.preventDefault(); event.stopPropagation(); };
    const last = options.length - 1;
    const letter = key.length === 1 && !event.altKey && (key !== ' ' || (typed.current.word !== '' && event.timeStamp - typed.current.when < WORD_MS));
    if (letter) {
      handled();
      const word = event.timeStamp - typed.current.when < WORD_MS ? typed.current.word + key : key;
      typed.current = { word, when: event.timeStamp };
      const found = findOption(options, word, at ?? chosen);
      show(found === -1 ? at ?? undefined : found);
      return;
    }
    typed.current.word = '';
    if (at === null) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') { handled(); show(); }
      return;
    }
    if (key === 'Tab') { choose(at); return; }
    if (key === 'Enter' || key === ' ') { handled(); choose(at); return; }
    if (key === 'Escape' || (key === 'ArrowUp' && event.altKey)) { handled(); close(); return; }
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + PAGE, PageUp: at - PAGE, Home: 0, End: last }[key];
    if (next === undefined) return;
    handled();
    setAt(reach(options, next, key === 'ArrowUp' || key === 'PageUp' || key === 'End' ? -1 : 1));
  };

  return (
    <span className={`vs${className ? ` ${className}` : ''}`}>
      <button
        ref={button}
        id={id}
        type="button"
        className="vs-btn"
        role="combobox"
        aria-label={label}
        value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${at}` : undefined}
        title={title}
        disabled={disabled}
        autoFocus={autoFocus}
        // Safari gives a pressed button no focus, and the keys need it.
        onClick={() => { button.current?.focus(); if (open) close(); else show(); }}
        onKeyDown={onKeyDown}
        // Some browsers press a button when Space is let go of, whatever was done with the key going down.
        onKeyUp={(event) => { if (event.key === ' ') event.preventDefault(); }}
        onBlur={close}
      >
        <span className="vs-value">{options[chosen]?.label ?? placeholder ?? value}</span>
        <Icon name="down" className="vs-caret" />
      </button>
      {open && <SelectMenu id={listId} label={label} options={options} chosen={chosen} at={at} anchor={button} onMove={setAt} onChoose={choose} onClose={close} />}
    </span>
  );
}

function SelectMenu({ id, label, options, chosen, at, anchor, onMove, onChoose, onClose }: {
  id: string; label: string; options: ReadonlyArray<SelectOption>; chosen: number; at: number;
  anchor: RefObject<HTMLButtonElement | null>;
  onMove: (index: number) => void; onChoose: (index: number) => void; onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  // At least as wide as what it opened from: before it is placed, which measures it.
  useLayoutEffect(() => { menu.current!.style.minWidth = `${anchor.current?.offsetWidth ?? 0}px`; }, [anchor]);
  useFloatingMenu(anchor, menu);
  useLayoutEffect(() => { menu.current?.querySelectorAll('[role=option]')[at]?.scrollIntoView?.({ block: 'nearest' }); }, [at]);
  useHeldKeys(true);
  const closing = useRef(onClose);
  closing.current = onClose;
  useEffect(() => {
    const down = (event: PointerEvent): void => {
      const on = event.target as Node;
      if (!menu.current?.contains(on) && !anchor.current?.contains(on)) closing.current();
    };
    // The window it stands in: Obsidian can put a panel in one of its own.
    const page = menu.current!.ownerDocument;
    page.addEventListener('pointerdown', down);
    return () => page.removeEventListener('pointerdown', down);
  }, [anchor]);
  const groups: Array<{ name: string | undefined; from: number; to: number }> = [];
  options.forEach((option, i) => {
    const last = groups.at(-1);
    if (last && last.name === option.group) last.to = i + 1; else groups.push({ name: option.group, from: i, to: i + 1 });
  });
  return (
    // The focus stays on the button. A press in here must not take it, and must not count as a press on a
    // label around the two, which would press the button again.
    <div ref={menu} id={id} className="vs-menu" popover="manual" role="listbox" aria-label={label}
      onMouseDown={(event) => event.preventDefault()} onClick={(event) => event.preventDefault()}>
      {groups.map(({ name, from, to }) => {
        const entries = options.slice(from, to).map((option, n) => {
          const i = from + n;
          return (
            <div key={option.value} id={`${id}-${i}`} data-value={option.value} role="option" aria-selected={i === chosen} aria-disabled={option.disabled || undefined}
              className={`vs-option${i === at ? ' is-at' : ''}`} onMouseMove={() => { if (i !== at && !option.disabled) onMove(i); }} onClick={() => onChoose(i)}>
              <span className="vs-option-label">{option.label}</span>
              {i === chosen && <Icon name="check" />}
            </div>
          );
        });
        return name === undefined ? <Fragment key={from}>{entries}</Fragment>
          : <div key={from} role="group" aria-label={name}><div className="vs-group" aria-hidden>{name}</div>{entries}</div>;
      })}
    </div>
  );
}
