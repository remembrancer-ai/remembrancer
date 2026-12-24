import { describe, expect, it, vi } from 'vitest';
import { vaultSettingsFrom } from '@vault/settings-registry';
import {
  vizSpecRules, VIZ_SPEC_RULES, buildInterpretSystem, buildBoardPlanSystem, presentVizSchema, PRESENT_VIZ_SCHEMA,
  vizArgs, createPresentVizTool, DEFAULT_VAULT_NAMES, type VizVaultNames,
} from '../src/index.js';
import { interpretSchema } from '../src/viz-interpret.js';

/**
 * The viz prompts' examples come from the vault map (#449). With the map at its defaults, or read
 * from an Engine older than the map, every prompt and schema is the default text below.
 */

// The rules block with the map at its defaults. #890 rewrote how a field is filtered (2026-12-20).
const DEFAULT_RULES = `- kind: table (compare fields in columns), kanban (cards grouped by a field), list (simple checkbox view), calendar (month grid plotted by a date field). Default to table; use kanban when the request implies grouping, calendar when it centers on dates.
- title: short human label for the card header, e.g. 'tasks · status != done'.
- query: query-nodes arguments. types (array) scopes to node types, spelled as in the vocabulary; several show the notes of any of them. Leave it out only when the request names no type of note. fields holds per-field filters ({"status":{"eq":"open"}}); query is free-text hybrid search — topical text ONLY, never a substitute for a field filter (names, dates and times such as "this week" or "upcoming" are field filters); a request for a topic that names no type of note is the topic in query, with no types; also available: path_prefix (a folder, e.g. "Projects/"), title_contains, sort_by (title|file_mtime|indexed_at, or a field of the type), sort_order, limit.
- How a field is filtered depends on its kind, given after its name in the vocabulary. Any other operator finds nothing:
  - enum: eq, ne, one_of.
  - string: contains, eq, ne, one_of.
  - number: eq, ne, one_of, gt, gte, lt, lte.
  - date: eq, ne, gt, gte, lt, lte.
  - boolean: eq true or false.
  - list: includes, with one value ({"includes":"<value>"}).
  - link (names another note: a person, a company, a project): contains, with the name as the request gives it ({"contains":"<name>"}).
  - any kind: exists true (has a value) or false (empty).
- Dates are ISO YYYY-MM-DD strings. For a day that should move with the calendar, write $today, with whole days added or taken off when needed ($today+7d, $today-1d), as the value of eq, ne, gt, gte, lt or lte; the view fills in the real day each time it is read, so it stays right tomorrow. Use it for every relative phrase: due today is {"eq":"$today"}, overdue is {"lt":"$today"}, the next seven days is {"gte":"$today","lt":"$today+7d"}. Write a fixed date only when the request names one (today's date is below).
- display_fields: the 2-4 fields that matter for this view (8 max).
- group_by: the field rows are grouped by: a kanban's columns (kanban defaults to status), or a table's or list's sections, one per value (only when asked for; omit it for no sections). date_field: the calendar's date field — required for kind calendar. end_date_field: optional, for items that run from one date to another (a start and an end): the date field where each item ends; the item then shows on every day between.
- Filter only on fields the chosen type actually has (vocabulary below), and use exact enum spellings.`;

