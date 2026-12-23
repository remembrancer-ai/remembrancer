import type { UIMessage } from 'ai';
import { parseEnvelope, type EngineCall } from './tools.js';

/**
 * What the vault remembers, put beside each question (memory plan step 2). The Engine picks it by
 * the question's names and meaning (`list-memories` with `question`); this puts it in front of the
 * user's message for the model alone. It is never stored with the conversation, never shown as the
 * user's text, and never read as their words.
 *
 * A pick stays with its message: the conversation is sent again on every turn, and a provider reads
 * its cached start only while nothing in it moved. So a later pick leaves out what an earlier one
 * already put there.
 */

interface PickedMemory {
  id: number;
  content: string;
  category: string | null;
  day: string;
  true_since?: string;
  until?: string;
  now?: string;
  for_note?: string;
  owner_word?: { at: string };
  open_question?: { since: string; says: string; ask?: string };
}
interface PickedLine { node_id: string; title: string; day: string | null; line: string }
export interface QuestionMemories {
  always: PickedMemory[];
  rules: PickedMemory[];
  memories: PickedMemory[];
  note_lines: PickedLine[];
  how_to_read: string;
}

export interface QuestionAsked { question: string; context?: string; open_note?: string }

const TAG = 'vault_memory';
/** How much of the conversation before a question says who and what it is about. */
const CONTEXT_CHARS = 2000;
/** The most of a question the pick reads. */
const QUESTION_CHARS = 4000;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').replace(/vault_memory/gi, 'vault memory').trim();

/** What only the user can settle: the question to put to them, when one was worded, and what raised it. */
function openWords({ since, says, ask }: NonNullable<PickedMemory['open_question']>): string {
  const found = oneLine(says).slice(0, 200);
  return `OPEN since ${since.slice(0, 10)}: ${[...(ask !== undefined ? [`to ask: "${oneLine(ask).slice(0, 200)}"`] : []), ...(found !== '' ? [`another source says "${found}"`] : [])].join('; ')}`;
}

function memoryLine(m: PickedMemory): string {
  const marks = [
    oneLine(m.category ?? 'fact'),
    m.true_since !== undefined ? `${oneLine(m.true_since)}, noted ${m.day}` : m.day,
    ...(m.for_note !== undefined ? [`only for the note "${oneLine(m.for_note)}"`] : []),
    ...(m.until !== undefined ? [`past: true until ${m.until}${m.now !== undefined ? `, now: ${oneLine(m.now)}` : ''}`] : []),
    ...(m.owner_word ? [`the user's own word, ${m.owner_word.at.slice(0, 10)}`] : []),
    ...(m.open_question ? [openWords(m.open_question)] : []),
  ];
  return `- m${m.id}: ${oneLine(m.content)} [${marks.join('; ')}]`;
}

const noteLine = (l: PickedLine): string => `- ${l.day ?? 'undated'}, ${oneLine(l.title)}: «${oneLine(l.line)}»`;

/** The picked memories as text, without the lines earlier messages already carry (`shown`), and the lines it has. */
export function renderQuestionMemories(picked: QuestionMemories, shown: ReadonlySet<string> = new Set()): { text: string; lines: ReadonlySet<string> } {
  const first = shown.size === 0;
  const own = new Set<string>();
  const fresh = (lines: string[]): string[] => lines.filter((line) => !shown.has(line) && !own.has(line) && own.add(line));
  const parts: string[] = [];
  for (const [heading, lines] of [
    ['Always:', picked.always.map(memoryLine)],
    ['Rules and preferences that may apply:', picked.rules.map(memoryLine)],
    ['Memories:', picked.memories.map(memoryLine)],
    ["Lines from the user's notes, newest first (day, note, exact words):", picked.note_lines.map(noteLine)],
  ] as const) {
    const left = fresh([...lines]);
    if (left.length > 0) parts.push(`${heading}\n${left.join('\n')}`);
  }
  if (parts.length === 0) return { text: '', lines: own };
  const intro = first
    ? `Looked up by the app for the message below; the user did not write it. ${oneLine(picked.how_to_read)}`
    : 'Looked up by the app for the message below, beside what is above.';
  return { text: `<${TAG}>\n${intro}\n\n${parts.join('\n\n')}\n</${TAG}>`, lines: own };
}

/** The memories an older Engine lists, newest first. */
interface ListedMemory { id: number; scope?: string; node_id?: string | null; content: string; category: string | null; created_at: string; valid_at?: string | null; invalid_at?: string | null }
const STEERS = new Set(['rule', 'preference', 'correction']);
const OLDER_ENGINE_CHARS = 6000;

/**
 * An Engine from before it could pick ignores the question and lists its newest memories: the
 * plugin can reach a computer ahead of the Engine. Those are better than none, the rules first. One filed
 * on a note is left out unless that note is open: it may be a rule for that note alone (Codex, #922).
 */
