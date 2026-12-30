import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { engine, ToolError } from '../src/lib/server.js';
import { viewFromAddress } from '../src/pages/explore.js';
import { FieldForm } from '../src/schema/field-form.js';
import { FieldPage } from '../src/schema/field-page.js';
import { notAllowedHere, refusalWords, schemaTrouble, withField, type GlobalField, type Override, type NamedValue, type Refusal, type TypeDetail, type TypeField } from '../src/schema/schema.js';
import { ClaimField, OverrideField } from '../src/schema/type-dialogs.js';
import { TypePage } from '../src/schema/type-page.js';
import { useToasts } from '../src/lib/toasts.js';
import { choose, optionsOf } from '../../chat-ui/test/choose.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const viewOf = (address: string) => viewFromAddress(new URL(address, 'http://x').searchParams.get('view'))!;

it('links each item of a list field to the nodes that hold it (#987)', async () => {
  vi.spyOn(engine, 'run').mockImplementation(async (name) => ({
    data: (name === 'list-field-values'
      ? { values: [{ value: 'boat', count: 3, item: true }, { value: 'boat', count: 1 }], total_nodes: 4, total_distinct: 2 }
      : { name: 'tags', field_type: 'list', list_item_type: 'string', enum_values: null, enum_groups: null, claimed_by_types: [], node_count: 4, orphan_count: 0, required: false, default_value: null }) as never,
    warnings: [],
  }));
  render(<FieldPage name="tags" onMoved={() => {}} onGone={() => {}} />);
  const links = await screen.findAllByRole('link', { name: 'boat' });
  expect(links.map((link) => viewOf(link.getAttribute('href')!).query.fields)).toEqual([{ tags: { includes: 'boat' } }, { tags: { eq: 'boat' } }]);
  expect(vi.mocked(engine.run)).toHaveBeenCalledWith('list-field-values', expect.objectContaining({ field_name: 'tags', list_items: true }));
});

it('keeps a field of one type to the nodes of that type', () => {
  expect(viewOf(withField('mood', { of: 'recipe' })).query).toEqual({ types: ['recipe'], fields: { mood: { exists: true } }, limit: 50 });
  expect(viewOf(withField('mood')).query).toEqual({ fields: { mood: { exists: true } }, limit: 50 });
});

/** A type's field as `describe-schema` gives it, the same as the shared field unless said otherwise. */
const typeField = (own: Partial<TypeField>, allowed: Partial<Record<Override, boolean>> = {}): TypeField => ({
  name: 'status', type: 'enum', required: false, ai_guessable: false, default_value: null, enum_values: ['open', 'done'], required_override: null, default_value_override: { overridden: false },
  enum_values_override: null, enum_groups_override: null, ai_guessable_override: null, sort_order: 0,
  global_field: { field_type: 'enum', overrides_allowed: allowed, reference_target: null, list_item_type: null, enum_values: ['open', 'done'], required: false, default_value: null, ai_guessable: false }, ...own,
});
const task = { name: 'task', fields: [], orphan_field_names: [] } as unknown as TypeDetail;
const claimsSent = (): unknown[] => vi.mocked(engine.run).mock.calls.filter(([name]) => name === 'update-schema').map(([, args]) => (args as { update_field_claims: unknown[] }).update_field_claims[0]);
const nothingChanges = { propagation: { nodes_affected: 0, nodes_rerendered: 0, defaults_populated: 0, fields_orphaned: 0 } };

it('clears a setting of the type’s own that the shared field no longer allows (#1010)', async () => {
  vi.spyOn(engine, 'run').mockResolvedValue({ data: nothingChanges as never, warnings: [] });
  const field = typeField({ required: true, required_override: true });
  expect(notAllowedHere(field)).toEqual(['required']);
  expect(notAllowedHere(typeField({ required: true, required_override: true }, { required: true }))).toEqual([]);
  render(<OverrideField type={task} field={field} onClose={() => {}} onShared={() => {}} />);
  expect(screen.getByText('Required on this type: Yes. On the shared field: No.')).toBeTruthy();
  expect(screen.queryByText(/is the same on every type/)).toBeNull();
  fireEvent.click(screen.getByText('Use the shared settings…'));
  await screen.findByText('No nodes change.');
  fireEvent.click(screen.getByText('Use the shared settings'));
  await waitFor(() => expect(claimsSent()).toEqual([{ field: 'status', required: null }, { field: 'status', required: null }]));
});

