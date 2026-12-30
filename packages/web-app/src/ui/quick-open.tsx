import { writeNext } from '../lib/cursor.js';
import { go, href } from '../lib/router.js';
import { keyText, SHORTCUTS, shownKeys } from '../lib/shortcuts.js';
import { openNote } from '../lib/vault.js';
import { Icon } from './icon.js';
import { NotePicker } from './note-picker.js';

export function QuickOpenButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="wa-search" onClick={onClick}><Icon name="search" /><span>Find a node…</span><kbd>{keyText(shownKeys(SHORTCUTS.find)[0]!)}</kbd></button>;
}

/** The search box over every page: a note by its name, or everything by what it says. It stands outside the
 *  menu, which a phone hides with all that is in it. `onGo`: something was picked, the page already open included. */
export function QuickOpen({ open, onClose, onGo }: { open: boolean; onClose: () => void; onGo: () => void }) {
  return open ? <NotePicker title="Find a node" placeholder="Part of its name" anyName onClose={onClose} onPick={(note) => { onGo(); writeNext(); openNote({ nodeId: note.id }); }}
    last={{ label: (text: string) => <>Search everything for “{text}”</>, run: (text: string) => { onGo(); go(href('search', { q: text })); } }} /> : null;
}
