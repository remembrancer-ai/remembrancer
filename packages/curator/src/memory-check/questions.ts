import { batchPricing } from '@vault/pricing';
import { catalogPricing } from '../pricing.js';
import { worstCaseCallUsd } from '../budget.js';
import { vaultOf, type Config } from '../config.js';
import type { CheckPacket, CheckPassage, CheckVerdict, CheckVerdictName, KnownForNote, MemoryDueMark } from '../engine.js';
import type { StructuredCallRequest } from '../llm/types.js';
import { isQuotedFrom, ownerName } from '../memory-extract.js';
import { LOOK_AGAIN_SYSTEM_PROMPT, LOOK_AGAIN_TOOL, MEMORY_CHECK_TOOL, MEMORY_CHECK_VERDICTS, memoryCheckPrompt } from '../prompts/memory-check.js';
import type { ChangedNodeRef } from '../types.js';

/**
 * What one request asks about, with all that using its answer needs: it is kept until the answer is in,
 * which can be another day.
 *
 * - `read`: what does this note say? (the memory sweep's own request)
 * - `look`: which remembered things does this note put in doubt?
 * - `check`: do these memories still stand?
 */
export type Ask =
  | { kind: 'read'; ref: ChangedNodeRef; hash: string; body: string; /** When the note was read. */ at: string }
  | { kind: 'look'; node_id: string; hash: string; known: number[] }
  | { kind: 'check'; memories: MemoryAsked[] };

export interface MemoryAsked { id: number; read: Record<string, unknown>; refs: Record<string, CheckPassage> }

export interface Question { ask: Ask; request: StructuredCallRequest }

/** A note's naming answers with 4,000 to 14,000 tokens, its thinking included. */
const LOOK_MAX_TOKENS = [24_000, 16_000, 12_000, 8_000];

/** The most a request can cost, as a budget holds it; 0 for a model without a price. */
export function costsAtMost(config: Config, request: StructuredCallRequest, batched: boolean): number {
  const listed = catalogPricing(config)(request.model);
  return listed === null ? 0 : worstCaseCallUsd(request, batched ? batchPricing(listed) : listed);
}

/** With room for a long answer, or for as much of it as keeps one question within a third of `limitUsd`; null when even a short answer would take over half. */
export function lookQuestion(config: Config, model: string, note: KnownForNote, hash: string, limitUsd: number, batched: boolean): Question | null {
  const request = (maxTokens: number): StructuredCallRequest => ({ model, maxTokens, system: LOOK_AGAIN_SYSTEM_PROMPT, user: note.text, toolName: LOOK_AGAIN_TOOL.name,
    toolDescription: LOOK_AGAIN_TOOL.description, schema: LOOK_AGAIN_TOOL.input_schema, effort: 'low' });
  const costs = (tokens: number): number => costsAtMost(config, request(tokens), batched);
  const most = LOOK_MAX_TOKENS.find(tokens => costs(tokens) <= limitUsd / 3) ?? (costs(4_000) <= limitUsd / 2 ? 4_000 : null);
  return most === null ? null : { ask: { kind: 'look', node_id: note.node_id, hash, known: note.known }, request: request(most) };
}

const items = (output: unknown, key: string): Array<Record<string, unknown>> => {
  const list = output !== null && typeof output === 'object' ? (output as Record<string, unknown>)[key] : undefined;
  return Array.isArray(list) ? list.filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object') : [];
};
const words = (value: unknown, most: number): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, most) : undefined;

/** The memories the note was said to put in doubt; a number it was not shown is left out. */
export function looksFrom(output: unknown, ask: Extract<Ask, { kind: 'look' }>): MemoryDueMark[] {
  const known = new Set(ask.known);
  return items(output, 'look_again').flatMap(({ id, words: why }) => {
    if (typeof id !== 'number' || !known.delete(id)) return [];
    return [{ memory_id: id, why: words(why, 300) ?? 'a new note bears on it', note_id: ask.node_id }];
  });
}

/** Bytes of packets in one request: with the instructions it stays under the 100,000 above which a request is held at the long-prompt price. */
const PACKET_BYTES = 80_000;
/** About 4,000 output tokens a memory, its thinking included; some take half as much again. */
const answerTokens = (memories: number): number => 2_000 + 6_000 * memories;

/** How many memories to ask about at once: as many as leave room for about four requests within `limitUsd`, or one. */
export function memoriesPerRequest(config: Config, model: string, limitUsd: number, batched: boolean): number {
  for (let count = batched ? 8 : 5; count > 1; count -= 1) if (mostACheckCosts(config, model, count, batched) <= limitUsd / 4) return count;
  return 1;
}