it('sends only what was changed, and nothing of the type’s own when set back to the shared field', async () => {
  vi.spyOn(engine, 'run').mockResolvedValue({ data: nothingChanges as never, warnings: [] });
  const all = { required: true, default_value: true, enum_values: true, ai_guessable: true };
  render(<OverrideField type={task} field={typeField({ required: true, required_override: true, enum_values: ['open'], enum_values_override: ['open'] }, all)} onClose={() => {}} onShared={() => {}} />);
  fireEvent.click(screen.getByLabelText('Required'));
  fireEvent.change(screen.getByLabelText('Choices, one on each line'), { target: { value: 'open\ndone' } });
  fireEvent.click(screen.getByText('Next'));
  await waitFor(() => expect(claimsSent()).toEqual([{ field: 'status', required: null, default_value_overridden: false, enum_values_override: null }]));
});

/** A list of choices, three shared, two of them the type's own. */
const subtype = typeField({
  name: 'subtype', type: 'list', list_item_type: 'enum', enum_values: ['Vendor', 'Client'], enum_values_override: ['Vendor', 'Client'],
  global_field: { field_type: 'list', overrides_allowed: { enum_values: true }, reference_target: null, list_item_type: 'enum', enum_values: ['Author', 'Vendor', 'Client'], required: false, default_value: null, ai_guessable: false },
});

it('shows and changes the choices of a type’s own for a list of choices too', async () => {
  vi.spyOn(engine, 'run').mockResolvedValue({ data: nothingChanges as never, warnings: [] });
  render(<OverrideField type={task} field={subtype} onClose={() => {}} onShared={() => {}} />);
  const choices = screen.getByLabelText('Choices, one on each line') as HTMLTextAreaElement;
  expect(choices.value).toBe('Vendor\nClient');
  fireEvent.change(choices, { target: { value: '' } });
  fireEvent.click(screen.getByText('Next'));
  expect(screen.getByText('Give it at least one choice.')).toBeTruthy();
  fireEvent.change(choices, { target: { value: 'Vendor\nClient\nPartner' } });
  fireEvent.click(screen.getByText('Next'));
  await waitFor(() => expect(claimsSent()).toEqual([{ field: 'subtype', enum_values_override: ['Vendor', 'Client', 'Partner'] }]));
});

it('says a field without choices is the same on every type, whatever the shared field allows for them', () => {
  render(<OverrideField type={task} field={typeField({ type: 'string' }, { enum_values: true })} onClose={() => {}} onShared={() => {}} />);
  expect(screen.getByText(/is the same on every type/)).toBeTruthy();
  expect(screen.queryByText('Next')).toBeNull();
});

it('shows the choices of a type’s own on its page, on a click', async () => {
  const company = { name: 'company', node_count: 2, default_directory: null, filename_template: null, field_coverage: {}, orphan_field_names: [], relationship_views: { state: 'ok', relations: [], rollups: [] }, fields: [subtype, typeField({ required: true, required_override: true })] };
  vi.spyOn(engine, 'run').mockImplementation(async (name) => ({ data: (name === 'describe-schema' ? company : []) as never, warnings: [] }));
  render(<TypePage name="company" onGone={() => {}} />);
  const own = await screen.findByRole('button', { name: 'own choices' });
  expect(own.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Vendor, Client')).toBeNull();
  fireEvent.click(own);
  expect(screen.getByText('Vendor, Client')).toBeTruthy();
  fireEvent.click(own);
  expect(screen.queryByText('Vendor, Client')).toBeNull();
  // The table shows a type's other settings already.
  expect(screen.getByText('own required').tagName).toBe('SPAN');
});

it('names the types whose own settings a change stops allowing, and clears them only then', async () => {
  const sent: Array<Record<string, unknown>> = [];
  vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
    if (name !== 'update-global-field') return { data: [] as never, warnings: [] };
    sent.push(args as Record<string, unknown>);
    if ((args as { clear_type_overrides?: boolean }).clear_type_overrides) return { data: { operation_id: 'op' } as never, warnings: [] };
    throw new ToolError('CONFIRMATION_REQUIRED', 'A type has its own settings', { type_overrides: [{ type: 'task', field: 'due', overrides: ['required'] }] });
  });
  const closed = vi.fn();
  const due = { name: 'due', field_type: 'date', description: null, enum_values: null, enum_groups: null, enum_groups_hash: 'h', reference_target: null, default_value: null, required: false, ai_guessable: false, list_item_type: null, overrides_allowed: { required: true }, claimed_by_types: ['task'], node_count: 0, orphan_count: 0 } as GlobalField;
  render(<FieldForm field={due} onClose={closed} />);
  const may = (): HTMLElement => screen.getByLabelText('required');
  fireEvent.click(may());
  fireEvent.click(screen.getByText('Save'));
  expect(await screen.findByText(/won’t allow: task \(required\)\./)).toBeTruthy();
  // Another choice is another question.
  fireEvent.click(may());
  expect(screen.getByText('Save')).toBeTruthy();
  fireEvent.click(may());
  fireEvent.click(screen.getByText('Save'));
  fireEvent.click(await screen.findByText('Clear and save'));
  await waitFor(() => expect(closed).toHaveBeenCalled());
  expect(sent.map((args) => args['clear_type_overrides'])).toEqual([undefined, undefined, true]);
});