// The present-viz schema as it was before the map (main at 9fa25d25).
const SCHEMA_BEFORE_THE_MAP = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'title', 'query', 'display_fields'],
  properties: {
    kind: { type: 'string', enum: ['table', 'kanban', 'list', 'calendar'], description: 'How to render: table (sortable columns), kanban (grouped board), list (checkbox list), calendar (month grid by date field).' },
    title: { type: 'string', description: 'Short human query label shown on the card, e.g. \'tasks · project = "Vault Engine" · status != done\'.' },
    query: {
      type: 'object',
      additionalProperties: true,
      description: 'query-nodes arguments: types, fields (operator filters), query (hybrid search), path_prefix, path_dir, sort_by, sort_order, limit, offset, title_contains, title_eq, and other query-nodes args (join_filters, without_*, references, node_ids, modified_since, created_since, full_text, full_text_words, search_mode, link_counts, where). A table that sorts or filters by a link count shows the Links in / Links out / Unresolved links columns.',
      properties: {
        types: { type: 'array', items: { type: 'string' }, description: 'The view shows notes of any of these types.' },
        query: { type: 'string' },
        fields: { type: 'object' },
        path_prefix: { type: 'string' },
        path_dir: { type: 'string' },
        sort_by: { type: 'string', description: 'Any field, such as "due" (notes without it come last), or title, file_mtime, indexed_at, created_at, inlink_count, outlink_count, unresolved_link_count.' },
        sort_order: { type: 'string', enum: ['asc', 'desc'] },
        limit: { type: 'number' },
        offset: { type: 'number' },
        title_contains: { type: 'string' },
        title_eq: { type: 'string' },
        join_filters: { type: 'array', items: { type: 'object' } },
        without_joins: { type: 'array', items: { type: 'object' } },
        without_types: { type: 'array', items: { type: 'string' } },
        without_titles: { type: 'array', items: { type: 'string' } },
        without_fields: { type: 'array', items: { type: 'string' } },
        without_node_ids: { type: 'array', items: { type: 'string' } },
        without_path_prefix: { type: 'string' },
        references: { type: 'object', description: 'Notes linked to one note: {target, rel_type?, direction?}.' },
        node_ids: { type: 'array', items: { type: 'string' } },
        modified_since: { type: 'string' },
        created_since: { type: 'string' },
        full_text: { type: 'string', description: 'Exact text in the title or body.' },
        full_text_words: { type: 'string', description: 'Whole words, in order, in the title or body.' },
        without_title_contains: { type: 'string' },
        search_mode: { type: 'string', enum: ['fts', 'semantic', 'hybrid'] },
      },
    },
    display_fields: { type: 'array', items: { type: 'string' }, description: 'Fields to show (max 8), e.g. ["status","due","project"].' },
    group_by: { type: 'string', description: 'The field rows are grouped by. Kanban: its columns (default "status"). Table or list: one section per value; omit it for no sections.' },
    date_field: { type: 'string', description: 'Calendar date field to plot by (e.g. "due"). Required when kind is "calendar".' },
    end_date_field: { type: 'string', description: 'Calendar only, optional: the date field where each item ends. An item with both dates shows on every day from its date_field date to this one.' },
    pin: { type: 'boolean', description: 'Pin the card to the canvas immediately. Only when the user explicitly asked to pin.' },
    replace: { type: 'boolean', description: 'Take the place of the card you showed just before in this answer. Use it to correct or narrow that card, not to show a second set of notes.' },
  },
} as const;


/** An Engine older than the map, as the current installation stores it: no vault domain, wiki
 *  at its defaults (nothing stored), curator with three active project statuses. */
const OLDER_ENGINE = vaultSettingsFrom({
  wiki: { effective: {} },
  curator: { effective: { activeStatuses: ['open', 'in-progress', 'next'], topicDir: null } },
});

/** A vault whose tasks are "todo" notes with a "state" field. */
const OTHER: VizVaultNames = {
  ...DEFAULT_VAULT_NAMES,
  taskType: 'todo', taskStatusField: 'state', taskActiveStatuses: ['doing'], taskDoneStatuses: ['finished'],
  taskTickStatus: 'finished', taskUntickStatus: 'todo', dueField: 'deadline', dateField: null, scheduledField: null,
};

/** No task kind, no status field, no date fields: every example is neutral. */
const NONE: VizVaultNames = { ...OTHER, taskType: null, taskStatusField: null, dueField: null };

const NOW = new Date('2026-07-25T10:00:00');

describe('with the vault map at its defaults', () => {
  it('the rules block is the default text', () => {
    expect(VIZ_SPEC_RULES).toBe(DEFAULT_RULES);
    for (const names of [undefined, DEFAULT_VAULT_NAMES, OLDER_ENGINE]) expect(vizSpecRules(names)).toBe(DEFAULT_RULES);
  });

  it('the interpreter and board-plan prompts carry it unchanged', () => {
    for (const vault of [undefined, OLDER_ENGINE]) {
      const vocab = { types: [], ...(vault ? { vault } : {}) };
      expect(buildInterpretSystem(vocab, NOW)).toBe(buildInterpretSystem({ types: [] }, NOW));
      expect(buildInterpretSystem(vocab, NOW)).toContain(`Spec rules:\n${DEFAULT_RULES}\n`);
      expect(buildBoardPlanSystem(vocab, [], NOW)).toContain(`Spec rules (for add_viz / replace_viz specs):\n${DEFAULT_RULES}\n`);
    }
  });

  it('the present-viz schema is the schema from before the map', () => {
    expect(PRESENT_VIZ_SCHEMA).toEqual(SCHEMA_BEFORE_THE_MAP);
    expect(presentVizSchema(OLDER_ENGINE)).toEqual(SCHEMA_BEFORE_THE_MAP);
    // The interpreter's is that one without `pin` and `replace`, and with a sort by any field (#890).
    const { pin: _pin, replace: _replace, ...props } = SCHEMA_BEFORE_THE_MAP.properties;
    const sort_by = { type: 'string', description: 'title, file_mtime, indexed_at, or a field of the type.' };
    expect(interpretSchema(OLDER_ENGINE)).toEqual({ ...SCHEMA_BEFORE_THE_MAP, properties: { ...props, query: { ...props.query, properties: { ...props.query.properties, sort_by } } } });
  });

  it('a kanban without group_by still fetches status', () => {
    const spec = { kind: 'kanban', title: 't', query: { types: ['task'] }, display_fields: ['due'] };
    expect(vizArgs(spec)).toEqual({ types: ['task'], include_fields: ['due', 'status'], limit: 50 });
    expect(vizArgs(spec, OLDER_ENGINE)).toEqual(vizArgs(spec));
  });
});

