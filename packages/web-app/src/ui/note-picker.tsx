import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useRead } from '../lib/data.js';
import type { NodeRow } from '../lib/types.js';
import { findByAnyName, findNotes, type NamedRow } from '../note/find.js';
import { Icon } from './icon.js';
import { Dialog, Quiet, Trouble } from './parts.js';

/** Finds a note by name: arrow keys and Enter, or a click. `last` is one more choice under the notes. */
export function NotePicker({ title, placeholder, anyName = false, leaveOut, kinds, only, last, onPick, onClose }: {
  title: string; placeholder: string; /** Finds a node by its other names too, out of every node. */ anyName?: boolean; leaveOut?: (note: NodeRow) => boolean; /** Only notes of one of these kinds. */ kinds?: readonly string[]; /** The notes to offer, out of all that match. */ only?: (note: NodeRow) => boolean;
  last?: { label: (text: string) => ReactNode; run: (text: string) => void };
  onPick: (note: NodeRow) => void; onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [asked, setAsked] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { const timer = setTimeout(() => setAsked(text), 120); return () => clearTimeout(timer); }, [text]);
  const read = useRead<NamedRow[]>(`find:${anyName}:${only ? title : ''}:${kinds?.join() ?? ''}:${asked.trim()}`, async () => ({ data: anyName ? await findByAnyName(asked) : await findNotes(asked, { limit: 12, ...(kinds ? { kinds } : {}), ...(only ? { only } : {}) }), warnings: [] }), { quiet: true });
  const shown = useRef<NamedRow[]>([]);
  if (read.data) shown.current = read.data; // The last answer stays while the next is on its way.
  const notes = shown.current.filter((note) => !leaveOut?.(note));
  const choices = notes.length + (last && text.trim() ? 1 : 0);
  /** Whether what is listed answers what is typed: Enter never takes a note found for an earlier text. */
  const current = text === asked && read.data !== undefined;
  const [entered, setEntered] = useState(false);
  const pick = (index: number): void => { const note = notes[index]; if (note) onPick(note); else if (last && text.trim()) last.run(text.trim()); };
  useEffect(() => { if (entered && current) { setEntered(false); pick(at); } });
  const keys = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = choices === 0 ? 0 : (at + (event.key === 'ArrowDown' ? 1 : -1) + choices) % choices;
      setAt(next);
      list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
    }
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); setEntered(true); }} onKeyDown={keys}>
        <input className="wa-input" aria-label={title} placeholder={placeholder} autoComplete="off" value={text} role="combobox" aria-expanded aria-controls="wa-found" aria-activedescendant={choices > 0 ? `wa-found-${at}` : undefined}
          onChange={(event) => { setText(event.target.value); setAt(0); setEntered(false); }} />
        {read.error && <Trouble retry={read.reload}>{read.error}</Trouble>}
        <div className="wa-choices" id="wa-found" role="listbox" aria-label="Nodes" ref={list}>
          {notes.map((note, i) => (
            <button key={note.id} id={`wa-found-${i}`} type="button" role="option" aria-selected={i === at} className={`wa-menu-item${i === at ? ' is-on' : ''}`} onMouseMove={() => setAt(i)} onClick={() => onPick(note)}>
              <Icon name="file" /><span>{note.as !== undefined && <>{note.as} <span className="wa-faint">→</span> </>}{note.title ?? note.file_path}</span><span className="wa-faint">{note.types.join(', ') || note.file_path.split('/').slice(0, -1).join('/')}</span></button>
          ))}
          {last && text.trim() && <button type="button" id={`wa-found-${notes.length}`} role="option" aria-selected={at === notes.length} className={`wa-menu-item${at === notes.length ? ' is-on' : ''}`} onMouseMove={() => setAt(notes.length)} onClick={() => last.run(text.trim())}><Icon name="search" /><span>{last.label(text.trim())}</span></button>}
        </div>
        {read.data && notes.length === 0 && <Quiet>No nodes match.</Quiet>}
      </form>
    </Dialog>
  );
}
