import { useEffect } from 'react';

let holdKeys: () => () => void = () => () => {};

/**
 * For an app that hears a key before the page does, as Obsidian does: `hold` is called when a list opens, and
 * what it gives back when the list closes. Without it, Escape in a dialog would close the dialog too.
 */
export function holdKeysWhileListOpen(hold: () => () => void): void { holdKeys = hold; }

/** For a list of its own making: while it is open, its keys are its own. */
export function useHeldKeys(open: boolean): void {
  useEffect(() => (open ? holdKeys() : undefined), [open]);
}