function fromList(all: readonly ListedMemory[], openNote: string | undefined): QuestionMemories {
  let left = OLDER_ENGINE_CHARS;
  const listed = all.filter((m) => m.scope !== 'node' || m.node_id === openNote);
  const ranked = [...listed.filter((m) => STEERS.has(m.category ?? '')), ...listed.filter((m) => !STEERS.has(m.category ?? ''))];
  const kept = ranked.filter((m) => m.content.length <= left && (left -= m.content.length) >= 0).map((m): PickedMemory => ({
    id: m.id, content: m.content, category: m.category, day: (m.valid_at ?? m.created_at).slice(0, 10),
    ...(m.invalid_at ? { until: m.invalid_at.slice(0, 10) } : {}),
  }));
  return {
    always: [], note_lines: [],
    rules: kept.filter((m) => STEERS.has(m.category ?? '')), memories: kept.filter((m) => !STEERS.has(m.category ?? '')),
    how_to_read: 'These are the newest memories, not picked for the question. When two disagree, the later is usually right. "until" marks a past fact.',
  };
}

/** Ask the Engine what a question needs. Throws when it can't say. */
export async function fetchQuestionMemories(call: EngineCall, asked: QuestionAsked): Promise<QuestionMemories> {
  const env = parseEnvelope(await call('list-memories', { ...asked })) as { ok?: boolean; data?: Partial<QuestionMemories>; error?: { message?: string } };
  if (!env.ok) throw new Error(env.error?.message ?? 'list-memories failed');
  const data = env.data;
  if (Array.isArray(data?.rules) && Array.isArray(data.note_lines)) return data as QuestionMemories;
  if (!Array.isArray(data?.memories)) throw new Error('list-memories gave no memories');
  return fromList(data.memories as unknown as ListedMemory[], asked.open_note);
}

const textOf = (message: UIMessage): string => message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n').trim();

/** What the last message asks, with the end of the conversation before it. */
export function questionOf(messages: readonly UIMessage[]): QuestionAsked | null {
  const last = messages[messages.length - 1];
  const question = last?.role === 'user' ? textOf(last) : '';
  if (question === '') return null;
  // The newest first, so a long answer does not push out what the user said before it.
  let context = '';
  for (let i = messages.length - 2; i >= 0 && context.length < CONTEXT_CHARS; i--) {
    const text = textOf(messages[i]!).slice(0, 700);
    if (text !== '') context = context === '' ? text : `${text}\n${context}`;
  }
  return { question: question.slice(0, QUESTION_CHARS), ...(context !== '' ? { context: context.slice(-CONTEXT_CHARS) } : {}) };
}

/** The messages as the model gets them: each message's own pick ahead of its text. */
export function withQuestionMemories(messages: UIMessage[], blocks: ReadonlyMap<string, string>): UIMessage[] {
  return messages.map((message) => {
    const block = message.role === 'user' ? blocks.get(message.id) : undefined;
    if (!block) return message;
    const at = message.parts.findIndex((part) => part.type === 'text');
    if (at < 0) return message;
    // One text, since some OpenAI-compatible hosts take only a string there.
    return { ...message, parts: message.parts.map((part, i) => (i === at && part.type === 'text' ? { ...part, text: `${block}\n\n${part.text}` } : part)) };
  });
}

/** How long a message waits for its pick. */
const PATIENCE_MS = 20_000;

/** The answer, or null once the user stops the message or it takes too long. */
async function unlessStopped<T>(answer: Promise<T>, ms: number, signal: AbortSignal | undefined): Promise<T | null> {
  let done = (): void => {};
  const stopped = new Promise<null>((resolve) => { done = () => resolve(null); });
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done);
  if (signal?.aborted) done();
  try { return await Promise.race([answer, stopped]); } finally { clearTimeout(timer); signal?.removeEventListener('abort', done); }
}

/** One conversation's picks, by message. A message sent again keeps the one it had. */
export class ConversationMemories {
  private readonly picks = new Map<string, { text: string; lines: ReadonlySet<string> }>();

  constructor(private readonly pick: (asked: QuestionAsked) => Promise<QuestionMemories>, private readonly patienceMs = PATIENCE_MS) {}

  /** The messages with what the vault remembers. When the pick fails or takes too long, the last one goes as it is. */
  async around(messages: UIMessage[], signal?: AbortSignal): Promise<UIMessage[]> {
    const last = messages[messages.length - 1];
    const asked = questionOf(messages);
    if (last && asked && !this.picks.has(last.id)) {
      try {
        const picked = await unlessStopped(this.pick(asked), this.patienceMs, signal);
        if (picked) {
          // Only what the messages still here carry: one may have left the conversation since.
          const shown = new Set(messages.flatMap((message) => [...this.picks.get(message.id)?.lines ?? []]));
          this.picks.set(last.id, renderQuestionMemories(picked, shown));
        } else if (!signal?.aborted) console.warn('[chat] memories not looked up: the Engine took too long');
      } catch (error) {
        console.warn(`[chat] memories not looked up: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return withQuestionMemories(messages, new Map([...this.picks].map(([id, { text }]) => [id, text])));
  }
}