/** The most one request about `count` memories can cost, as the budget will hold it. */
export function mostACheckCosts(config: Config, model: string, count: number, batched: boolean): number {
  const pricing = catalogPricing(config)(model);
  if (!pricing) return 0;
  const user = 'x'.repeat(Math.min(PACKET_BYTES, count * 11_000));
  return worstCaseCallUsd({ ...checkRequest(config, model, count), user }, batched ? batchPricing(pricing) : pricing);
}

function checkRequest(config: Config, model: string, count: number): StructuredCallRequest {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: config.curatorTz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return { model, maxTokens: answerTokens(count), system: memoryCheckPrompt({ owner: ownerName(vaultOf(config).ownerNote), today }), user: '',
    toolName: MEMORY_CHECK_TOOL.name, toolDescription: MEMORY_CHECK_TOOL.description, schema: MEMORY_CHECK_TOOL.input_schema, effort: 'high' };
}

export function checkQuestions(config: Config, model: string, packets: readonly CheckPacket[], perRequest: number): Question[] {
  const groups: CheckPacket[][] = [];
  let bytes = 0;
  for (const packet of packets) {
    const size = Buffer.byteLength(packet.text);
    const group = groups.at(-1);
    if (group && group.length < perRequest && bytes + size <= PACKET_BYTES) { group.push(packet); bytes += size; } else { groups.push([packet]); bytes = size; }
  }
  return groups.map(group => ({
    ask: { kind: 'check', memories: group.map(({ memory_id, read, refs }) => ({ id: memory_id, read, refs })) },
    request: { ...checkRequest(config, model, group.length), user: group.map(({ text }) => text).join('\n\n') },
  }));
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isOneOf = <T extends string>(value: unknown, of: readonly T[]): value is T => (of as readonly unknown[]).includes(value);

/** The verdicts on the memories asked about; one the answer leaves out, or gives no proper verdict on, is not there. */
export function verdictsFrom(output: unknown, ask: Extract<Ask, { kind: 'check' }>): CheckVerdict[] {
  const asked = new Map(ask.memories.map(memory => [memory.id, memory]));
  const shown = new Set(ask.memories.flatMap(({ id, refs }) => [id, ...Object.values(refs).flatMap(({ memory_id }) => memory_id ?? [])]));
  return items(output, 'checked').flatMap((said): CheckVerdict[] => {
    const memory = typeof said['id'] === 'number' ? asked.get(said['id']) : undefined;
    const { verdict, source_says } = said;
    if (!memory || !isOneOf<CheckVerdictName>(verdict, MEMORY_CHECK_VERDICTS) || !isOneOf(source_says, ['fully', 'says_less', 'no'] as const)) return [];
    asked.delete(memory.id);
    const own = Object.values(memory.refs).filter(({ from }) => from === 'own');
    const quote = words(said['quote'], 1000);
    const quoted = quote === undefined ? undefined : own.find(({ text }) => isQuotedFrom(quote, text));
    const nowReads = words(said['now_reads'], 2000);
    // New words with nothing named to show them rest on the memory's own source, which the quote is from.
    const rests = passage(memory.refs, said['rests_on']) ?? (nowReads === undefined ? undefined : quoted ?? memory.refs['entry']);
    // Only an entry it was shown, and the one it says it goes by.
    const sameAs = verdict === 'same_as' && typeof said['same_as'] === 'number' && shown.has(said['same_as'])
      && (rests?.memory_id === undefined || rests.memory_id === said['same_as'] || rests.memory_id === memory.id) ? said['same_as'] : undefined;
    const day = words(said['day'], 10);
    const [saidBy, reach, ask_] = [words(said['said_by'], 100), words(said['reach'], 200), words(said['ask'], 300)];
    return [{
      memory_id: memory.id, read: memory.read, verdict, source_says,
      ...(sameAs === undefined ? {} : { same_as: sameAs }),
      ...(nowReads === undefined ? {} : { now_reads: nowReads }),
      ...(day !== undefined && DAY.test(day) ? { day } : {}),
      ...(ask_ === undefined ? {} : { ask: ask_ }),
      ...(rests === undefined ? {} : { rests_on: rests }),
      ...(quote === undefined || quoted === undefined ? {} : { details: { quote,
        ...(saidBy === undefined ? {} : { said_by: saidBy }), ...(reach === undefined ? {} : { reach }),
        ...(isOneOf(said['standing'], ['settled', 'planned', 'view'] as const) ? { standing: said['standing'] } : {}) } }),
    }];
  });
}

function passage(refs: Record<string, CheckPassage>, named: unknown): CheckPassage | undefined {
  const name = words(named, 40)?.replace(/^[[("']+|[\])"'.]+$/g, '');
  if (name === undefined) return undefined;
  return Object.hasOwn(refs, name) ? refs[name] : Object.hasOwn(refs, `#${name}`) ? refs[`#${name}`] : undefined;
}
