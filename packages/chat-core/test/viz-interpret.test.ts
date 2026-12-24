import { describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { checkVizSpec, interpretedSpec, interpretVizSpec, buildInterpretSystem, buildInterpretPrompt } from '../src/viz-interpret.js';
import { sanitizeBoardPlan, serializeBoardContext } from '../src/board-plan-interpret.js';
import type { VizVocabulary } from '../src/viz-vocab.js';
import type { VizSpec } from '../src/viz-emit.js';

const VOCAB: VizVocabulary = { types: [{ name: 'task', count: 312, fields: [
  { name: 'status', type: 'enum', enum_values: ['open', 'done'] },
  { name: 'due', type: 'date' },
] }] };

const GOOD_SPEC = {
  kind: 'kanban', title: 'open tasks', query: { types: ['task'], fields: { status: { eq: 'open' } } },
  display_fields: ['status', 'due'], group_by: 'status',
};

const USAGE = {
  inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 40, text: 40 },
};

const modelReturning = (...texts: string[]) => {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text: texts[Math.min(i++, texts.length - 1)]! }],
      finishReason: 'stop', usage: USAGE, warnings: [],
    }),
  });
};

describe('buildInterpretSystem', () => {
  it('carries the vocabulary and ends with the date line (cache-stable prefix)', () => {
    const sys = buildInterpretSystem(VOCAB, new Date('2026-07-25T10:00:00'));
    expect(sys).toContain('task (312): status: enum(open|done)');
    expect(sys.trimEnd().split('\n').at(-1)).toMatch(/^Today is .*2026-07-25/);
  });

  it('substitutes a judgment-call line instead of a blank line when the vocabulary is empty', () => {
    const sys = buildInterpretSystem({ types: [] });
    expect(sys).toContain('(no schema vocabulary available — use your judgment for type and field names)');
    expect(sys).not.toMatch(/\n\n\n/); // no blank line left where the vocabulary would have rendered
  });
});

describe('buildInterpretPrompt', () => {
  it('tweak mode embeds the current spec and the minimal-change instruction', () => {
    const current = GOOD_SPEC as unknown as VizSpec;
    const p = buildInterpretPrompt('group by due', current);
    expect(p).toContain(JSON.stringify(current));
    expect(p).toContain('ONLY this change');
  });
  it('create mode is just the request', () => {
    expect(buildInterpretPrompt('open tasks')).toContain('open tasks');
    expect(buildInterpretPrompt('open tasks')).not.toContain('ONLY this change');
  });
});

describe('interpretVizSpec', () => {
  it('returns the sanitized spec + usage on a valid object', async () => {
    const got = await interpretVizSpec({ text: 'open tasks', vocab: VOCAB, model: modelReturning(JSON.stringify(GOOD_SPEC)) });
    expect(got.ok).toBe(true);
    if (got.ok) {
      expect(got.spec.kind).toBe('kanban');
      expect(got.usage.outputTokens).toBe(40);
    }
  });

  it('retries once on an invalid spec and sums usage across attempts', async () => {
    const bad = JSON.stringify({ ...GOOD_SPEC, kind: 'pie' });
    const got = await interpretVizSpec({ text: 'x', vocab: VOCAB, model: modelReturning(bad, JSON.stringify(GOOD_SPEC)) });
    expect(got.ok).toBe(true);
    if (got.ok) expect(got.usage.outputTokens).toBe(80); // 40 + 40
  });

  it('fails after a second invalid attempt with the validation message', async () => {
    const bad = JSON.stringify({ ...GOOD_SPEC, kind: 'pie' });
    const got = await interpretVizSpec({ text: 'x', vocab: VOCAB, model: modelReturning(bad, bad) });
    expect(got).toMatchObject({ ok: false, error: expect.stringContaining('kind') });
  });

  it('strips unknown query keys through sanitizeVizInput', async () => {
    const sneaky = JSON.stringify({ ...GOOD_SPEC, query: { ...GOOD_SPEC.query, evil: 1 } });
    const got = await interpretVizSpec({ text: 'x', vocab: VOCAB, model: modelReturning(sneaky) });
    if (got.ok) expect(got.spec.query).not.toHaveProperty('evil');
  });

  it('reports a model error as ok:false (no throw)', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => { throw new Error('relay down'); } });
    const got = await interpretVizSpec({ text: 'x', vocab: VOCAB, model });
    expect(got.ok).toBe(false);
  });

  it('a model whose doGenerate never resolves still settles ok:false within timeoutMs (shared deadline, never hangs)', async () => {
    const model = new MockLanguageModelV4({ doGenerate: () => new Promise<never>(() => {}) });
    const got = await interpretVizSpec({ text: 'x', vocab: VOCAB, model, timeoutMs: 25 });
    expect(got.ok).toBe(false);
  });
});

