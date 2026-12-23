import { join } from 'node:path';

/**
 * The tidy sample (#610), in the code checkout: about 120 made-up notes of a small studio,
 * each with its kind, for someone who wants to see the product work before using their own notes.
 */
export const TIDY_SAMPLE = ['examples', 'sample-vault'] as const;

/**
 * The day its notes are written as of, a Wednesday. The copy moves every date by whole weeks,
 * so the sample is up to date whenever it is installed and a Thursday meeting stays on a Thursday.
 */
export const SAMPLE_DAY = '2026-10-14';

/** Its fullest project: the one the finish step suggests a wiki for. */
export const SAMPLE_PROJECT = 'Northwind Online Ordering';
/** What runs through all its projects, for a topic wiki or a search. */
export const SAMPLE_THEME = 'accessibility';

/** The note that tells a vault was started from the sample, also when `plan` made it earlier. */
export function sampleProjectNote(vault: string): string {
  return join(vault, 'Projects', `${SAMPLE_PROJECT}.md`);
}

const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const DAY_MS = 86_400_000;

/**
 * Moves every date in a text so that `SAMPLE_DAY` falls on `now`'s day or up to six days before.
 * The same change to a note's name and to the links that name it keeps them together.
 */
export function sampleDatesFor(now: Date): (text: string) => string {
  // Both as UTC midnights of a calendar day, so a clock change never shifts a date.
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const weeks = Math.floor((today - Date.parse(SAMPLE_DAY)) / (7 * DAY_MS));
  return text => text.replace(ISO_DATE, date => new Date(Date.parse(date) + weeks * 7 * DAY_MS).toISOString().slice(0, 10));
}
