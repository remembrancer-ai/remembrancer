import type Database from 'better-sqlite3';
import { getStoredSettings } from '../settings/store.js';

/**
 * The IANA zone a wiki's "today" is taken in (#448), and every other calendar
 * date the Engine shows the owner or tells a model (#459): Curator's `tz`
 * setting, the owner's zone that the installer asks for, else this host's zone,
 * the same fallback Curator applies to an empty `tz`. The Engine stores and
 * serves the curator settings domain, so it reads the value here without
 * importing Curator.
 */
export function wikiTimeZone(db: Database.Database): string {
  const configured = getStoredSettings(db, 'curator').tz;
  const zone = typeof configured === 'string' ? configured.trim() : '';
  if (zone !== '' && isTimeZone(zone)) return zone;
  return hostTimeZone();
}

/** This host's zone: what an empty or unknown `tz` means. */
export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
}

/** The calendar date (YYYY-MM-DD) of instant `ms` in `timeZone`. */
export function calendarDate(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(ms));
  const part = (type: string): string => parts.find(p => p.type === type)?.value ?? '';
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
}

/** The calendar day of a stored time: one at midnight UTC was kept as a day, any other is read in `timeZone`. */
export function dayOfTime(at: string, timeZone: string): string {
  const ms = Date.parse(at);
  return Number.isNaN(ms) || ms % 86_400_000 === 0 ? at.slice(0, 10) : calendarDate(ms, timeZone);
}

/**
 * When the day `date` (YYYY-MM-DD) begins in `timeZone`, in epoch ms: the first minute whose
 * calendar date is `date` or later. Found by search, so it holds on a day whose midnight a clock
 * change skips.
 */
export function dayStart(date: string, timeZone: string): number {
  const MINUTE = 60_000;
  // Every zone's midnight is within 14 hours of UTC's.
  let before = Date.parse(`${date}T00:00:00Z`) - 15 * 60 * MINUTE;
  let at = before + 30 * 60 * MINUTE;
  while (at - before > MINUTE) {
    const middle = before + Math.floor((at - before) / MINUTE / 2) * MINUTE;
    if (calendarDate(middle, timeZone) >= date) at = middle; else before = middle;
  }
  return at;
}

/** `date` (YYYY-MM-DD) moved by whole calendar days; daylight saving does not shift it. */
export function addCalendarDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
