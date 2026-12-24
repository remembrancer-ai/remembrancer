import { envelopeOk, envelopePreviewed } from './envelope.js';
import type { ChatUIPart } from './types.js';

export interface DynamicToolPart {
  type: 'dynamic-tool';
  toolName: string;
  toolCallId: string;
  state: 'input-streaming' | 'input-available' | 'output-available' | 'output-error';
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

/** What a tool does, in the words an answer's steps use. */
interface Words {
  /** The step's own row. */
  name: string;
  /** While it runs. */
  now: string;
  /** Once done, for how many times it was; null for one that needs no mention. */
  done: ((times: number) => string) | null;
}

const words = (name: string, now: string, done: Words['done']): Words => ({ name, now, done });
const some = (one: string, many: (n: number) => string) => (n: number): string => (n === 1 ? one : many(n));

const SEARCH = words('Search your notes', 'Searching your notes', () => 'searched your notes');
const MEMORY = words('Look through memories', 'Looking through memories', () => 'looked through memories');
const CHANGE = words('Change nodes', 'Changing nodes', some('changed a node', (n) => `made ${n} changes`));

const TOOLS: Readonly<Record<string, Words>> = {
  'query-nodes': SEARCH,
  'traverse-nodes': SEARCH,
  'survey-nodes': SEARCH,
  'project-evidence': SEARCH,
  'get-node': words('Read a node', 'Reading a node', some('read a node', (n) => `read ${n} nodes`)),
  'list-memories': MEMORY,
  'get-memory': MEMORY,
  'web-search': words('Search the web', 'Searching the web', () => 'searched the web'),
  'fetch-url': words('Read a web page', 'Reading a web page', some('read a web page', (n) => `read ${n} web pages`)),
  'create-node': words('Create a node', 'Creating a node', some('created a node', (n) => `created ${n} nodes`)),
  'update-node': words('Change a node', 'Changing a node', some('changed a node', (n) => `made ${n} changes`)),
  'batch-mutate': CHANGE,
  'delete-node': words('Delete a node', 'Deleting a node', some('deleted a node', (n) => `deleted ${n} nodes`)),
  'create-memory': words('Save a memory', 'Saving a memory', some('saved a memory', (n) => `saved ${n} memories`)),
  'update-memory': words('Change a memory', 'Changing a memory', some('changed a memory', (n) => `changed ${n} memories`)),
  'expire-memory': words('Retire a memory', 'Retiring a memory', some('retired a memory', (n) => `retired ${n} memories`)),
  'usage-report': words('Check what was spent', 'Checking what was spent', () => 'checked what was spent'),
  'vault-stats': words('Check the vault', 'Checking the vault', () => 'checked the vault'),
  // The view it draws stands in the answer, and the tools it loads show in what they do.
  'present-viz': words('Show a view', 'Preparing a view', null),
  'load-vault-tools': words('Look for the right tool', 'Looking for the right tool', null),
};

const TRY = words('Try a change', 'Trying a change', () => 'tried a change without making it');

function wordsFor(part: DynamicToolPart): Words {
  // A preview changes nothing, and must not read as if it had. A finished call's result says which it was:
  // some tools preview unless told otherwise, and one without `dry_run` drops it and goes ahead.
  const tried = part.state === 'output-available' ? envelopePreviewed(part.output)
    : (part.input as { dry_run?: unknown } | null | undefined)?.dry_run === true;
  if (tried) return TRY;
  const known = Object.hasOwn(TOOLS, part.toolName) ? TOOLS[part.toolName] : undefined;
  if (known) return known;
  const said = part.toolName.replaceAll(/[-_]+/g, ' ').trim() || 'vault tool';
  return words(said[0]!.toUpperCase() + said.slice(1), `Running “${said}”`, () => `ran “${said}”`);
}

/** The step's own row: "Search your notes". */
export function stepName(part: DynamicToolPart): string {
  return wordsFor(part).name;
}

export function isToolPart(part: ChatUIPart): part is ChatUIPart & DynamicToolPart {
  return part.type === 'dynamic-tool';
}

/** What a call that a stopped turn left without a result is saved with (#283); the words are chat-core's. */
export const INTERRUPTED_TEXT = 'Interrupted: this tool call did not finish.';

/** A call saved after its turn was stopped before it had a result. */
export function stepInterrupted(part: DynamicToolPart): boolean {
  return part.state === 'output-error' && part.errorText === INTERRUPTED_TEXT;
}

/** A call that has its answer and it was a refusal or an error. */
export function stepFailed(part: DynamicToolPart): boolean {
  return (part.state === 'output-error' && !stepInterrupted(part)) || (part.state === 'output-available' && !envelopeOk(part.output));
}

/** Everything the model did for an answer on one line: "Searched your notes and read 3 notes, 5 steps". */
export function stepsLine(steps: readonly ChatUIPart[]): string {
  const calls = steps.filter(isToolPart);
  if (calls.length === 0) return 'Thought about it';
  const times = new Map<Words, number>();
  for (const call of calls) {
    if (call.state !== 'output-available' || stepFailed(call)) continue;
    const said = wordsFor(call);
    // A tool this list has no words for gets new ones each time.
    const same = [...times.keys()].find((w) => w.name === said.name) ?? said;
    times.set(same, (times.get(same) ?? 0) + 1);
  }
  const did = [...new Set([...times].flatMap(([w, n]) => (w.done ? [w.done(n)] : [])))];
  const all = did.length === 0 ? (times.size > 0 ? 'prepared a view' : 'looked for an answer')
    : did.length === 1 ? did[0]! : `${did.slice(0, -1).join(', ')} and ${did.at(-1)}`;
  const failed = calls.filter(stepFailed).length;
  const stopped = calls.filter(stepInterrupted).length;
  return `${all[0]!.toUpperCase()}${all.slice(1)}${calls.length > 1 ? `, ${calls.length} steps` : ''}${failed > 0 ? `, ${failed} failed` : ''}${stopped > 0 ? `, ${stopped} not finished` : ''}`;
}

/** What the model is doing now, for a message still being written; null while its answer's text arrives. */
export function doingNow(parts: readonly ChatUIPart[]): string | null {
  const last = parts.filter((part) => part.type !== 'text' || (part.text ?? '').trim() !== '').at(-1);
  if (last?.type === 'text') return null;
  return last && isToolPart(last) && (last.state === 'input-streaming' || last.state === 'input-available') ? wordsFor(last).now : 'Thinking';
}
