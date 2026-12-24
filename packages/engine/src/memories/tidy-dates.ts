import { statedTimesIn, yearsIn } from '@vault/contract';
import { datedByNote, statedTimeOf, withStatedTime } from './service.js';

/**
 * The date a memory should have, for `tidyMemories`: by the note it came from, or by the time its
 * own text states. Both were jobs of their own (`backfill-memory-dates`) until 2026-12-23.
 */

/**
 * The date a memory drawn from a note of this day takes (#706); null when it keeps its own. The
 * rule is `create-memory`'s (`noteDatedValidAt`): a memory whose `valid_at` equals its `created_at`
 * was dated by its write, and takes its note's day. A different `valid_at` is a consolidation
 * verdict's: it is kept, unless it is a day later than the note's, which the rule does not allow.
 * The day is never later than when the memory was written.
 */
export function noteDateOf(memory: { readonly created_at: string; readonly valid_at: string | null }, day: string): string | null {
  const verdict = memory.valid_at !== null && memory.valid_at !== memory.created_at ? memory.valid_at : undefined;
  const after = datedByNote(day, verdict, memory.created_at);
  return after === memory.valid_at ? null : after;
}

function metadataObject(json: string | null): Record<string, unknown> | null | 'unreadable' {
  if (json === null) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/**
 * The date a memory's own text states, with the metadata it had and gets (#773; owner, 2026-12-06:
 * a free pass over the text, no model); null when it is left alone. The text must name exactly one
 * time after a preposition (`statedTimesIn`: "As of 2020", "until early 2018", "joined in July
 * 2013"), and that period must lie wholly before the memory's date: `valid_at` becomes the period's
 * first day and the metadata keeps the wording (`true_since`) and the date it had (`noted_on`), as
 * `create-memory`'s `true_since` does. One dated this way already is left alone, as is a period that
 * reaches the memory's date ("in 2026" on a memory dated 2026-08-18).
 */
export function statedDateOf(row: { readonly content: string; readonly created_at: string; readonly valid_at: string | null; readonly metadata_json: string | null }):
  { validAt: string; wording: string; metadata: Record<string, unknown> | null; metadataJson: string | null } | null {
  if (statedTimeOf(row.metadata_json) !== null) return null;
  const metadata = metadataObject(row.metadata_json);
  const times = statedTimesIn(row.content);
  // A memory whose metadata can't be read is left alone too: its stated time could not be kept.
  if (times.length !== 1 || metadata === 'unreadable') return null;
  const time = times[0]!;
  // A range whose other end no preposition introduced ("from 2014 to 2018") names several times
  // too: any other year in the text makes it ambiguous (Codex, #801).
  if (yearsIn(row.content).some((year) => year !== Number(time.day.slice(0, 4)))) return null;
  const notedOn = (row.valid_at ?? row.created_at).slice(0, 10);
  if (time.end > notedOn) return null;
  const validAt = `${time.day}T00:00:00.000Z`;
  return { validAt, wording: time.wording, metadata, metadataJson: withStatedTime(row.metadata_json, { validAt, wording: time.wording, notedOn }) };
}
