import { Fragment, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { commandsHere, matching, runCommand, useCommands, useKeys, type Command, type Offer } from '../lib/commands.js';
import { writeNext } from '../lib/cursor.js';
import { useAction } from '../lib/data.js';
import { useMoves } from '../lib/moves.js';
import { go, href, usePlace } from '../lib/router.js';
import { GROUPS, keyText, SHORTCUTS, shownKeys, type Shortcut, type ShortcutId } from '../lib/shortcuts.js';
import { say, sayTrouble } from '../lib/toasts.js';
import { openNote, useVault } from '../lib/vault.js';
import { openDaily } from '../note/daily.js';
import { NewNote } from '../note/dialogs.js';
import { closeTab, newTab, reopenTab, stepTab, tabHref, useTabs } from '../note/tabs.js';
import type { Page } from '../pages/index.js';
import { EditFields } from './chip-menu.js';
import { Icon } from './icon.js';
import { Dialog, Quiet } from './parts.js';

function Keys({ shortcut, all }: { shortcut: Shortcut; all?: boolean }) {
  const keys = shownKeys(shortcut);
  return <span className="wa-keys">{(all ? keys : keys.slice(0, 1)).map((key, i) => <Fragment key={key}>{i > 0 && ' or '}<kbd>{keyText(key)}</kbd></Fragment>)}</span>;
}

/** Everything the app can do from here, found by typing part of its name, as Obsidian's command palette. */
function CommandList({ commands, onPick, onClose }: { commands: readonly Command[]; onPick: (command: Command) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const found = matching(commands, text);
  const keys = (event: KeyboardEvent<HTMLElement>): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || found.length === 0) return;
    event.preventDefault();
    const next = (at + step + found.length) % found.length;
    setAt(next);
    event.currentTarget.querySelector('[role=listbox]')?.children[next]?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <Dialog title="All commands" onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); if (found[at]) onPick(found[at]); }} onKeyDown={keys}>
        <input className="wa-input" aria-label="Find a command" placeholder="Part of a command’s name" autoComplete="off" value={text} role="combobox" aria-expanded aria-controls="wa-commands" aria-activedescendant={found.length > 0 ? `wa-command-${at}` : undefined}
          onChange={(event) => { setText(event.target.value); setAt(0); }} />
        <div className="wa-choices" id="wa-commands" role="listbox" aria-label="Commands">
          {found.map((command, i) => (
            <button key={command.label} id={`wa-command-${i}`} type="button" role="option" aria-selected={i === at} className={`wa-menu-item${i === at ? ' is-on' : ''}`} onMouseMove={() => setAt(i)} onClick={() => onPick(command)}>
              <Icon name={command.icon ?? 'right'} /><span>{command.label}</span><span className="wa-faint">{command.where}</span>{command.id ? <Keys shortcut={SHORTCUTS[command.id]} /> : <span className="wa-keys" />}</button>
          ))}
        </div>
        {found.length === 0 && <Quiet>No commands match.</Quiet>}
      </form>
    </Dialog>
  );
}