it('makes a list of choices, with a default only from among them', async () => {
  vi.spyOn(engine, 'run').mockImplementation(async (name) => ({ data: (name === 'create-global-field' ? { operation_id: 'op' } : []) as never, warnings: [] }));
  const made = (): unknown[] => vi.mocked(engine.run).mock.calls.filter(([name]) => name === 'create-global-field').map(([, args]) => args);
  const saved = vi.fn();
  render(<FieldForm onClose={() => {}} onSaved={saved} />);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'subtype' } });
  choose(screen.getByLabelText('Field type'), 'list');
  expect(screen.queryByLabelText('Choices, one on each line')).toBeNull();
  choose(screen.getByLabelText('Item type'), 'enum');
  fireEvent.click(screen.getByText('Add field'));
  expect(screen.getByText('Give it at least one choice.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Choices, one on each line'), { target: { value: 'Vendor\nClient' } });
  fireEvent.change(screen.getByLabelText('Default, separated by commas'), { target: { value: 'Client, Vendr' } });
  fireEvent.click(screen.getByText('Add field'));
  expect(screen.getByText('The default “Vendr” isn’t one of the choices.')).toBeTruthy();
  expect(made()).toEqual([]);
  fireEvent.change(screen.getByLabelText('Default, separated by commas'), { target: { value: 'Client' } });
  fireEvent.click(screen.getByLabelText('choices'));
  fireEvent.click(screen.getByText('Add field'));
  await waitFor(() => expect(saved).toHaveBeenCalledWith('subtype'));
  expect(made()).toEqual([expect.objectContaining({ name: 'subtype', field_type: 'list', list_item_type: 'enum', enum_values: ['Vendor', 'Client'], default_value: ['Client'], overrides_allowed: { enum_values: true } })]);
});

const status = { name: 'status', field_type: 'enum', description: null, enum_values: ['open', 'done'], enum_groups: null, enum_groups_hash: 'h', reference_target: null, default_value: null, required: false, ai_guessable: false, list_item_type: null, overrides_allowed: {}, claimed_by_types: ['project'], node_count: 3, orphan_count: 3 } as GlobalField;
const misfit = (values: Record<string, number>, nodes: string[], field = 'status', stored: Record<string, NamedValue['stored_as']> = {}): Refusal => ({
  reason: 'ENUM_INVALID', field, count: Object.values(values).reduce((sum, n) => sum + n, 0), invalid_values: Object.entries(values).map(([value, count]) => ({ value, count, ...(stored[value] ? { stored_as: stored[value] } : {}) })), sample_nodes: nodes.map((title) => ({ id: title.toLowerCase(), title })),
});
/** An Engine that refuses the look with these reasons, and takes the write, or refuses it too. */
function refusing(groups: Refusal[], write?: Refusal[]): Array<Record<string, unknown>> {
  const sent: Array<Record<string, unknown>> = [];
  const refuse = (found: Refusal[]): never => { throw new ToolError('VALIDATION_FAILED', 'Schema change rejected: 1 validation group(s).', { groups: found.map((group) => ({ ...group, message: '1 node(s) have values not in enum' })) }); };
  vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
    if (name === 'describe-global-field') return { data: status as never, warnings: [] };
    if ((args as { dry_run?: boolean }).dry_run) return refuse(groups);
    sent.push(args as Record<string, unknown>);
    return write ? refuse(write) : { data: { operation_id: 'op' } as never, warnings: [] };
  });
  return sent;
}
const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name, hidden: true }) as HTMLButtonElement;
const target = (name: string): string => screen.getByRole('link', { name, hidden: true }).getAttribute('href')!;
const ways = (select: HTMLElement): string[] => optionsOf(select).map((option) => option.text);

