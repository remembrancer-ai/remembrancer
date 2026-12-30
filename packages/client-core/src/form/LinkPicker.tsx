import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useHeldKeys } from '@vault/chat-ui/select';
import { linkName } from '@vault/viz-ui';

/** A note offered for a link field. */
export interface NoteCandidate {
  /** The link as it is written into the field: `[[Note]]`, with a folder when the name is shared. */
  link: string;
  /** The note's name. */
  label: string;
  /** Its folder, to tell namesakes apart; empty at the vault's root. */
  folder: string;
}

/** A written link's target, without brackets or what it shows. */
const targetOf = (link: string): string => link.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0]!.trim();

/**
 * A link field of the task dialog (#814): the notes picked, each removable, and a box that lists
 * matching notes as the user types. Arrow keys move through the list, Enter picks; Enter on text no
 * note matches links to a note of that name, as typing `[[Name]]` in a note would. `search` may answer
 * at once (the plugin asks Obsidian) or later (the web app asks the Engine): Enter pressed before the
 * answer waits for it, so it never picks a note found for an earlier text.
 */
export function LinkPicker({ label, value, many, search, onChange }: {
  label: string;
  /** The links picked, as written (`[[Note]]`). */
  value: readonly string[];
  many: boolean;
  search(text: string): NoteCandidate[] | Promise<NoteCandidate[]>;
  onChange(next: string[]): void;
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  /** The last answer, and what it answers: it stays in view until the next. */
  const [found, setFound] = useState<{ text: string; notes: NoteCandidate[] } | null>(null);
  const [entered, setEntered] = useState(false);
  const ask = useRef(search);
  ask.current = search;
  useEffect(() => {
    if (!open) return undefined;
    const answer = ask.current(text);
    if (Array.isArray(answer)) { setFound({ text, notes: answer }); return undefined; }
    let live = true;
    const took = (notes: NoteCandidate[]) => { if (live) setFound({ text, notes }); };
    answer.then(took, () => took([]));
    return () => { live = false; };
  }, [open, text]);
  const picked = new Set(value.map(targetOf));
  const options = open ? (found?.notes ?? []).filter(option => !picked.has(targetOf(option.link))) : [];
  useHeldKeys(options.length > 0);
  const active = Math.min(at, Math.max(options.length - 1, 0));

  const pick = (link: string) => {
    setEntered(false);
    onChange(many ? [...value, link] : [link]);
    setText('');
    setAt(0);
    setOpen(many);
    if (many) input.current?.focus();
  };
  /** Take the note the list is at, else link to one of the name typed. */
  const enter = () => {
    const option = options[active];
    const typed = text.trim();
    if (option !== undefined || typed !== '') pick(option?.link ?? `[[${typed}]]`);
  };
  useEffect(() => { if (entered && found?.text === text) enter(); });
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt(Math.min(active + 1, Math.max(options.length - 1, 0))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(active - 1, 0)); }
    else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      if (!open || (options.length === 0 && text.trim() === '')) return;
      e.preventDefault();
      e.stopPropagation();
      if (found?.text === text) enter(); else setEntered(true);
    } else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    else if (e.key === 'Backspace' && text === '' && value.length > 0) onChange(value.slice(0, -1));
  };

  return (
    <div className="vt-links">
      {value.map(link => (
        <span key={link} className="vt-link" title={targetOf(link)}>
          {linkName(targetOf(link))}
          <button type="button" className="vt-link-x" aria-label={`Remove ${linkName(targetOf(link))}`}
            onClick={() => onChange(value.filter(other => other !== link))}>×</button>
        </span>
      ))}
      {(many || value.length === 0) && (
        <span className="vt-links-box">
          <input ref={input} type="text" className="vt-input" role="combobox" aria-label={label} aria-expanded={options.length > 0}
            aria-controls={listId} aria-autocomplete="list" value={text} placeholder="Find a node…"
            onChange={e => { setText(e.target.value); setOpen(true); setAt(0); setEntered(false); }}
            onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); setEntered(false); }} onKeyDown={onKeyDown} />
          {options.length > 0 && (
            <ul id={listId} className="vt-options" role="listbox">
              {options.map((option, i) => (
                // mousedown, not click: the box loses focus (and closes the list) before a click lands.
                <li key={option.link} role="option" aria-selected={i === active} className={`vt-option${i === active ? ' is-active' : ''}`}
                  onMouseDown={e => { e.preventDefault(); pick(option.link); }}>
                  <span className="vt-option-name">{option.label}</span>
                  {option.folder !== '' && <span className="vt-option-folder">{option.folder}</span>}
                </li>
              ))}
            </ul>
          )}
        </span>
      )}
    </div>
  );
}
