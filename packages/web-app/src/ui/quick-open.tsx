import { useEffect, useState } from 'react';
import { go, href } from '../lib/router.js';
import { openNote } from '../lib/vault.js';
import { Icon } from './icon.js';
import { NotePicker } from './note-picker.js';

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The search box over every page: a note by its name, or everything by what it says. */
export function QuickOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const keys = (event: KeyboardEvent): void => {
      if ((mac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') { event.preventDefault(); setOpen(true); }
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, []);
  return (
    <>
      <button type="button" className="wa-search" onClick={() => setOpen(true)}><Icon name="search" /><span>Find a note…</span><kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd></button>
      {open && <NotePicker title="Find a note" placeholder="Part of its name" onClose={() => setOpen(false)} onPick={(note) => { setOpen(false); openNote({ nodeId: note.id }); }}
        last={{ label: (text: string) => <>Search everything for “{text}”</>, run: (text: string) => { setOpen(false); go(href('search', { q: text })); } }} />}
    </>
  );
}
