// A small made-up vault for the sidebar panels, with the names that break a layout: long ones, a word without
// a space, one letter, none at all. `call` answers what the panels read, as the Engine would.
import type { CallFn, ProvenanceInputMetadata, WikiRebuildStatus } from '@vault/query-core';
import { defaultCall, env, inputPage, output } from '../../packages/viz-ui/test/helpers/provenance-inspector.js';
import { impactOutput, impactPage } from '../../packages/viz-ui/test/helpers/source-impact-review.js';
import { DESCRIBE_TASK, TYPES, VAULT } from '../../packages/client-core/test/form/fixtures.js';

export const LONG = 'Weekly planning meeting about the warehouse move, the new supplier and everything still left over from last month';
export const WORD = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft';
const MIDDLE = 'Project Alpha Wiki - Open questions and risks';
const PATH = `Notes/${WORD}/${LONG}.md`;

interface MadeUp { id: string; title: string | null; types: string[]; fields?: Record<string, unknown>; wikiFor?: string; parent?: string; path?: string }
export const NODES: MadeUp[] = [
  { id: 'alpha', title: 'Project Alpha', types: ['project'], fields: { status: 'in-progress', people: ['[[Avery]]', `[[${WORD}]]`, '[[Jordan Ellis]]'], context: ['work', 'personal'], size: 'large', billable: true, starts: '2026-11-02', budget: 125000, tags: ['warehouse', WORD, 'a tag with several words in it'] } },
  { id: 'long', title: LONG, types: ['meeting'], fields: { date: '[[2026-12-14]]', project: ['[[Project Alpha]]'] }, path: PATH },
  { id: 'word', title: WORD, types: ['person'] },
  { id: 'avery', title: 'Avery', types: ['person'] },
  { id: 'one', title: 'X', types: ['meeting'], fields: { date: '[[2026-12-15]]' } },
  { id: 'none', title: null, types: [], path: 'Notes/2026-12-15 1042.md' },
  { id: 'other', title: 'A node of no type with a name that takes two lines', types: [] },
  { id: 'task-long', title: `Ask about ${LONG.toLowerCase()}`, types: ['task'], fields: { status: 'open', priority: 'high', due: '2026-12-01', scheduled: '2026-11-28', project: ['[[Project Alpha]]'], blockedBy: ['[[Book the room]]'] } },
  { id: 'task-word', title: WORD.slice(0, 60), types: ['task'], fields: { status: 'in-progress', due: '2027-01-20', project: ['[[Project Alpha]]'] } },
  { id: 'task-short', title: 'Book the room', types: ['task'], fields: { status: 'open', project: ['[[Project Alpha]]'] } },
  { id: 'task-later', title: 'Order the cake, the candles and the plates for sixty people', types: ['task'], fields: { status: 'backlog', project: ['[[Project Alpha]]'] } },
  { id: 'task-done', title: 'Send the invitations to everyone on the list from last year', types: ['task'], fields: { status: 'done', completedDate: '2026-12-01', project: ['[[Project Alpha]]'] } },
  { id: 'home', title: 'Project Alpha Wiki', types: ['wiki'], wikiFor: 'alpha', fields: { wiki_status: 'behind' } },
  { id: 'sub', title: MIDDLE, types: ['wiki'], wikiFor: 'alpha', parent: 'Project Alpha Wiki' },
  { id: 'jordan', title: 'Jordan Ellis', types: ['person'] },
  { id: 'dossier', title: 'Jordan Ellis Dossier', types: ['wiki'], wikiFor: 'jordan', fields: { wiki_status: 'behind' } },
];
const byId = (id: unknown): MadeUp | undefined => NODES.find((node) => node.id === id);
export const pathOf = (node: MadeUp): string => node.path ?? `Notes/${node.title}.md`;
const row = (node: MadeUp) => ({ id: node.id, title: node.title, types: node.types, fields: node.fields ?? {}, version: 1, content_hash: null, file_path: pathOf(node) });

