import { useEffect } from 'react';
import { go, href } from '../lib/router.js';
import { openNote } from '../lib/vault.js';
import { Icon } from './icon.js';
import { NotePicker } from './note-picker.js';

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

export function QuickOpenButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="wa-search" onClick={onClick}><Icon name="search" /><span>Find a node…</span><kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd></button>;
}

/** The search box over every page: a note by its name, or everything by what it says. It stands outside the
 *  menu, which a phone hides with all that is in it. `onGo`: something was picked, the page already open included. */
export function QuickOpen({ open, onOpen, onClose, onGo }: { open: boolean; onOpen: () => void; onClose: () => void; onGo: () => void }) {
  useEffect(() => {
    const keys = (event: KeyboardEvent): void => {
      if ((mac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') { event.preventDefault(); onOpen(); }
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, [onOpen]);
  return open ? <NotePicker title="Find a node" placeholder="Part of its name" onClose={onClose} onPick={(note) => { onGo(); openNote({ nodeId: note.id }); }}
    last={{ label: (text: string) => <>Search everything for “{text}”</>, run: (text: string) => { onGo(); go(href('search', { q: text })); } }} /> : null;
}
