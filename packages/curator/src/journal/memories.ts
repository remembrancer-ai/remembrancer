import type Database from 'better-sqlite3';
import type { JournalEventRow } from '../db/journal.js';
import { checkRun } from '../db/memory-check.js';
import type { CheckResult, Engine, QuestionForOwner } from '../engine.js';

/** The event that says the memory check is off (`night.ts`). */
export const CHECK_OFF = 'memory-check-off';

/** What the memory check changed, as an entry tells it: the few that are news on top, the rest folded away below.
 *  `changed`: how many memories read differently for it. */
export interface MemoryChanges { news: string; folded: string; newsLines: number; changed: number }

/** The most changes an entry leads with, and the days a note's news stays news. */
const NEWS = { most: 5, days: 14 } as const;
/** The most lines in the folded list; the run has them all. */
const FOLDED = 200;

/** Whether an entry gives the event under "What changed" or in the folded list, not among the runs' actions. */
export const isMemoryChange = (event: JournalEventRow): boolean => event.function === 'memory-check' && event.kind === 'action'
  && event.action !== 'memory-check-undone' && event.action !== CHECK_OFF;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** Words without what the journal would show or run: pictures, embeds, comments and web links. */
const bare = (text: string): string => oneLine(text.replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)|%%/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
/** The same, with no markup left in it, cut to `most` characters. */
const plain = (text: string, most = Infinity): string => { const line = bare(text); return (line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line).replace(/</g, '&lt;'); };
/** Ends in a full stop, so that sentences can follow each other. */
const sentence = (text: string): string => { const line = oneLine(text); return /[.!?…]["”’)]?$/.test(line) ? line : `${line}.`; };
const link = (title: string): string => (/[[\]|#^]/.test(title) ? `"${title}"` : `[[${title}]]`);
const from = ({ because }: CheckResult): string => (because?.title === undefined ? '' : ` From ${link(because.title)}${because.day === null ? '' : ` (${because.day})`}.`);

/** A change is news when a recent note says how it is now: "Dana reports to Lee. Was: Dana reports to Sam." */
function news(result: CheckResult, on: string): string | null {
  const { outcome, before, after, because } = result;
  if (!(outcome === 'changed' || outcome === 'ended') || after === undefined || because?.title === undefined || because.day == null) return null;
  if (Date.parse(on) - Date.parse(because.day) > NEWS.days * 86_400_000) return null;
  return `- ${sentence(plain(after))} Was: ${sentence(plain(before))}${from(result)} (m${result.memory_id})`;
}

type Now = 'current' | 'over' | 'retired' | 'erased';

/** How the memories of these changes are now; undefined for what the Engine could not tell. */
async function nowOf(engine: Engine, results: readonly CheckResult[]): Promise<(id: number) => Now | undefined> {
  const ids = [...new Set(results.flatMap(({ memory_id, now_id, because }) => [memory_id, now_id, because?.memory_id].filter(id => id !== undefined)))];
  const now = new Map<number, Now>();
  for (let at = 0; at < ids.length; at += 200) {
    const some = ids.slice(at, at + 200);
    try {
      const { memories } = await engine.listMemoriesWithTotal({ ids: some, include_superseded: true, limit: some.length });
      for (const id of some) now.set(id, 'erased');
      for (const { id, expired_at, invalid_at } of memories) now.set(id, expired_at != null ? 'retired' : invalid_at != null ? 'over' : 'current');
    } catch (error) {
      console.warn(`[journal] whether memories changed again was not read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return id => now.get(id);
}

/** Whether a memory is still as the check left it: someone may have corrected it, or taken it back in a chat. */
function stillSo({ memory_id, outcome, now_id }: CheckResult, now: (id: number) => Now | undefined): boolean {
  const old = now(memory_id);
  return (old === undefined || (outcome === 'ended' ? old === 'over' : old === 'retired' || old === 'over'))
    && (now_id === undefined || now_id === memory_id || (now(now_id) ?? 'current') === 'current');
}

export async function memoryChanges(db: Database.Database, engine: Engine, events: readonly JournalEventRow[]): Promise<MemoryChanges> {
  const changes = events.filter(isMemoryChange);
  if (changes.length === 0) return { news: '', folded: '', newsLines: 0, changed: 0 };
  const runs = new Map([...new Set(changes.map(({ run_ref }) => run_ref))].map(ref => [ref, ref === null ? null : checkRun(db, ref)]));
  const told = changes.map(event => ({ event, item: runs.get(event.run_ref)?.items.find(({ state, result }) => state !== 'proposed' && String(result.memory_id) === event.target) }));
  const done = told.filter(({ item }) => item?.state === 'done');
  const now = await nowOf(engine, told.flatMap(({ item }) => item?.result ?? []));
  // Its words, or those of the one it was held against, are gone for good: they are not written here either.
  const erased = (result: CheckResult | undefined): boolean => result !== undefined && [result.memory_id, result.now_id, result.because?.memory_id].some(id => id !== undefined && now(id) === 'erased');
  // The newest first: with more than an entry leads with, the older ones are in the list below.
  const candidates = done.filter(({ item }) => !erased(item?.result)).map(({ event, item }) => ({ event, result: item!.result, line: news(item!.result, event.ts) })).filter(({ line }) => line !== null)
    .sort((a, b) => b.result.because!.day!.localeCompare(a.result.because!.day!));
  const top: string[] = [];
  const where = new Map<JournalEventRow, 'top' | 'changed since'>();
  for (const { event, result, line } of candidates) {
    if (top.length === NEWS.most) break;
    if (stillSo(result, now)) { top.push(line!); where.set(event, 'top'); } else where.set(event, 'changed since');
  }
  const rest = told.filter(({ event }) => where.get(event) !== 'top')
    .map(({ event, item }) => (erased(item?.result) ? `- memory ${event.target}: changed, and what it was about has been erased since` : `- ${plain(event.detail)}${item?.state === 'undone' ? ' (taken back since)' : where.has(event) ? ' (changed since)' : ''}`));
  const refs = [...new Set(done.map(({ event }) => event.run_ref))].map(ref => {
    const here = done.filter(({ event }) => event.run_ref === ref).length;
    const before = (runs.get(ref)?.items.filter(({ state }) => state === 'done').length ?? here) - here;
    return `${ref}${before > 0 ? ` (with it ${before} told in an earlier entry)` : ''}`;
  });
  const undo = refs.length === 0 ? [] : ['>', `> To take one back, ask a chat for check-memories, action undo, memory_ids with its number: it is back as it was, and counts as your word. To take all of them back: action undo, run_id ${refs.join(' or ')}.`];
  const shown = rest.slice(0, FOLDED);
  if (rest.length > shown.length) shown.push(`- ${rest.length - shown.length} more; check-memories, action status, lists them all`);
  return {
    news: top.length === 0 ? '' : ['**What changed**', ...top].join('\n'),
    folded: [`> [!note]- ${rest.length === 0 ? 'Taking a memory change back' : `${rest.length}${top.length === 0 ? '' : ' more'} memory change${rest.length === 1 ? '' : 's'}`}`, ...shown.map(line => `> ${line}`), ...(shown.length > 0 ? undo : undo.slice(1))].join('\n'),
    newsLines: top.length,
    changed: done.filter(({ item }) => item!.result.outcome !== 'asked' && item!.result.outcome !== 'answered').length,
  };
}

/** Questions one entry puts to the owner. */
export const QUESTIONS_PER_ENTRY = 3;

function question({ memory_id, content, owner_said, over, ask, says, title, other_id, ruled_out, day }: QuestionForOwner): string {
  const source = `${title !== undefined ? link(title) : other_id !== undefined ? `memory ${other_id}` : 'another source'}${day === undefined ? '' : ` (${day})`}`;
  const said = oneLine(says) === oneLine(content) ? '' : plain(says, 200);
  const against = said === '' ? (over ? `; ${source} says it still holds` : '') : ruled_out ? `; you ruled out "${said}" (memory ${other_id})` : `; ${source} says "${said}"`;
  const why = `${owner_said ? 'You said' : 'I have'} "${plain(content)}"${over ? ' is over' : ''}${against}`;
  return `- ${ask === undefined ? 'Which holds?' : plain(ask)} ${why}. (m${memory_id})`;
}

export function renderQuestions(questions: readonly QuestionForOwner[]): string {
  return questions.length === 0 ? '' : ['**Questions for you** (answer in any chat, or leave them)', ...questions.map(question)].join('\n');
}