describe('a described view is checked against the vault (#890)', () => {
  const V: VizVocabulary = { types: [
    { name: 'task', count: 9, fields: [
      { name: 'status', type: 'enum', enum_values: ['open', 'done'] }, { name: 'due', type: 'date' }, { name: 'size', type: 'number' },
      { name: 'context', type: 'list', list_item_type: 'enum', enum_values: ['work', 'personal'] },
      { name: 'project', type: 'list', list_item_type: 'reference', reference_target: 'project' },
      { name: 'archived', type: 'boolean' },
    ] },
    { name: 'meeting', count: 4, fields: [{ name: 'date', type: 'reference', reference_target: 'daily-note', linked_day: true }] },
  ] };
  const spec = (types: string[] | undefined, fields: Record<string, unknown>): VizSpec =>
    ({ kind: 'table', title: 't', query: { ...(types ? { types } : {}), fields }, display_fields: [] });
  const fieldsOf = (types: string[], fields: Record<string, unknown>) => {
    const r = checkVizSpec(spec(types, fields), V);
    return 'value' in r ? r.value.query.fields : r.error;
  };

  it('says one value on a list or a link the way that kind is filtered', () => {
    expect(fieldsOf(['task'], { context: { eq: 'work' } })).toEqual({ context: { includes: 'work' } });
    expect(fieldsOf(['task'], { context: { one_of: ['work'] } })).toEqual({ context: { includes: 'work' } });
    expect(fieldsOf(['task'], { project: { includes: 'Atlas' } })).toEqual({ project: { contains: 'Atlas' } });
    expect(fieldsOf(['task'], { project: { one_of: ['Atlas'] } })).toEqual({ project: { contains: 'Atlas' } });
  });

  it("puts a value and a type in the vault's own spelling, and a number or yes/no out of quotes", () => {
    expect(fieldsOf(['task'], { status: { one_of: ['Open', 'done'] }, context: { includes: 'Work' } })).toEqual({ status: { one_of: ['open', 'done'] }, context: { includes: 'work' } });
    expect(fieldsOf(['task'], { size: { lt: '3' }, archived: { eq: 'false' }, due: { exists: 'false' } })).toEqual({ size: { lt: 3 }, archived: { eq: false }, due: { exists: false } });
    expect(fieldsOf(['task'], { size: { one_of: ['1', 3] } })).toEqual({ size: { one_of: [1, 3] } });
    const r = checkVizSpec(spec(['Task'], {}), V);
    expect('value' in r && r.value.query.types).toEqual(['task']);
  });

  it('a link that stands for a day takes day comparisons', () => {
    expect(fieldsOf(['meeting'], { date: { gte: '$today-7d' } })).toEqual({ date: { gte: '$today-7d' } });
  });

  it('refuses what the vault does not have, naming what it does', () => {
    expect(checkVizSpec(spec(['book'], {}), V)).toEqual({ error: 'there is no type "book": the types are task, meeting' });
    expect(fieldsOf(['task'], { owner: { eq: 'x' } })).toMatch(/type "task" has no field "owner": its fields are status, due/);
    expect(fieldsOf(['task'], { status: { eq: 'todo' } })).toBe('"status" has no value "todo": its values are open, done');
    expect(fieldsOf(['task'], { due: { contains: '2026' } })).toMatch(/"due" is a date field, which "contains" can't filter: use eq, ne, gt/);
    expect(fieldsOf(['task'], { context: { one_of: ['work', 'personal'] } })).toMatch(/"context" is a list field, which "one_of" can't filter: use includes, exists/);
    expect(fieldsOf(['task', 'meeting'], { status: { eq: 'open' } })).toMatch(/type "meeting" has no field "status"/);
  });

  it("leaves alone a filter the view already had, a template's placeholder, and a vault it knows nothing of", () => {
    const current = spec(['task'], { status: { eq: 'archived' } });
    expect(checkVizSpec({ ...current, title: 'renamed' }, V, current)).toEqual({ value: { ...current, title: 'renamed' } });
    expect(fieldsOf(['task'], { project: { contains: '{{title}}' } })).toEqual({ project: { contains: '{{title}}' } });
    expect(checkVizSpec(spec(['anything'], { x: { eq: 1 } }), { types: [] })).toEqual({ value: spec(['anything'], { x: { eq: 1 } }) });
  });

  it("a sort by one of the type's fields is the view's own sort, not an error", async () => {
    const raw = (kind: string) => JSON.stringify({ ...GOOD_SPEC, kind, query: { types: ['task'], sort_by: 'due', sort_order: 'desc' } });
    const got = await interpretVizSpec({ text: 'x', vocab: VOCAB, model: modelReturning(raw('table')) });
    expect(got).toMatchObject({ ok: true, spec: { query: { types: ['task'], sort_by: 'due', sort_order: 'desc' }, column_sort: { field: 'due', order: 'desc' } } });
    // A table keeps the sort only while its column is shown, so it is shown (Codex, #895).
    const sorted = interpretedSpec({ ...GOOD_SPEC, kind: 'table', query: { types: ['task'], sort_by: 'size' }, display_fields: ['status'] }, V);
    expect(sorted).toMatchObject({ value: { display_fields: ['status', 'size'], column_sort: { field: 'size', order: 'asc' } } });
    const full = interpretedSpec({ ...GOOD_SPEC, kind: 'table', query: { types: ['task'], sort_by: 'size' }, display_fields: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }, V);
    expect('value' in full && full.value.display_fields).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'size']);
    // However the type is written (Codex, #895).
    const cased = interpretedSpec({ ...GOOD_SPEC, kind: 'table', query: { types: ['Task'], sort_by: 'due' } }, V);
    expect(cased).toMatchObject({ value: { query: { types: ['task'] }, column_sort: { field: 'due', order: 'asc' } } });
    // A kanban has no column sort: Engine orders the cards in its columns.
    const kanban = await interpretVizSpec({ text: 'x', vocab: VOCAB, model: modelReturning(raw('kanban')) });
    expect(kanban).toMatchObject({ ok: true, spec: { query: { sort_by: 'due', sort_order: 'desc' } } });
    expect(kanban.ok && kanban.spec.column_sort).toBeUndefined();
    // A field the type doesn't have is an error, which the model gets one chance to correct.
    expect(interpretedSpec({ ...GOOD_SPEC, kind: 'table', query: { types: ['task'], sort_by: 'deadline' } }, V))
      .toMatchObject({ error: expect.stringContaining('sort_by must be one of') });
  });

  describe('a view of several types (Codex, #895)', () => {
    const BOTH: VizVocabulary = { types: [V.types[0]!, { name: 'project', count: 2, fields: [{ name: 'status', type: 'enum', enum_values: ['open', 'paused'] }] }] };
    const any = { any: [{ types: ['task'] }, { types: ['project'] }] };
    const asked = (types: string[], fields: Record<string, unknown>, current?: VizSpec) => interpretedSpec(spec(types, fields), BOTH, current);

    it('shows the notes of any of them, which Engine reads from a where group and not from a list', () => {
      const r = asked(['task', 'project'], { status: { one_of: ['open', 'paused'] } });
      expect(r).toEqual({ value: { ...spec(undefined, { status: { one_of: ['open', 'paused'] } }), query: { fields: { status: { one_of: ['open', 'paused'] } }, where: any } } });
      expect(interpretedSpec(spec(Array.from({ length: 9 }, () => 'task'), {}), BOTH)).toEqual({ error: 'a view can show at most 8 types' });
    });

    it('is read back to the model as a list, and stays any of them when something else changes', () => {
      const saved: VizSpec = { kind: 'table', title: 't', query: { where: any }, display_fields: [] };
      expect(buildInterpretPrompt('sort it', saved)).toContain('"query":{"types":["task","project"]}');
      expect(serializeBoardContext([{ card_id: 'c', kind: 'viz', title: 't', spec: saved as unknown as Record<string, unknown> }])).toContain('"types":["task","project"]');
      expect(asked(['task', 'project'], {}, saved)).toMatchObject({ value: { query: { where: any } } });
    });

    it('written out as a group by the model, is checked as the list it means (Codex, #897)', () => {
      const written = (fields: Record<string, unknown>, where: unknown = any) => interpretedSpec({ kind: 'table', title: 't', query: { where, fields }, display_fields: [] }, BOTH);
      expect(written({ status: { eq: 'Open' } })).toMatchObject({ value: { query: { where: any, fields: { status: { eq: 'open' } } } } });
      expect(written({ status: { eq: 'bogus' } })).toEqual({ error: '"status" has no value "bogus": its values are open, done, paused' });
      expect(written({}, { any: [{ types: ['task'] }, { types: ['book'] }] })).toMatchObject({ error: expect.stringContaining('there is no type "book"') });
      expect(sanitizeBoardPlan({ summary: 's', ops: [{ op: 'add_from_query', kind: 'node', query: { where: any, fields: { status: { eq: 'bogus' } } } }] }, [], BOTH)).toMatchObject({ error: expect.stringContaining('has no value "bogus"') });
    });

    it('beside one type of its own, is a second condition: shown as it is, and kept', () => {
      const saved: VizSpec = { kind: 'table', title: 't', query: { types: ['task'], where: any }, display_fields: [] };
      expect(buildInterpretPrompt('sort it', saved)).toContain(JSON.stringify(saved.query));
      expect(interpretedSpec({ ...saved, kind: 'list' }, BOTH, saved)).toMatchObject({ value: { kind: 'list', query: { types: ['task'], where: any } } });
    });

    it('a saved list of several, notes that have them all, keeps that meaning, and a field only one has', () => {
      const saved = spec(['task', 'project'], {});
      expect(asked(['task', 'project'], { due: { lt: '$today' } }, saved)).toMatchObject({ value: { query: { types: ['task', 'project'], fields: { due: { lt: '$today' } } } } });
      // "Has no due day" is met by a project, which has no such field; "due before today" never is.
      expect(asked(['task', 'project'], { due: { exists: false } })).toMatchObject({ value: { query: { where: any, fields: { due: { exists: false } } } } });
      expect(asked(['task', 'project'], { nothing: { exists: false } })).toMatchObject({ error: expect.stringContaining('has no field "nothing"') });
      // Asked for afresh, the same filter would leave every project out.
      expect(asked(['task', 'project'], { due: { lt: '$today' } })).toMatchObject({ error: expect.stringContaining('type "project" has no field "due"') });
    });

    it('a board plan reads them the same way, in its views and in the notes it pins', () => {
      const plan = (op: Record<string, unknown>) => sanitizeBoardPlan({ summary: 's', ops: [op] }, [], BOTH);
      expect(plan({ op: 'add_viz', spec: spec(['task', 'project'], {}) })).toMatchObject({ value: { ops: [{ spec: { query: { where: any } } }] } });
      expect(plan({ op: 'add_from_query', kind: 'node', query: { types: ['task', 'project'] } })).toMatchObject({ value: { ops: [{ query: { where: any } }] } });
      // The notes a plan pins are held to the rules a view is (Codex, #895).
      const pin = (query: Record<string, unknown>) => plan({ op: 'add_from_query', kind: 'node', query });
      expect(pin({ types: Array.from({ length: 9 }, () => 'task') })).toEqual({ error: 'add_from_query: a view can show at most 8 types' });
      expect(pin({ types: ['book'] })).toEqual({ error: 'add_from_query: there is no type "book": the types are task, project' });
      expect(pin({ types: ['Task'], fields: { project: { includes: 'Atlas' } } })).toMatchObject({ value: { ops: [{ query: { types: ['task'], fields: { project: { contains: 'Atlas' } } } }] } });
      expect(plan({ op: 'add_viz', spec: { ...spec(['task'], {}), query: { types: ['task'], sort_by: 'due' } } }))
        .toMatchObject({ value: { ops: [{ spec: { query: { sort_by: 'due' }, column_sort: { field: 'due', order: 'asc' } } }] } });
    });
  });

  it("keeps a condition the view had already, and refuses one of the model's own, which nothing checks", () => {
    const where = { any: [{ fields: { due: { exists: false } } }, { fields: { due: { lt: '$today' } } }] };
    const today: VizSpec = { ...spec(['task'], {}), query: { types: ['task'], where } };
    expect(interpretedSpec({ ...today, kind: 'list' }, V, today)).toMatchObject({ value: { kind: 'list', query: { types: ['task'], where } } });
    expect(interpretedSpec(today, V)).toEqual({ error: '"where" can\'t be written here: put each filter in fields, and several types in types' });
  });

  it('a type the vault has but whose fields are not known is not refused (Codex, #895)', () => {
    const some: VizVocabulary = { ...V, other_types: ['recipe', 'Trip'] };
    expect(checkVizSpec(spec(['recipe'], { anything: { eq: 1 } }), some)).toEqual({ value: spec(['recipe'], { anything: { eq: 1 } }) });
    expect(checkVizSpec(spec(['trip'], {}), some)).toMatchObject({ value: { query: { types: ['Trip'] } } });
    expect(checkVizSpec(spec(['book'], {}), some)).toEqual({ error: 'there is no type "book": the types are task, meeting, recipe, Trip' });
    // Nor one the view being changed names already.
    expect(checkVizSpec(spec(['gone'], {}), some, spec(['gone'], {}))).toMatchObject({ value: { query: { types: ['gone'] } } });
  });

  it('the model gets one chance to correct it, then the request fails with the reason', async () => {
    const bad = JSON.stringify({ ...GOOD_SPEC, query: { types: ['book'] } });
    const fixed = await interpretVizSpec({ text: 'x', vocab: VOCAB, model: modelReturning(bad, JSON.stringify(GOOD_SPEC)) });
    expect(fixed.ok).toBe(true);
    const failed = await interpretVizSpec({ text: 'x', vocab: VOCAB, model: modelReturning(bad) });
    expect(failed).toEqual({ ok: false, error: 'there is no type "book": the types are task' });
  });

  it("the views of a board plan are checked the same way, a replaced view's own filters aside", () => {
    const own = spec(['task'], { status: { eq: 'archived' } });
    const card = { card_id: 'c1', kind: 'viz', title: 't', spec: own as unknown as Record<string, unknown> };
    const plan = (op: Record<string, unknown>) => sanitizeBoardPlan({ summary: 's', ops: [op] }, [card], V);
    expect(plan({ op: 'add_viz', spec: spec(['book'], {}) })).toEqual({ error: 'add_viz: there is no type "book": the types are task, meeting' });
    expect('value' in plan({ op: 'replace_viz', card_id: 'c1', spec: { ...own, kind: 'list' } })).toBe(true);
  });
});
