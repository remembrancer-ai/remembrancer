import { calendarDate, dayStart, addCalendarDays } from '../wiki/today.js';

/**
 * The date filters of `list-memories` (#1008). Each reads the memory's own dates in whole days of
 * the owner's time zone: when its fact became true (`valid_at`, else when it was recorded), when it
 * ended (`invalid_at`) and when the vault recorded it (`created_at`). They join with every other
 * filter, and none of them asks when the vault knew it: that is `as_of`, which answers what the
 * memory held at a time and so leaves out every fact recorded later.
 */
export interface MemoryDateFilters {
  /** True on this day, whenever it was recorded. */
  true_on?: string | undefined;
  became_true_from?: string | undefined;
  became_true_to?: string | undefined;
  recorded_from?: string | undefined;
  recorded_to?: string | undefined;
  ended_from?: string | undefined;
  ended_to?: string | undefined;
  /** true: only facts that have ended by today. false: only the others. */
  ended?: boolean | undefined;
}

export const MEMORY_DAY_FILTERS = [
  'true_on', 'became_true_from', 'became_true_to', 'recorded_from', 'recorded_to', 'ended_from', 'ended_to',
] as const satisfies ReadonlyArray<keyof MemoryDateFilters>;

/** Adds the conditions of the date filters that are set, for the memories table under `m`. Days are real `YYYY-MM-DD` ones. */
export function addDateConditions(conditions: string[], args: unknown[], filters: MemoryDateFilters, timeZone: string, now = Date.now()): void {
  const became = 'COALESCE(m.valid_at, m.created_at)';
  // A stored time at midnight UTC was kept as a day (`dayOfTime`), so it is compared as that day;
  // any other is a moment, compared with where the owner's day begins or ends.
  const compare = (time: string, sign: '<=' | '>=', day: string): string => {
    // 9999-12-31 is how a caller writes "no last day", and no day follows it.
    const edge = sign === '>=' ? dayStart(day, timeZone) / 1000 : day === '9999-12-31' ? Infinity : dayStart(addCalendarDays(day, 1), timeZone) / 1000;
    args.push(day, edge);
    return `(CASE WHEN ${time} LIKE '%T00:00:00.000Z' THEN substr(${time}, 1, 10) ${sign} ? ELSE unixepoch(${time}) ${sign === '>=' ? '>=' : '<'} ? END)`;
  };
  if (filters.true_on !== undefined) {
    // Its last day counts: an end stored as a day is the last one the fact holds (`until`).
    conditions.push(compare(became, '<=', filters.true_on));
    conditions.push(`(m.invalid_at IS NULL OR ${compare('m.invalid_at', '>=', filters.true_on)})`);
  }
  if (filters.became_true_from !== undefined) conditions.push(compare(became, '>=', filters.became_true_from));
  if (filters.became_true_to !== undefined) conditions.push(compare(became, '<=', filters.became_true_to));
  if (filters.recorded_from !== undefined) conditions.push(compare('m.created_at', '>=', filters.recorded_from));
  if (filters.recorded_to !== undefined) conditions.push(compare('m.created_at', '<=', filters.recorded_to));
  // A fact with no end compares as NULL, so these leave it out.
  if (filters.ended_from !== undefined) conditions.push(compare('m.invalid_at', '>=', filters.ended_from));
  if (filters.ended_to !== undefined) conditions.push(compare('m.invalid_at', '<=', filters.ended_to));
  if (filters.ended !== undefined) {
    const over = compare('m.invalid_at', '<=', calendarDate(now, timeZone));
    conditions.push(filters.ended ? over : `(m.invalid_at IS NULL OR NOT ${over})`);
  }
}
