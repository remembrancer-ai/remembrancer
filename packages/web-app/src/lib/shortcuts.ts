/**
 * Every shortcut of the app, in one table: what the keys do reads it, and so do the command list and the page that
 * lists them. Obsidian's own keys wherever a browser lets go of them (#1015). A browser keeps some for its own tabs
 * and windows, and gives those to the app only in a window of its own (`app`; tried in Chromium 159, 2026-12-28).
 */

export const GROUPS = ['Anywhere', 'Tabs', 'In a node', 'Lists and tables', 'Writing'] as const;

/** A key as CodeMirror writes it: `Mod` is Command on a Mac and Ctrl elsewhere. */
export interface Shortcut {
  label: string;
  group: (typeof GROUPS)[number];
  /** The first is the one shown beside the command. */
  keys: readonly string[];
  /** On a Mac, in place of `keys`: Option with a letter types a character there. */
  mac?: readonly string[];
  /** Obsidian's key, where the browser keeps it unless the app has a window of its own. */
  app?: string;
  /** The browser has its own use for the key: it keeps it while a dialog is open. */
  browser?: true;
  /** The editor's own key, listed here and handled there. */
  editor?: true;
  /** The same, of a list or table that has the focus (`moves.ts`, and arrow-keys.ts in @vault/viz-ui). */
  list?: true;
}

const letter = (key: string): Pick<Shortcut, 'keys' | 'mac'> => ({ keys: [`Alt-${key}`], mac: [`Ctrl-Shift-${key}`] });

const TABLE = {
  commands: { label: 'Show all commands', group: 'Anywhere', keys: ['Mod-p'] },
  find: { label: 'Find a node by name', group: 'Anywhere', keys: ['Mod-o', 'Mod-k'] },
  search: { label: 'Search everything', group: 'Anywhere', keys: ['Mod-Shift-f'] },
  newNode: { label: 'New node', group: 'Anywhere', ...letter('n'), app: 'Mod-n' },
  newTask: { label: 'New task', group: 'Anywhere', keys: ['Alt-Shift-n'], mac: ['Ctrl-Alt-n'] },
  daily: { label: 'Open today’s daily note', group: 'Anywhere', keys: ['Mod-Shift-d'] },
  back: { label: 'Go back', group: 'Anywhere', keys: ['Alt-ArrowLeft', 'Mod-Alt-ArrowLeft'], mac: ['Mod-Alt-ArrowLeft'] },
  forward: { label: 'Go forward', group: 'Anywhere', keys: ['Alt-ArrowRight', 'Mod-Alt-ArrowRight'], mac: ['Mod-Alt-ArrowRight'] },
  home: { label: 'Go to Home', group: 'Anywhere', ...letter('h') },
  boards: { label: 'Go to Boards', group: 'Anywhere', ...letter('b') },
  chat: { label: 'Go to Chat', group: 'Anywhere', ...letter('c') },
  memory: { label: 'Go to Memory', group: 'Anywhere', ...letter('m') },
  settings: { label: 'Go to Settings', group: 'Anywhere', keys: ['Mod-,'] },
  shortcuts: { label: 'Show keyboard shortcuts', group: 'Anywhere', keys: ['?'] },

  newTab: { label: 'New tab', group: 'Tabs', ...letter('t'), app: 'Mod-t' },
  closeTab: { label: 'Close this tab', group: 'Tabs', ...letter('w'), app: 'Mod-w' },
  reopenTab: { label: 'Open the last closed tab again', group: 'Tabs', keys: ['Alt-Shift-t'], mac: ['Ctrl-Alt-t'], app: 'Mod-Shift-t' },
  nextTab: { label: 'Next tab', group: 'Tabs', ...letter(']'), app: 'Ctrl-Tab' },
  previousTab: { label: 'Previous tab', group: 'Tabs', ...letter('['), app: 'Ctrl-Shift-Tab' },

  reading: { label: 'Switch between editing and reading', group: 'In a node', keys: ['Mod-e'] },
  findHere: { label: 'Search in this node', group: 'In a node', keys: ['Mod-f'], browser: true },
  rename: { label: 'Rename this node', group: 'In a node', keys: ['F2'] },
  save: { label: 'Save now', group: 'In a node', keys: ['Mod-s'] },
  folders: { label: 'Show or hide the folders', group: 'In a node', keys: ['Mod-['] },
  details: { label: 'Show or hide the outline, links and history', group: 'In a node', keys: ['Mod-]'] },

  rowBeside: { label: 'Next or previous row', group: 'Lists and tables', keys: ['ArrowDown', 'ArrowUp'], list: true },
  cellBeside: { label: 'Next or previous cell, or kanban column', group: 'Lists and tables', keys: ['ArrowRight', 'ArrowLeft'], list: true },
  rowEnds: { label: 'First or last row', group: 'Lists and tables', keys: ['Home', 'End'], list: true },
  open: { label: 'Open the node, or change the cell', group: 'Lists and tables', keys: ['Enter'], list: true },
  openRow: { label: 'Open a table row’s node from any cell', group: 'Lists and tables', keys: ['Mod-Enter'], list: true },
  renameRow: { label: 'Rename the node in a table', group: 'Lists and tables', keys: ['F2'], list: true },
  tick: { label: 'Tick a task, or select a table row', group: 'Lists and tables', keys: ['Space'], list: true },
  moveCard: { label: 'Move a kanban card to the next column', group: 'Lists and tables', keys: ['Shift-ArrowRight', 'Shift-ArrowLeft'], list: true },
  folder: { label: 'Open or close a folder', group: 'Lists and tables', keys: ['ArrowRight', 'ArrowLeft'], list: true },

  bold: { label: 'Bold', group: 'Writing', keys: ['Mod-b'], editor: true },
  italic: { label: 'Italic', group: 'Writing', keys: ['Mod-i'], editor: true },
  undo: { label: 'Undo', group: 'Writing', keys: ['Mod-z'], editor: true },
  redo: { label: 'Redo', group: 'Writing', keys: ['Mod-y'], mac: ['Mod-Shift-z'], editor: true },
  pastePlain: { label: 'Paste without formatting', group: 'Writing', keys: ['Mod-Shift-v'], editor: true },
  moveIn: { label: 'Move a list item in a level', group: 'Writing', keys: ['Tab'], editor: true },
  moveOut: { label: 'Move a list item out a level', group: 'Writing', keys: ['Shift-Tab'], editor: true },
  moveUp: { label: 'Move a list item up', group: 'Writing', keys: ['Alt-ArrowUp'], editor: true },
  moveDown: { label: 'Move a list item down', group: 'Writing', keys: ['Alt-ArrowDown'], editor: true },
  newLine: { label: 'New line in the same list item', group: 'Writing', keys: ['Shift-Enter'], editor: true },
  fold: { label: 'Fold a heading or list item', group: 'Writing', keys: ['Mod-ArrowUp'], editor: true },
  unfold: { label: 'Unfold a heading or list item', group: 'Writing', keys: ['Mod-ArrowDown'], editor: true },
  foldAll: { label: 'Fold all', group: 'Writing', keys: ['Ctrl-Alt-['], editor: true },
  unfoldAll: { label: 'Unfold all', group: 'Writing', keys: ['Ctrl-Alt-]'], editor: true },
} as const satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof TABLE;
export const SHORTCUTS: Readonly<Record<ShortcutId, Shortcut>> = TABLE;

const onMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

/** Whether the app has a window of its own, installed or opened as one: the browser then leaves it every key. */
export const inOwnWindow = (): boolean =>
  ['standalone', 'minimal-ui', 'window-controls-overlay'].some((mode) => globalThis.matchMedia?.(`(display-mode: ${mode})`).matches ?? false);

/** The keys to show, the best one first. */
export function shownKeys({ keys, mac: macKeys, app }: Shortcut, { mac = onMac, own = inOwnWindow() } = {}): readonly string[] {
  const usual = mac ? macKeys ?? keys : keys;
  return own && app ? [app, ...usual] : usual;
}

/** Where a US keyboard has a sign, for layouts and modifiers that make another of it. */
const CODES: Record<string, string> = { '[': 'BracketLeft', ']': 'BracketRight', ',': 'Comma' };
const codeOf = (name: string): string | undefined => (/^[a-z]$/.test(name) ? `Key${name.toUpperCase()}` : CODES[name]);

type Press = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

function isKey(event: Press, key: string, mac: boolean): boolean {
  // `?` is wherever the layout has it, with Shift or without.
  if (key === '?') return event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey;
  const parts = key.split('-'), name = parts.pop()!;
  const held = (modifier: string): boolean => parts.includes(modifier);
  if (event.ctrlKey !== (held('Ctrl') || (!mac && held('Mod'))) || event.metaKey !== (mac && held('Mod'))) return false;
  if (event.altKey !== held('Alt') || event.shiftKey !== held('Shift')) return false;
  const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (typed === name) return true;
  // By its place on the keyboard only where the key gives no Latin letter: Cyrillic, or Shift with a bracket.
  const elsewhere = typed === 'Dead' || (typed.length === 1 && (typed > '~' || (event.shiftKey && !/[a-z]/.test(typed))));
  return elsewhere && codeOf(name) === event.code;
}

export const isPressed = (event: Press, { keys, mac: macKeys, app, editor, list }: Shortcut, mac = onMac): boolean =>
  !editor && !list && [...(mac ? macKeys ?? keys : keys), ...(app ? [app] : [])].some((key) => isKey(event, key, mac));

const SIGNS: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
const MAC: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Mod: '⌘', Enter: '↩', Tab: '⇥' };

/** A key as its computer writes it: `Ctrl+Shift+D`, or `⇧⌘D` on a Mac. */
export function keyText(key: string, mac = onMac): string {
  const parts = key.split('-'), name = parts.pop()!;
  const sign = SIGNS[name] ?? (name.length === 1 ? name.toUpperCase() : name);
  if (!mac) return [...parts.map((part) => (part === 'Mod' ? 'Ctrl' : part)), sign].join('+');
  return ['Ctrl', 'Alt', 'Shift', 'Mod'].filter((part) => parts.includes(part)).map((part) => MAC[part]).join('') + (MAC[name] ?? sign);
}
