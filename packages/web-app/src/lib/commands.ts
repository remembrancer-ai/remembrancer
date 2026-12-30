import { useEffect, useRef } from 'react';
import type { Glyph } from '../ui/icon.js';
import { isCovered, isTyping, writeNext } from './cursor.js';
import { isPressed, SHORTCUTS, type ShortcutId } from './shortcuts.js';

/** Something the app can do from here. With an `id`, or the label of a shortcut, it has that one's keys. */
export type Offer = { icon?: Glyph; run: () => void } & ({ id: ShortcutId; label?: undefined } | { id?: undefined; label: string });
export interface Command { label: string; id?: ShortcutId; icon?: Glyph; /** The page or the thing it is for. */ where: string; run: () => void }

const byLabel = new Map(Object.entries(SHORTCUTS).map(([id, { label }]) => [label, id as ShortcutId]));

interface Source { rank: number; commands: Command[] }
const sources = new Set<Source>();

/**
 * Offers commands while the component is on screen: the command list shows them, and their keys work. What the page
 * itself offers comes before what is there on every page (`rank` 1).
 */
export function useCommands(where: string, offers: readonly Offer[], rank = 0): void {
  const latest = useRef(offers);
  useEffect(() => { latest.current = offers; });
  const names = JSON.stringify(offers.map(({ id, label, icon }) => [id, label, icon]));
  useEffect(() => {
    // `run` is the one of the last drawing, so a command never acts on what was on screen before.
    const source = { rank, commands: offers.map(({ id: given, label, icon }, i): Command => {
      const id = given ?? byLabel.get(label);
      return { where, label: label ?? SHORTCUTS[given!].label, run: () => latest.current[i]?.run(), ...(id ? { id } : {}), ...(icon ? { icon } : {}) };
    }) };
    sources.add(source);
    return () => { sources.delete(source); };
  }, [where, names, rank]);
}

/** All there is to do from here, each once: the page's own way to do it wins. */
export function commandsHere(): Command[] {
  const found = new Map<string, Command>();
  for (const command of [...sources].sort((a, b) => a.rank - b.rank).flatMap((source) => source.commands)) {
    if (!found.has(command.label)) found.set(command.label, command);
  }
  return [...found.values()];
}

/** Those whose name has every word typed, the ones that start with them first. */
export function matching(commands: readonly Command[], text: string): Command[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const place = ({ label, where }: Command): number => {
    const name = label.toLowerCase(), all = `${name} ${where.toLowerCase()}`;
    if (!words.every((word) => all.includes(word))) return -1;
    return name.startsWith(words.join(' ')) ? 0 : words.every((word) => ` ${name}`.includes(` ${word}`)) ? 1 : words.every((word) => name.includes(word)) ? 2 : 3;
  };
  return commands.map((command) => ({ command, at: place(command) })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at).map(({ command }) => command);
}

export function runCommand(command: Command): void {
  writeNext();
  command.run();
}

/** A key pressed anywhere, before the editor or a table sees it. */
function onKey(event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented) return;
  const command = commandsHere().find(({ id }) => id && isPressed(event, SHORTCUTS[id]));
  if (!command) return;
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1;
  if (plain && isTyping(event.target)) return;
  // What is under an open dialog waits, and the browser doesn't print or close the window in its place.
  const covered = isCovered();
  if (covered && (plain || SHORTCUTS[command.id!].browser)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!covered && !event.repeat) runCommand(command);
}

export function useKeys(): void {
  useEffect(() => {
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, []);
}
