/**
 * How each type of callout looks, as in Obsidian: its color and its icon. Several names share one look, and one
 * Obsidian doesn't know looks like a note. The colors are classes (`is-blue`) in styles.css.
 */

export interface CalloutLook { color: 'blue' | 'cyan' | 'green' | 'orange' | 'red' | 'purple' | 'gray'; icon: readonly string[] }

/** The icons are Lucide's (ISC), on a grid of 24. */
const CIRCLE = 'M22 12a10 10 0 1 1-20 0a10 10 0 0 1 20 0z';
const LOOKS: ReadonlyArray<CalloutLook & { names: string }> = [
  { names: 'note', color: 'blue', icon: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'] },
  { names: 'abstract summary tldr', color: 'cyan', icon: ['M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z', 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2', 'M12 11h4', 'M12 16h4', 'M8 11h.01', 'M8 16h.01'] },
  { names: 'info', color: 'blue', icon: [CIRCLE, 'M12 16v-4', 'M12 8h.01'] },
  { names: 'todo', color: 'blue', icon: [CIRCLE, 'm16 9-5.5 5.5L8 12'] },
  { names: 'tip hint important', color: 'cyan', icon: ['M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4'] },
  { names: 'success check done', color: 'green', icon: ['M20 6 9 17l-5-5'] },
  { names: 'question help faq', color: 'orange', icon: [CIRCLE, 'M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5', 'M12 17h.01'] },
  { names: 'warning caution attention', color: 'orange', icon: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'] },
  { names: 'failure fail missing', color: 'red', icon: ['M18 6 6 18', 'm6 6 12 12'] },
  { names: 'danger error', color: 'red', icon: ['M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z'] },
  { names: 'bug', color: 'red', icon: ['M12 20v-9', 'M14 7a4 4 0 0 1 4 4v3a6 6 0 0 1-12 0v-3a4 4 0 0 1 4-4z', 'M14.12 3.88 16 2', 'M21 21a4 4 0 0 0-3.81-4', 'M21 5a4 4 0 0 1-3.55 3.97', 'M22 13h-4', 'M3 21a4 4 0 0 1 3.81-4', 'M3 5a4 4 0 0 0 3.55 3.97', 'M6 13H2', 'm8 2 1.88 1.88', 'M9 7.13V6a3 3 0 1 1 6 0v1.13'] },
  { names: 'example', color: 'purple', icon: ['M3 5h.01', 'M3 12h.01', 'M3 19h.01', 'M8 5h13', 'M8 12h13', 'M8 19h13'] },
  { names: 'quote cite', color: 'gray', icon: ['M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z', 'M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z'] },
];
const BY_NAME = new Map(LOOKS.flatMap(({ names, color, icon }) => names.split(' ').map((name): [string, CalloutLook] => [name, { color, icon }])));

/** The arrow of a callout that folds. */
export const FOLDS: readonly string[] = ['m9 18 6-6-6-6'];
export const calloutLook = (type: string): CalloutLook => BY_NAME.get(type) ?? BY_NAME.get('note')!;
