/** Until when a text that opens gets the cursor. */
let until = 0;

export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('input, textarea, select, [role="combobox"], [contenteditable]:not([contenteditable="false"])') !== null;

/** Whether a dialog is open, or one of the sheets a phone has in place of a menu: what is under it waits. */
export const isCovered = (): boolean => document.querySelector('dialog[open], [aria-modal="true"]') !== null;

/** Something was done by key or by name, not by pointing: the text it opens is to be written in at once, as in
 *  Obsidian. Not by touch, where that brings up a keyboard over it. */
export function writeNext(): void {
  if (!window.matchMedia?.('(hover: none)').matches) until = Date.now() + 3_000;
}

/** Whether the text now opened gets the cursor: not when something is being typed elsewhere by now. */
export function writesNow(): boolean {
  const wanted = Date.now() < until && !isTyping(document.activeElement) && !isCovered();
  until = 0;
  return wanted;
}