it('says which values don’t fit, and adds the field with what was picked for each, in one change (#1011)', async () => {
  const sent = refusing([misfit({ active: 2, Started: 1 }, ['Roof', 'Venue', 'Plants'])]);
  const closed = vi.fn();
  function Toasts() { return <>{useToasts().map((toast) => <p key={toast.id}>{toast.text}{toast.undo && ' Undo'}</p>)}</>; }
  render(<><ClaimField type={task} field="status" onClose={closed} /><Toasts /></>);
  expect(await screen.findByText('3 nodes have a value in “status” that isn’t one of the choices.')).toBeTruthy();
  const active = screen.getByLabelText('What to do with “active”'), started = screen.getByLabelText('What to do with “Started”');
  expect(ways(active)).toEqual(['Add “active” to the choices', 'Change it to “open”', 'Change it to “done”', 'Change it to “Started”', 'Leave the field empty']);
  expect(viewOf(target('2 nodes with active')).query).toEqual({ types: ['task'], fields: { status: { eq: 'active' } }, limit: 50 });
  expect(screen.getByText('project has this field too, and gets the added choices as well.')).toBeTruthy();
  // One value can take in the other, but not once that one is no choice either.
  choose(started, 'to:active');
  expect(ways(active)).not.toContain('Change it to “Started”');
  choose(active, 'clear');
  expect(button('Add field').disabled).toBe(true);
  choose(active, 'add');
  fireEvent.click(button('Add field'));
  await waitFor(() => expect(closed).toHaveBeenCalled());
  expect(sent).toEqual([expect.objectContaining({ name: 'task', add_field_claims: [{ field: 'status', sort_order: 0 }], value_fixes: [{ field: 'status', value: 'active', action: 'add_choice' }, { field: 'status', value: 'Started', action: 'change', to: 'active' }] })]);
  expect(screen.getByText('task has status now. Undo')).toBeTruthy();
});

it('says at once how many nodes have a value already, while the rest is checked (#1073)', async () => {
  let answer: (found: object) => void = () => {};
  vi.spyOn(engine, 'run').mockImplementation(async (name) => ({ data: (name === 'describe-global-field' ? status : await new Promise<object>((resolve) => { answer = resolve; })) as never, warnings: [] }));
  const held = { ...task, orphan_field_names: [{ field: 'owner', count: 4 }, { field: 'status', count: 768 }] };
  render(<ClaimField type={held} field="status" onClose={() => {}} />);
  expect(await screen.findByText('768 nodes have a value in status already.')).toBeTruthy();
  expect(screen.getByText('Checking what would change…')).toBeTruthy();
  expect(button('Add field').disabled).toBe(true);
  answer({ propagation: { ...nothingChanges.propagation, defaults_populated: 2 } });
  expect(await screen.findByText('Those values become part of the type.')).toBeTruthy();
  expect(screen.getByText('2 nodes get the default value.')).toBeTruthy();
  expect(button('Add field').disabled).toBe(false);
  cleanup();
  render(<ClaimField type={task} field="status" onClose={() => {}} />);
  await waitFor(() => expect(vi.mocked(engine.run).mock.calls.filter(([name]) => name === 'update-schema')).toHaveLength(2));
  answer(nothingChanges);
  expect(await screen.findByText('Every task gets this field, empty for now. No nodes change.')).toBeTruthy();
  expect(screen.queryByText(/already/)).toBeNull();
});

it('links straight to the one node, and never offers a list or a blank as a choice', async () => {
  const sent = refusing([misfit({ '["active"]': 1 }, ['Roof'], 'status', { '["active"]': 'list' })]);
  render(<ClaimField type={task} field="status" onClose={() => {}} />);
  expect(await screen.findByText('1 node has a value in “status” that isn’t one of the choices.')).toBeTruthy();
  expect(target('Roof')).toContain('/note/roof');
  const what = screen.getByLabelText('What to do with “active (a list)”');
  expect(what.textContent).toBe('Pick one');
  expect(ways(what)).toEqual(['Change it to “open”', 'Change it to “done”', 'Leave the field empty']);
  expect(button('Add field').disabled).toBe(true);
  choose(what, 'to:open');
  fireEvent.click(button('Add field'));
  await waitFor(() => expect(sent.map((args) => args['value_fixes'])).toEqual([[{ field: 'status', value: '["active"]', action: 'change', to: 'open' }]]));
});

