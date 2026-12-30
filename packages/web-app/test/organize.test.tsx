import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { engine, ToolError } from '../src/lib/server.js';
import { ChangeAll, changeAll, failedWords, lookAt } from '../src/organize/bulk.js';
import { fixOf } from '../src/organize/report.js';
import { sharedWords, SurveyUntyped } from '../src/organize/survey.js';
import { useToasts } from '../src/lib/toasts.js';
import { changedHere, kindWords, parseDefault, propagationWords, schemaTrouble, type TypeField } from '../src/schema/schema.js';
import { linesOf } from '../src/schema/field-form.js';
import { rollupWords, shortName } from '../src/schema/rollups.js';
import { choose } from '../../chat-ui/test/choose.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('a change on many notes', () => {
  const ids = Array.from({ length: 1100 }, (_, i) => `n${i}`);
  const done = (n: number, operation?: string) => ({ data: { updated: n, skipped: 0, errors: [], ...(operation ? { operation_id: operation } : {}) } as never, warnings: [] });

  it('goes in calls of at most 500, and gathers every undo', async () => {
    const sizes: number[] = [];
    vi.spyOn(engine, 'run').mockImplementation(async (_, args) => { const { query, dry_run: dry } = args as { query: { node_ids: string[] }; dry_run: boolean }; expect(dry).toBe(false); sizes.push(query.node_ids.length); return done(query.node_ids.length, `op${sizes.length}`); });
    expect(await changeAll({ ids }, { add_types: ['recipe'] })).toEqual({ updated: 1100, failed: [], operations: ['op1', 'op2', 'op3'] });
    expect(sizes).toEqual([500, 500, 100]);
  });

  it('says what was done when a later call fails, and throws when nothing was', async () => {
    let call = 0;
    vi.spyOn(engine, 'run').mockImplementation(async () => { call++; if (call > 1) throw new Error('busy'); return done(500, 'op1'); });
    expect(await changeAll({ ids }, {})).toMatchObject({ updated: 500, operations: ['op1'], stopped: new Error('busy') });
    vi.spyOn(engine, 'run').mockRejectedValue(new Error('no'));
    await expect(changeAll({ ids }, {})).rejects.toThrow('no');
  });

  it('adds up what a look finds', async () => {
    vi.spyOn(engine, 'run').mockImplementation(async (_, args) => ({ data: { matched: (args as { query: { node_ids: string[] } }).query.node_ids.length, would_update: 10, would_skip: 1, would_fail: 0, preview: [] } as never, warnings: [] }));
    expect(await lookAt({ ids }, {})).toMatchObject({ matched: 1100, would_update: 30, would_skip: 3 });
  });

  it('writes nothing until the look was seen', async () => {
    const calls: boolean[] = [];
    vi.spyOn(engine, 'run').mockImplementation(async (_, args) => { const dry = (args as { dry_run: boolean }).dry_run; calls.push(dry); return dry ? { data: { matched: 1, would_update: 1, would_skip: 0, would_fail: 0, preview: [{ node_id: 'a', title: 'Bean stew', file_path: 'Import/Bean stew.md', changes: { path_changed: { from: 'Import', to: 'Recipes' } } }] } as never, warnings: [] } : done(1, 'op'); });
    const closed = vi.fn();
    render(<ChangeAll title="Move?" action="Move them" which={{ query: { types: ['recipe'] } }} change={{ set_directory: 'Recipes' }} said={(notes) => `${notes} moved.`} onClose={closed} />);
    expect(await screen.findByText('Import → Recipes')).toBeTruthy();
    expect(calls).toEqual([true]);
    fireEvent.click(screen.getByText('Move them'));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(calls).toEqual([true, false]);
  });
});

describe('types by likeness', () => {
  it('says which notes refused the type, also when none took it', async () => {
    const survey = { survey_id: 's', scope: { notes: 2, surveyed: 2, not_indexed: 0, truncated: false }, groups: [{ group: 1, notes: 2, cohesion: 1, samples: [{ id: 'a', title: 'Bean stew', path: 'Bean stew.md' }], shared: { folders: [], title_patterns: [], label_lines: [], headings: [], fields: [] } }], ungrouped: { notes: 0, samples: [] } };
    vi.spyOn(engine, 'run').mockImplementation(async (name, args) => ({ data: (name === 'list-schemas' ? [{ name: 'recipe', has_schema: true, node_count: 0 }] : name === 'update-node' ? { updated: 0, skipped: 0, errors: [{ node_id: 'a', file_path: 'Import/Bean stew.md', error: 'serves: not a number' }] } : 'members_of' in (args as object) ? { total: 1, members: [{ id: 'a', title: 'Bean stew', path: '' }] } : survey) as never, warnings: [] }));
    const said = renderHook(() => useToasts()).result;
    render(<SurveyUntyped />);
    choose(await screen.findByLabelText('Type for Bean stew'), 'recipe');
    fireEvent.click(screen.getByText('Give 2 a type'));
    await waitFor(() => expect(said.current.map((toast) => toast.text)).toContain('1 node could not be changed. Bean stew: serves: not a number'));
    expect(failedWords([])).toBe('');
  });
});

