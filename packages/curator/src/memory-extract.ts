import { parseMemories } from './synthesize.js';
import { currentDateLine } from './date-line.js';
import type { JsonSchema } from './llm/types.js';
import type { MemoryProposal } from './types.js';

/**
 * What the memory sweeps ask a model for and how its answer is read: `EXTRACT_TOOL` for a finished
 * chat (conversation-sweep.ts), `noteFactsTool` for a note (memory-sweep.ts), whose every fact
 * carries the note's own words. The prompts stay in their sweeps.
 */

export const EXTRACT_TOOL: { name: string; description: string; schema: JsonSchema } = {
  name: 'extract_memories',
  description: 'Emit the durable facts extracted from the source (usually none).',
  schema: {
    type: 'object',
    properties: {
      facts: {
        type: 'array',
        description: 'Durable, standalone facts. Empty for most sources. Never exceed the per-source cap stated in the user message.',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'The durable fact — one concise, self-contained sentence.' },
            category: {
              type: 'string', enum: ['fact', 'preference', 'rule', 'note'],
              description: "Optional; default 'fact'. 'rule': a rule on what may or may not be said, shared or claimed. 'preference': a person's likes and habits.",
            },
            subjects: {
              type: 'array', items: { type: 'string' },
              description: 'The people, companies and projects the fact is about, each by its full name as the source gives it; never the owner. Empty when it is only about the owner.',
            },
            true_since: {
              type: 'string',
              description: 'When the fact began, ended or held, as the source words it: a year ("2014"), a month ("July 2013") or a day, with "early", "mid" or "late" if it says so. Omit when the source does not place the fact in time.',
            },
          },
          required: ['content'],
        },
      },
    },
    required: ['facts'],
  },
};

/** Parse the extraction tool output: reuse the v1.5 memory parser (trim, category
 *  normalization, silent drop of malformed entries) and hard-cap at `cap` —
 *  Fireworks constrained decoding cannot express maxItems, so the cap is ours. */
export function parseExtractedFacts(output: unknown, cap: number): MemoryProposal[] {
  if (!output || typeof output !== 'object') return [];
  return parseMemories((output as Record<string, unknown>).facts).slice(0, cap);
}

/** One claim a note makes, with the note's own words for it (memory plan step 3). */
export interface NoteFact extends MemoryProposal {
  /** The exact words of the note that say it. */
  quote: string;
  /** Whose statement or decision it is: a full name, "the owner" or "the note". */
  said_by?: string;
  standing?: 'settled' | 'planned' | 'view';
  /** What it covers, as the note words it. */
  reach?: string;
  /** The last day it holds, when the note gives one (YYYY-MM-DD). */
  until?: string;
}

const text = (description?: string): JsonSchema => ({ type: 'string', ...(description !== undefined ? { description } : {}) });

const NOTE_FACT: JsonSchema = {
  type: 'object',
  properties: {
    quote: text('The exact words of the note that say it, copied, at most 50 words.'),
    said_by: text(),
    standing: { type: 'string', enum: ['settled', 'planned', 'view'] },
    reach: text(),
    content: text('One claim in one self-contained sentence that says no more than the quote.'),
    category: { type: 'string', enum: ['fact', 'preference', 'rule'] },
    subjects: { type: 'array', items: { type: 'string' } },
    true_since: text(),
    until: text(),
  },
  required: ['quote', 'said_by', 'standing', 'reach', 'content', 'category', 'subjects'],
};

/** What the prompt says of the other fields, for an install whose own prompt was written before they were there. */
const EXPLAINED: Record<string, string> = {
  said_by: 'Whose statement or decision it is: a full name, "the owner", or "the note" when the note states it in its own voice.',
  standing: '"settled": done, agreed, signed or in force. "planned": proposed, expected or conditional. "view": one person\'s opinion, claim or guess.',
  reach: 'What it covers, as the note words it: one meeting, one customer, one project; "general" only when the note says so.',
  until: 'The last day it holds, YYYY-MM-DD, when the note gives one. Omit it otherwise.',
};

/** The tool's fields each with their description, from the chats' tool where it has the field. */
function explained(fact: JsonSchema): JsonSchema {
  const fields = ((EXTRACT_TOOL.schema.properties as Record<string, JsonSchema>).facts!.items as JsonSchema).properties as Record<string, JsonSchema>;
  return { ...fact, properties: Object.fromEntries(Object.entries(fact.properties as Record<string, JsonSchema>).map(([name, field]) => {
    const description = (field.description ?? EXPLAINED[name] ?? fields[name]?.description) as string | undefined;
    return [name, description === undefined ? field : { ...field, description }];
  })) };
}

/** The tool a note is read with; `ownPrompt` when the prompt is the user's, which may say nothing of some fields. */
export function noteFactsTool(ownPrompt = false): { name: string; description: string; schema: JsonSchema } {
  return {
    name: EXTRACT_TOOL.name,
    description: 'Give what is worth keeping from the note (usually nothing).',
    schema: {
      type: 'object',
      properties: { facts: { type: 'array', items: ownPrompt ? explained(NOTE_FACT) : NOTE_FACT } },
      required: ['facts'],
    },
  };
}