it('links each value to the nodes that hold it, whatever it is', async () => {
  // 8, false and ["draft"] are texts here, 9 is a number on one node and a text on another.
  refusing([misfit({ '["someday","later"]': 2, 7: 2, true: 1, 8: 1, false: 1, '["draft"]': 1, 9: 2 }, ['Roof'], 'status', { '["someday","later"]': 'list', 7: 'number', true: 'boolean', 9: 'mixed' })]);
  render(<ClaimField type={task} field="status" onClose={() => {}} />);
  await screen.findByLabelText('What to do with “7”');
  const filter = (name: string): unknown => (viewOf(target(name)).query.fields as Record<string, unknown>)['status'];
  expect([filter('2 nodes with someday, later (a list)'), filter('2 nodes with 7'), filter('1 node with true'), filter('1 node with 8'), filter('1 node with false'), filter('1 node with ["draft"]'), filter('2 nodes with 9')])
    .toEqual([{ includes: 'someday' }, { eq: 7 }, { eq: true }, { eq: '8' }, { eq: 'false' }, { eq: '["draft"]' }, { exists: true }]);
  expect(ways(screen.getByLabelText('What to do with “["draft"]”'))[0]).toBe('Add “["draft"]” to the choices');
});

it('puts right a field the type has already, where a new choice would not help a type with its own', async () => {
  refusing([misfit({ urgent: 1 }, ['Roof'], 'priority')]);
  const own = { ...task, fields: [typeField({ name: 'priority', enum_values: ['high'], enum_values_override: ['high'] })] };
  render(<ClaimField type={own} field="status" onClose={() => {}} />);
  const urgent = await screen.findByLabelText('What to do with “urgent”');
  expect(urgent.textContent).toBe('Pick one');
  expect(ways(urgent)).toEqual(['Change it to “high”', 'Leave the field empty']);
});

it('names the nodes to look at when a change has to wait for them', async () => {
  const wrong: Refusal = { reason: 'TYPE_MISMATCH', field: 'due', count: 7, sample_nodes: [{ id: 'roof', title: 'Roof' }, { id: 'venue', title: 'Venue' }] };
  refusing([wrong, misfit({ active: 1 }, ['Roof'])]);
  const { container } = render(<ClaimField type={task} field="status" onClose={() => {}} />);
  expect(await screen.findByText('7 nodes have a value in “due” that doesn’t fit its field type.')).toBeTruthy();
  expect(target('Venue')).toContain('/note/venue');
  expect(viewOf(target('5 more')).query).toEqual({ types: ['task'], fields: { due: { exists: true } }, limit: 50 });
  expect(screen.queryByLabelText('What to do with “active”')).toBeNull();
  expect(button('Add field').disabled).toBe(true);
  expect(container.ownerDocument.body.textContent).not.toMatch(/enum|node\(s\)|validation/i);
  expect(refusalWords(wrong, { name: 'due', field_type: 'date' })).toBe('7 nodes have a value in “due” that isn’t a date.');
});

it('says what came in between when the write is refused after all', async () => {
  refusing([misfit({ active: 1 }, ['Roof'])], [misfit({ paused: 1 }, ['Venue'])]);
  render(<ClaimField type={task} field="status" onClose={() => {}} />);
  await screen.findByLabelText('What to do with “active”');
  fireEvent.click(button('Add field'));
  expect(await screen.findByText('1 node has a value in “status” that isn’t one of the choices: paused.')).toBeTruthy();
});

it.each([
  ['CLASSIFICATION_STALE_DEFINITION', { stale: [] }, /changed somewhere else/],
  ['CLASSIFICATION_INVALID_CONFIG', {}, /take it out of its group first/],
  ['CONFLICT', { reason: 'STALE_RELATIONSHIP_VIEWS' }, /figures of this type were changed/],
  ['CONFIRMATION_REQUIRED', { uncoercible: [] }, /can’t be converted/],
  ['INVALID_PARAMS', { field: 'step', node_ids: ['a', 'b'] }, /^2 nodes have a value in “step” already/],
])('has words of its own for %s', (code, details, words) => {
  const said = schemaTrouble(new ToolError(code, 'expected_enum_groups_hash for node(s)', details));
  expect(said).toMatch(words);
  expect(said).not.toMatch(/enum|node\(s\)|_/);
});
