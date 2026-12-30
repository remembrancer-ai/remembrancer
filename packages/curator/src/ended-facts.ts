import type { Memory } from './types.js';

/**
 * When an ended fact stopped being true (#903), or null: a live memory with `invalid_at` set. A
 * contradiction ends the older fact instead of retiring it, so it stays readable as a past fact
 * and every prompt shows it as one ("true until <day>"). A retired memory (expired) is not an
 * ended fact, whatever its `invalid_at`.
 */
export function endedAt(memory: Pick<Memory, 'invalid_at' | 'expired_at'>): string | null {
  return !memory.expired_at && typeof memory.invalid_at === 'string' && memory.invalid_at !== '' ? memory.invalid_at : null;
}

/** What a prompt's memory block adds to its heading when it holds an ended fact. */
export const ENDED_FACTS_NOTE = 'a memory marked "true until <day>" stopped being true that day: write it as past, never as current ("now" gives what replaced it)';

/** " (true until <day>)" after an ended fact's text in a plain list of memories, else nothing, so a
 *  list without ended facts is as it was. The day is the stored time's UTC day: the Engine dates a
 *  day as midnight UTC. */
export function endedSuffix(memory: Pick<Memory, 'invalid_at' | 'expired_at'>): string {
  const end = endedAt(memory);
  return end ? ` (true until ${end.slice(0, 10)})` : '';
}