const MORE: Partial<Record<Shortcut['group'], ReactNode>> = {
  Writing: <>Type <kbd>[[</kbd> to link a node, <kbd>#</kbd> to give a line a type and make it a node, and <kbd>/</kbd> at the start of a line for headings, lists and tables.</>,
};

function ShortcutList({ onClose }: { onClose: () => void }) {
  const all = Object.entries(SHORTCUTS);
  return (
    <Dialog title="Keyboard shortcuts" wide onClose={onClose}>
      <div className="wa-shortcuts">
        {GROUPS.map((group) => (
          <section key={group} aria-label={group}><h3>{group}</h3>
            <dl>{all.filter(([, shortcut]) => shortcut.group === group).map(([id, shortcut]) => <div key={id}><dt>{shortcut.label}</dt><dd><Keys shortcut={shortcut} all /></dd></div>)}</dl>
            {MORE[group] && <p className="wa-dim">{MORE[group]}</p>}</section>
        ))}
      </div>
    </Dialog>
  );
}

type Shown = 'commands' | 'shortcuts' | 'node' | 'task' | null;

/** What can be done on every page, and the dialogs it opens. `asked`: one the menu of pages opens. */
export function Commands({ pages, onFind, more, asked, onAsked }: { pages: readonly Page[]; onFind: () => void; more: readonly Offer[]; asked: 'commands' | 'shortcuts' | null; onAsked: (asked: null) => void }) {
  const { map: { vault, timeZone } } = useVault();
  const place = usePlace();
  const { tabs, active } = useTabs();
  const { busy, run } = useAction();
  const [own, setOwn] = useState<Shown>(null);
  const [task, setTask] = useState<{ id: string; title: string } | null>(null);
  const shown = own ?? asked;
  const close = (): void => { setOwn(null); onAsked(null); };
  useKeys();
  useMoves();

  const page = place.parts[0] ?? '', onNotes = page === 'note';
  const onScreen = onNotes ? tabs.find((tab) => tab.id === (place.parts[1] ?? null)) : undefined;
  const search = (): void => {
    if (page !== 'search') go(href('search'));
    // The page may still be on its way.
    const look = (tries: number): void => { const box = document.querySelector<HTMLInputElement>('.wa-main form[role=search] input'); if (box) { box.focus(); box.select(); } else if (tries > 0) setTimeout(() => look(tries - 1), 50); };
    look(40);
  };
  const toPage = ({ path }: Page): void => go(path === 'note' ? tabHref(tabs.find((tab) => tab.key === active)) : href(path));
  const withKeys = new Map<string, ShortcutId>([['', 'home'], ['boards', 'boards'], ['chat', 'chat'], ['memory', 'memory'], ['settings', 'settings']]);
  useCommands('Anywhere', [
    { id: 'commands', icon: 'list', run: () => setOwn('commands') },
    { id: 'find', icon: 'file', run: onFind },
    { id: 'search', icon: 'search', run: search },
    { id: 'newNode', icon: 'plus', run: () => setOwn('node') },
    ...(vault.taskType === null ? [] : [{ id: 'newTask' as const, icon: 'check' as const, run: () => setOwn('task') }]),
    { id: 'daily', icon: 'calendar', run: () => { if (!busy) void run(() => openDaily(vault.dailyNoteType, timeZone).catch(sayTrouble)); } },
    { id: 'back', icon: 'left', run: () => history.back() },
    { id: 'forward', icon: 'right', run: () => history.forward() },
    { id: 'shortcuts', icon: 'properties', run: () => setOwn('shortcuts') },
  ], 1);
  useCommands('Tabs', [
    { id: 'newTab', icon: 'plus', run: () => newTab() },
    { id: 'reopenTab', icon: 'undo', run: reopenTab },
    ...(onScreen ? [{ id: 'closeTab' as const, icon: 'close' as const, run: () => { if (onScreen.pinned) say('This tab is pinned. Unpin it to close it.'); else closeTab(onScreen.key, true); } }] : []),
    ...(tabs.length > 0 ? [{ id: 'nextTab' as const, icon: 'right' as const, run: () => stepTab(1, onNotes) }, { id: 'previousTab' as const, icon: 'left' as const, run: () => stepTab(-1, onNotes) }] : []),
  ], 1);
  useCommands('Pages', pages.map((entry): Offer => {
    const id = withKeys.get(entry.path);
    return { icon: entry.icon, run: () => toPage(entry), ...(id ? { id } : { label: `Go to ${entry.label}` }) };
  }), 1);
  useCommands('App', more, 1);

  return (
    <>
      {/* Closed and the focus given back first: what is under a dialog can't be used. */}
      {shown === 'commands' && <CommandList commands={commandsHere().filter(({ id }) => id !== 'commands')} onClose={close} onPick={(command) => { flushSync(close); runCommand(command); }} />}
      {shown === 'shortcuts' && <ShortcutList onClose={close} />}
      {shown === 'node' && <NewNote onClose={close} onCreated={(id) => { writeNext(); openNote({ nodeId: id }); }} />}
      {shown === 'task' && <NewNote task={vault.taskType!} onClose={close} onCreated={(id, title) => setTask({ id, title })} />}
      {task && <EditFields key={task.id} {...task} onClose={() => setTask(null)} />}
    </>
  );
}