const input = (id: string, node: string | null, selection: string, comparison: ProvenanceInputMetadata['comparison'], more: Partial<ProvenanceInputMetadata> = {}): ProvenanceInputMetadata => {
  const page = inputPage();
  if (page.select !== 'output') throw Error('Invalid fixture');
  const of = byId(node);
  return { ...page.inputs[0]!, id, source_id: node ?? id, source: { kind: 'node', namespace: 'fixture', native_id: node ?? id }, role: 'source_material', selection, comparison, label: of?.title ?? null, path: of ? pathOf(of) : null, ...more };
};
const memory = (id: string, comparison: ProvenanceInputMetadata['comparison']): ProvenanceInputMetadata =>
  input(`memory-${id}`, null, 'memory:v1', comparison, { source: { kind: 'memory', namespace: 'fixture', native_id: id }, role: 'generated_context' });

const PAGE_INPUTS: ProvenanceInputMetadata[] = [
  input('a', 'long', 'formatted-node-body-prefix:v1', 'changed'), input('a2', 'long', 'timeline-projection:v1', 'changed'),
  input('b', 'word', 'formatted-node-body-prefix:v1', 'missing'), input('c', 'one', 'formatted-node-body-prefix:v1', 'unchanged'),
  input('d', 'other', 'formatted-node-body-prefix:v1', 'unchanged', { truncated: true }), input('n', 'none', 'formatted-node-body-prefix:v1', 'unchanged'),
  input('e', 'task-long', 'task-fields:v1', 'changed'), input('f', 'task-short', 'task-fields:v1', 'unchanged'), input('f2', 'task-short', 'salience-projection:v1', 'unchanged'),
  memory('7', 'changed'), memory('8', 'unchanged'),
  input('system', null, 'system:v1', 'comparison_unknown', { source_id: null, source: null, origin: 'opaque', role: 'generated_context' }),
];
const DOSSIER_INPUTS: ProvenanceInputMetadata[] = [
  input('j', 'jordan', 'dossier-subject:v1', 'unchanged'), input('k', 'long', 'dossier-body:v1', 'changed'), input('l', 'word', 'dossier-meeting:v1', 'unchanged'),
  input('m', 'other', 'dossier-note-title:v1', 'unchanged'),
  input('memory-11', null, 'dossier-memory:v1', 'unchanged', { source: { kind: 'memory', namespace: 'fixture', native_id: '11' }, role: 'generated_context' }),
];

const TOLD = 'Avery said the move is on the 14th, unless the supplier cancels, and that the old racks can be left where they are until someone has asked the landlord about them.';
const memories = [1, 2, 3].map((id) => ({ id, content: id === 2 ? `The archive is at https://example.com/${WORD}/${WORD}` : TOLD, category: 'fact', created_at: '2026-12-20T09:00:00Z', valid_at: '2026-12-14T00:00:00Z', invalid_at: id === 3 ? '2026-12-20T00:00:00Z' : null, evidence_kind: 'note', evidence_node_id: 'long' }));

const run = { id: 7, ts: '2026-12-10T03:00:00Z', outcome: 'written', error: null, cost_usd: 0.42, input_tokens: 1, output_tokens: 1, duration_ms: 1 };
const curatorStatus = (project: string): WikiRebuildStatus => ({
  project, kind: 'project', root_node_id: 'alpha', source: null, in_progress: null, paused: false,
  models: { planning: 'Planner', page: 'Writer', home: 'Writer' }, latest_run: run, last_written: run,
  daily_budget: { cap_usd: 1, spent_usd: 0.25, remaining_usd: 0.75 },
}) as WikiRebuildStatus;
export const wikiApi = { status: async () => curatorStatus('Project Alpha'), setPaused: async (_project: string, paused: boolean) => ({ paused }) };