/** A text as its words alone, as a reader sees them: links as the words they show, no punctuation, markup or letter case. */
const justWords = (value: string): string => value.normalize('NFC')
  .replace(/\[\^[^\]\s]+\]/g, ' ')
  .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
  .replace(/\[([^\][]*)\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*(?:\s+"[^"]*")?\)/g, '$1')
  .replace(/<\/?[a-z][^<>]*>|&(?:[a-z]+|#\d+|#x[\da-f]+);/gi, ' ')
  .replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();

/** Scripts written without spaces between words: a quote may start or end inside a run of them. */
const UNSPACED = /[\p{Script=Hani}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Where `part` ends in `said` when it stands there as whole words, at or after `from`; -1 when it does not. */
function endOfWords(part: string, said: string, from: number): number {
  for (let at = said.indexOf(part, from); at !== -1; at = said.indexOf(part, at + 1)) {
    const end = at + part.length;
    const whole = (edge: string | undefined, beyond: string | undefined): boolean => beyond === undefined || beyond === ' ' || UNSPACED.test(edge ?? '');
    if (whole(part[0], said[at - 1]) && whole(part.at(-1), said[end])) return end;
  }
  return -1;
}

/** Whether the note says these words, and more than one of them. A quote may leave some out ("…"): its parts are there in their order. */
export function isQuotedFrom(quote: string, body: string): boolean {
  const said = justWords(body);
  const parts = quote.split(/\[?(?:\.{3}|…)\]?/).map(justWords).filter(part => part !== '');
  const all = parts.join(' ');
  if (!all.includes(' ') && !(UNSPACED.test(all) && all.length > 3)) return false;
  let end = 0;
  return parts.every(part => { end = endOfWords(part, said, end); return end !== -1; });
}

const QUOTE_CHARS = 1000;
const shortText = (value: unknown, chars: number): string | undefined => typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, chars) : undefined;

/** The facts of a note's reading, at most `cap`, and how many quote words `body` does not hold. */
export function parseNoteFacts(output: unknown, body: string, cap: number): { facts: NoteFact[]; unquoted: number } {
  const raw = output !== null && typeof output === 'object' ? (output as Record<string, unknown>).facts : undefined;
  const facts: NoteFact[] = [];
  let unquoted = 0;
  for (const item of Array.isArray(raw) ? raw as unknown[] : []) {
    const [fact] = parseMemories([item]);
    if (!fact) continue;
    const given = item as Record<string, unknown>;
    const quote = shortText(given.quote, QUOTE_CHARS);
    if (quote === undefined || !isQuotedFrom(quote, body)) { unquoted += 1; continue; }
    const saidBy = shortText(given.said_by, 100);
    const reach = shortText(given.reach, 200);
    const until = shortText(given.until, 10);
    facts.push({
      ...fact, quote,
      ...(saidBy !== undefined ? { said_by: saidBy } : {}),
      ...(given.standing === 'settled' || given.standing === 'planned' || given.standing === 'view' ? { standing: given.standing } : {}),
      ...(reach !== undefined ? { reach } : {}),
      ...(until !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(until) && !Number.isNaN(Date.parse(until)) ? { until } : {}),
    });
  }
  return { facts: facts.slice(0, cap), unquoted };
}

/** What `create-memory` is told of where a note's fact comes from. */
export function noteEvidence(fact: Partial<NoteFact>, note: { node_id: string; hash: string }) {
  const { quote, said_by, standing, reach } = fact;
  return {
    kind: 'note' as const, ...note,
    ...(quote !== undefined ? { quote } : {}), ...(said_by !== undefined ? { said_by } : {}),
    ...(standing !== undefined ? { standing } : {}), ...(reach !== undefined ? { reach } : {}),
  };
}

/** Append the per-run date line so relative dates in the source ("next Tuesday")
 *  anchor to absolute dates in the extracted facts. Blank prompt falls back to
 *  `fallback` so a cleared settings override cannot ship an empty system prompt.
 *  `timeZone` is `Config.curatorTz` (#459); the host's zone when absent. */
export function withDateLine(prompt: string, fallback: string, now: Date = new Date(), timeZone?: string): string {
  const chosen = prompt.trim() === '' ? fallback : prompt;
  return `${chosen}\n\n${currentDateLine(now, timeZone)}`;
}

/** The vault owner's name from the vault map's `ownerNote` (a title, maybe as a link), or null. */
export function ownerName(ownerNote: string | null | undefined): string | null {
  if (!ownerNote) return null;
  const name = ownerNote.trim().replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0]!.trim();
  return name === '' ? null : name;
}

/** The request line naming the vault's owner, who is never a subject (#554); empty without one. */
export function ownerLine(owner: string | null): string {
  return owner ? `VAULT OWNER (never a subject): ${owner}\n` : '';
}