describe('the report', () => {
  it('takes the notes and the field of a row from the report’s own suggestion', () => {
    const row = { id: 'task-status-missing', title: '', notes: 2, next: [{ tool: 'query-nodes', arguments: { types: ['task'] } }, { tool: 'update-node', arguments: { query: { types: ['task'], fields: { status: { exists: false } } }, set_fields: { status: '<value>' } } }] };
    expect(fixOf(row)).toEqual({ query: { types: ['task'], fields: { status: { exists: false } } }, field: 'status' });
    // A suggestion for one note is no change for all of them.
    expect(fixOf({ ...row, next: [{ tool: 'update-node', arguments: { node_id: 'x', set_fields: { date: '<YYYY-MM-DD>' } } }] })).toBeNull();
  });

  it('says what a group has in common, and leaves out what few of it have', () => {
    const none = { folders: [], title_patterns: [], label_lines: [], headings: [], fields: [] };
    expect(sharedWords({ ...none, folders: [{ name: '/', share: 0.9 }], label_lines: [{ name: 'Date', share: 0.5 }, { name: 'Attendees', share: 0.4 }, { name: 'Room', share: 0.1 }] })).toBe('in the top folder, with lines for Date, Attendees');
    expect(sharedWords(none)).toBe('');
  });
});

describe('the schema in words', () => {
  it('names what a field holds', () => {
    expect(kindWords({ type: 'list', list_item_type: 'reference', reference_target: 'person' })).toBe('Links to person');
    expect(kindWords({ type: 'enum', enum_values: ['a', 'b'] })).toBe('Choice of 2');
    expect(kindWords({ type: 'list', list_item_type: 'string' })).toBe('List');
  });

  it('reads a default as the field’s own kind of value', () => {
    expect([parseDefault('', 'number'), parseDefault('4.5', 'number'), parseDefault('soon', 'number')]).toEqual([null, 4.5, undefined]);
    expect([parseDefault('Yes', 'boolean'), parseDefault('false', 'boolean'), parseDefault('maybe', 'boolean')]).toEqual([true, false, undefined]);
    expect(parseDefault('a, b,, ', 'list')).toEqual(['a', 'b']);
    expect(linesOf(' open \n\ndone\nopen')).toEqual(['open', 'done']);
  });

  it('counts only what a type really changed', () => {
    const field = { required_override: false, default_value_override: { overridden: true }, enum_values_override: ['a', 'b'], enum_groups_override: null, ai_guessable_override: true, global_field: { required: false, enum_values: ['a', 'b'], ai_guessable: false } } as unknown as TypeField;
    expect(changedHere(field)).toEqual(['default_value', 'ai_guessable']);
  });

  it('says what a change does to the notes', () => {
    expect(propagationWords({ nodes_affected: 5, nodes_rerendered: 0, defaults_populated: 1, fields_orphaned: 4 })).toEqual(['1 node gets the default value.', '4 values stay in their nodes, but are no longer part of the type.']);
    expect(propagationWords({ nodes_affected: 5, nodes_rerendered: 0, defaults_populated: 0, fields_orphaned: 0 })).toEqual([]);
  });

  it('gives each reason of a refusal, not only their number', () => {
    expect(schemaTrouble(new ToolError('VALIDATION_FAILED', 'Schema change rejected: 1 validation group(s).', { groups: [{ reason: 'REQUIRED_MISSING', field: 'owner', count: 2, message: '2 node(s) are missing' }, { reason: 'UNKNOWN_FIELD', field: 'due', count: 1, message: 'Claim references' }] }))).toBe('2 nodes have no “owner”, which is required. There is no field “due” any more.');
    expect(schemaTrouble(new Error('gone'))).toBe('gone');
  });

  it('names a figure the way the Engine takes it, never twice', () => {
    expect(shortName('Tasks done, 2026!', [])).toBe('tasks_done_2026');
    expect(shortName('99% done', ['done'])).toBe('done_2');
    expect(shortName('???', [])).toBe('figure');
    const relation = { name: 'tasks', direction: 'incoming' as const, field: 'project', filter: { types: ['task'] } };
    expect(rollupWords({ name: 'x', relation: 'tasks', metric: { op: 'percentage', matching_filter: { fields: { status: { eq: 'done' } } } } }, relation)).toBe('Share of task whose project is this node, with status done');
    expect(rollupWords({ name: 'x', relation: 'tasks', metric: { op: 'max', field: 'due' } }, relation)).toBe('Last due among task whose project is this node');
  });
});