/** A link to a node, as the lists of a node's links have it. */
const linksOf = (node: MadeUp) => {
  const names = `[[${node.title}]]`;
  const incoming: Record<string, unknown[]> = {};
  const outgoing: Record<string, unknown[]> = {};
  const add = (to: Record<string, unknown[]>, relation: string, link: object): void => { (to[relation] ??= []).push(link); };
  for (const other of NODES) {
    for (const [field, value] of Object.entries(other.fields ?? {})) if (JSON.stringify(value).includes(names)) add(incoming, field, { source_id: other.id, source_title: other.title });
    if (other.wikiFor === node.id) add(incoming, 'wiki_for', { source_id: other.id, source_title: other.title });
  }
  if (node.id === 'alpha') {
    add(incoming, 'wiki-link', { source_id: 'other', source_title: byId('other')!.title, context: `${LONG}, and also [[Project Alpha]] and https://example.com/${WORD}` });
    add(incoming, 'wiki-link', { source_id: 'none', source_title: null, context: 'see [[Project Alpha]]' });
    add(outgoing, 'people', { target_id: 'avery', target_title: 'Avery' }); add(outgoing, 'people', { target_id: 'word', target_title: WORD });
    add(outgoing, 'wiki-link', { target_id: null, target_title: LONG.replace('Weekly', 'Monthly') }); add(outgoing, 'wiki-link', { target_id: null, target_title: `${WORD}.png` });
  }
  if (node.wikiFor) add(outgoing, 'wiki_for', { target_id: node.wikiFor, target_title: byId(node.wikiFor)!.title });
  if (node.parent) add(outgoing, 'wiki_parent', { target_id: 'home', target_title: node.parent });
  return { incoming, outgoing };
};
/** As `get-node` answers it. */
export const fullNode = (id: string) => {
  const node = byId(id)!;
  const fields = { ...node.fields, ...(node.parent ? { wiki_parent: node.parent } : {}) };
  return {
    id, title: node.title, file_path: pathOf(node), types: node.types, body: '', version: 1,
    fields: Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, { value, type: 'text', source: 'frontmatter' }])),
    relationships: linksOf(node), memories,
  };
};
const CHANGES = {
  kept: true, matches_build: false, omitted: 2, counts: [{ kind: 'meeting', change: 'new', count: 3 }, { kind: 'task', change: 'edited', count: 2 }],
  changes: [
    { kind: 'meeting', change: 'new', id: 'long', title: LONG }, { kind: 'meeting', change: 'new', id: 'one', title: 'X' }, { kind: 'meeting', change: 'new', id: 'word', title: WORD },
    { kind: 'task', change: 'edited', id: 'task-long', title: byId('task-long')!.title }, { kind: 'task', change: 'removed', id: null, title: null },
  ],
};
const history = ['edit-note', 'update-node', 'rename-node', 'batch-mutate'].map((tool, i) => ({
  operation_id: `op${i}`, timestamp: `2026-12-${20 - i}T09:00:00Z`, source_tool: tool, description: i === 1 ? `updated ${WORD} and ${LONG}` : `edit session: ${LONG}`,
  node_count: i + 1, schema_count: 0, global_field_count: 0, status: i === 2 ? 'undone' : i === 3 ? 'expired' : 'active', made_by: i === 0 ? 'a program with quite a long name of its own' : null,
}));
const schemaOf = (name: string): object => {
  if (name === 'task') return DESCRIBE_TASK;
  const type = TYPES.find((one) => one.name === name);
  return { ...DESCRIBE_TASK, name, display_name: type?.label ?? name, default_directory: `${name}s`,
    fields: (type?.fields ?? []).map((field) => ({ name: field.name, type: field.type, required: field.required, ai_guessable: false, default_value: null, enum_values: field.enumValues, reference_target: field.referenceTarget, list_item_type: field.listItemType, ui: null })) };
};

const refused = (code: string) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: { code, message: code }, warnings: [] }) }] });