describe('with a vault\'s own names', () => {
  it('the examples use them and teach none of the default names', () => {
    const rules = vizSpecRules(OTHER);
    expect(rules).toContain(`e.g. 'todos · state != finished'.`);
    expect(rules).toContain('per-field filters ({"state":{"eq":"doing"}})');
    expect(rules).toContain("a kanban's columns (kanban defaults to state)");
    expect(rules).not.toMatch(/tasks|status|"open"|done/);
    expect(buildInterpretSystem({ types: [], vault: OTHER }, NOW)).toContain(rules);
    expect(buildBoardPlanSystem({ types: [], vault: OTHER }, [], NOW)).toContain(rules);
  });

  it('the present-viz schema uses them', () => {
    const p = presentVizSchema(OTHER).properties;
    expect(p.title.description).toBe('Short human query label shown on the card, e.g. \'todos · project = "Vault Engine" · state != finished\'.');
    expect(p.display_fields.description).toBe('Fields to show (max 8), e.g. ["state","deadline","project"].');
    expect(p.group_by.description).toBe('The field rows are grouped by. Kanban: its columns (default "state"). Table or list: one section per value; omit it for no sections.');
    expect(p.date_field.description).toBe('Calendar date field to plot by (e.g. "deadline"). Required when kind is "calendar".');
    expect(interpretSchema(OTHER).properties.title.description).toBe(p.title.description);
  });

  it('a list also fetches the task status field its checkbox reads', () => {
    const list = { kind: 'list', title: 't', query: {}, display_fields: ['due'], group_by: 'status' };
    expect(vizArgs(list, OTHER).include_fields).toEqual(['due', 'status', 'state']);
    expect(vizArgs({ ...list, group_by: undefined }).include_fields).toEqual(['due', 'status']);
  });

  it('present-viz verifies a kanban with the vault\'s status field', async () => {
    const call = vi.fn(async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { nodes: [], total: 0 } }) }] }));
    const tool = createPresentVizTool(call, OTHER);
    expect(JSON.stringify((tool.inputSchema as { jsonSchema: unknown }).jsonSchema)).toContain('todos · project');
    await tool.execute!({ kind: 'kanban', title: 'mine', query: { types: ['todo'] }, display_fields: [] }, { toolCallId: 'x', messages: [] });
    expect(call).toHaveBeenCalledWith('query-nodes', { types: ['todo'], include_fields: ['state'], limit: 50 });
  });
});

describe('with none', () => {
  it('the examples are neutral', () => {
    const rules = vizSpecRules(NONE);
    expect(rules).toContain(`e.g. '<type> · <field> != <value>'.`);
    expect(rules).toContain('per-field filters ({"<field>":{"eq":"<value>"}})');
    expect(rules).toContain("a kanban's columns (set it for kanban)");
    expect(rules).not.toMatch(/tasks|todos|status|state/);
    const p = presentVizSchema(NONE).properties;
    expect(p.title.description).toBe("Short human query label shown on the card, e.g. '<type> · <field> != <value>'.");
    expect(p.display_fields.description).toBe('Fields to show (max 8), e.g. ["project"].');
    expect(p.group_by.description).toBe('The field rows are grouped by. Kanban: its columns. Table or list: one section per value; omit it for no sections.');
    expect(p.date_field.description).toBe('Calendar date field to plot by. Required when kind is "calendar".');
  });

  it('a kanban without group_by fetches no status field', () => {
    expect(vizArgs({ kind: 'kanban', title: 't', query: {}, display_fields: ['due'] }, NONE).include_fields).toEqual(['due']);
  });
});

describe('vizArgs: the completed-day field is not a view\'s business (#841)', () => {
  const spec = (kind: 'list' | 'kanban' | 'table' | 'calendar', group_by?: string) =>
    ({ kind, title: 't', query: {}, display_fields: ['due'], ...(group_by ? { group_by } : {}) });

  it('is never fetched: Engine keeps it when a view changes a task\'s status', () => {
    // A vault map that names the field, handed over whole, as the plugin hands it.
    const named = { ...DEFAULT_VAULT_NAMES, taskCompletedField: 'completedDate' } as VizVaultNames;
    expect(vizArgs(spec('list'), named).include_fields).toEqual(['due', 'status']);
    expect(vizArgs(spec('kanban'), named).include_fields).toEqual(['due', 'status']);
    expect(vizArgs(spec('kanban', 'priority'), named).include_fields).toEqual(['due', 'priority']);
    expect(vizArgs(spec('table'), named).include_fields).toEqual(['due', 'status']);
  });
});