export const call: CallFn = async (request) => {
  const a = request.arguments as Record<string, any>;
  switch (request.name) {
    case 'get-node': {
      const id = a.node_id ?? NODES.find((node) => node.title === a.title)?.id;
      return byId(id) ? env({ ...fullNode(id), ...(a.include_wiki_changes ? { wiki_changes: CHANGES } : {}) }) : refused('NOT_FOUND');
    }
    case 'get-settings': return env({ settingsDir: 'Settings', attachmentDir: 'Files', typeKey: 'types', domains: { vault: { effective: VAULT, stored: {}, version: 1, issues: [] }, curator: { effective: { tz: 'UTC' }, stored: {}, version: 1, issues: [] } } });
    case 'list-schemas': return env([{ name: 'task', display_name: 'Task', icon: '✅', has_schema: true }, ...TYPES.map(({ name, label, icon }) => ({ name, display_name: label, icon, has_schema: true }))]);
    case 'describe-schema': return env(schemaOf(a.name));
    case 'validate-node': return env({ valid: false, issues: [{ field: 'context', message: `“${WORD}” isn't one of the choices for context.` }] });
    case 'list-undo-history': return env({ operations: history, truncated: true });
    case 'list-memories': return env({ memories, total: 60 });
    case 'query-nodes': {
      const links = (a.links ?? []) as string[];
      const targets = links.map((link) => ({ link, node_id: NODES.find((node) => node.title === link || pathOf(node) === link)?.id ?? null }));
      const ids = new Set([...(a.node_ids ?? []), ...targets.map((target) => target.node_id)]);
      const nodes = NODES.filter((node) => (a.links || a.node_ids ? ids.has(node.id) : true)).map(row);
      return env({ nodes, total: nodes.length, link_targets: targets });
    }
    case 'find-affected-outputs': return env(impactPage([
      { ...impactOutput('i1', 'home'), currentness: 'changed' }, impactOutput('i2', 'sub', 'unchanged'), impactOutput('i3', 'dossier'),
    ]));
    case 'inspect-provenance': {
      if (a.select === 'node') return env({ select: 'node', outputs: [output(`${a.node_id}-3`, a.node_id), { ...output(`${a.node_id}-2`, a.node_id), currentness: 'changed' }, output(`${a.node_id}-1`, a.node_id)], current_provenance: 'captured', next_cursor: null });
      if (a.select === 'output') {
        const [node] = String(a.output_revision_id).split(/-(?=\d+$)/);
        const page = inputPage(a.output_revision_id, node);
        if (page.select !== 'output') throw Error('Invalid fixture');
        const inputs = node === 'dossier' ? DOSSIER_INPUTS : /-3$/.test(a.output_revision_id) ? PAGE_INPUTS : PAGE_INPUTS.slice(2, 6);
        return env({ ...page, output: { ...page.output, currentness: 'changed', receipt: { ...page.output.receipt, replaces_output_revision_id: /-3$/.test(a.output_revision_id) ? `${node}-2` : null } }, inputs });
      }
      if (a.select === 'input_text') return env({ select: 'input_text', output_revision_id: a.output_revision_id, input_id: a.input_id, availability: 'retained', input_digest: 'digest', next_cursor: 'next',
        segments: [{ span_index: 0, field: 'evidence', span_start: 0, span_end: 200, start: 0, end: 200, text: String(a.input_id).startsWith('memory') ? `- [fact] ${TOLD} (id: ${String(a.input_id).slice(7)})` : `${TOLD}\n\nhttps://example.com/${WORD}/${WORD}` }] });
      return defaultCall(request);
    }
    default: return refused('UNKNOWN_TOOL');
  }
};

const text = (value: string) => [{ type: 'text', text: value }];
/** A conversation with what a narrow chat has to hold: a long word, a table, code, links, a step. */
export const MESSAGES = [
  { id: 'q', role: 'user', parts: text(`What is still open for [[Project Alpha]]? See https://example.com/${WORD}/${WORD}`) },
  { id: 'a', role: 'assistant', parts: [
    ...text(`Three things are open, the first since [[${LONG}]]:\n\n- [[Book the room]] waits on [[Avery]]\n- **${WORD}** has no owner\n\n| Task | Due | Who asked for it |\n| --- | --- | --- |\n| Book the room | 14 December | Avery and everyone in the warehouse |\n| ${WORD} | none | X |\n\n\`\`\`\nremembrancer/${WORD}/${WORD}.md\n\`\`\`\n\n> [!warning] ${LONG}\n> The supplier has not answered.`),
  ] },
];
