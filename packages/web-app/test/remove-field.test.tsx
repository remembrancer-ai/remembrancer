import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { engine, ToolError } from '../src/lib/server.js';
import { useToasts } from '../src/lib/toasts.js';
import { VaultProvider } from '../src/lib/vault.js';
import { usedFor } from '../src/schema/used-for.js';
import { FieldPage } from '../src/schema/field-page.js';
import { TypePage } from '../src/schema/type-page.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type Args = { query?: { types?: string[]; without_types?: string[]; without_fields?: string[]; fields?: object }; dry_run?: boolean; set_fields?: object; name?: string };
/** A type with these leftover fields, and an Engine that counts the nodes a query names with `matched`. */
function vault({ leftovers = {}, fields = {}, matched, refuse }: { leftovers?: Record<string, number>; fields?: Record<string, string[]>; matched: (args: Args) => number; refuse?: (name: string, args: Args) => boolean }): Array<[string, Args]> {
  const writes: Array<[string, Args]> = [];
  vi.spyOn(engine, 'run').mockImplementation(async (name, given) => {
    const args = (given ?? {}) as Args;
    const reply = (data: unknown) => ({ data: data as never, warnings: [] });
    if (refuse?.(name, args)) throw new ToolError('CONTENT_HASH_MISMATCH', 'A file was saved a moment ago.');
    switch (name) {
      case 'describe-schema': return reply({ name: 'note', fields: [], node_count: 9, default_directory: null, filename_template: null, field_coverage: {}, orphan_field_names: Object.entries(leftovers).map(([field, count]) => ({ field, count })), relationship_views: { state: 'none', relations: [], rollups: [] }, relationship_views_hash: 'h' });
      case 'list-global-fields': return reply(Object.keys(fields).map((field) => ({ name: field })));
      case 'describe-global-field': return reply({ name: args.name, field_type: 'string', description: null, enum_values: null, enum_groups: null, claimed_by_types: fields[args.name!], node_count: matched(args), orphan_count: 0, required: false, default_value: null, list_item_type: null, reference_target: null, overrides_allowed: {} });
      case 'list-field-values': return reply({ values: [], total_nodes: 0, total_distinct: 0 });
      case 'query-nodes': return reply({ nodes: [], total: matched({ query: args as Args['query'] & object }) });
      case 'get-settings': return reply({ settingsDir: 'Settings', attachmentDir: '', typeKey: 'types', domains: {} });
      case 'update-node': {
        const n = matched(args);
        if (args.dry_run) return reply({ matched: n, would_update: n, would_skip: 0, would_fail: 0, preview: Array.from({ length: Math.min(n, 20) }, (_, i) => ({ node_id: `n${i}`, title: `Node ${i}`, file_path: `Node ${i}.md`, changes: { fields_set: Object.fromEntries(Object.keys(args.set_fields!).map((field) => [field, { from: '2026-03-01', to: null }])) } })) });
        writes.push([name, args]);
        return reply({ updated: n, skipped: 0, errors: [], operation_id: 'cleared' });
      }
      case 'delete-global-field': writes.push([name, args]); return reply({ operation_id: 'deleted' });
      default: return reply([]);
    }
  });
  return writes;
}
function Toasts() { return <>{useToasts().map((toast) => <p key={toast.id} role="note">{toast.text}{toast.undo && ' Undo'}</p>)}</>; }
const show = (page: React.ReactNode) => render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}>{page}<Toasts /></VaultProvider>);
const press = (name: string | RegExp): void => { fireEvent.click(screen.getByRole('button', { name, hidden: true })); };
const said = (): string[] => screen.queryAllByRole('note').map((toast) => toast.textContent!);

it('takes a leftover field off every node that has it, or off this type’s only, after showing how many (#1012)', async () => {
  const writes = vault({ leftovers: { imported: 5 }, matched: ({ query }) => (query?.types ? 5 : 12) });
  show(<TypePage name="note" onGone={() => {}} />);
  await waitFor(() => expect((screen.getByRole('button', { name: 'Remove…' }) as HTMLButtonElement).disabled).toBe(false));
  press('Remove…');
  expect(await screen.findByText('All 12 nodes that have it')).toBeTruthy();
  expect(screen.getAllByText('2026-03-01')).toHaveLength(6);
  expect(screen.getByText('And 6 more.')).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByLabelText('Only the 5 of type note'));
  expect(screen.getByRole('button', { name: 'Remove from 5 nodes', hidden: true })).toBeTruthy();
  fireEvent.click(screen.getByLabelText('All 12 nodes that have it'));
  press('Remove from 12 nodes');
  await waitFor(() => expect(said()).toContain('imported removed from 12 nodes. Undo'));
  expect(writes).toEqual([['update-node', { query: { fields: { imported: { exists: true } }, without_path_prefix: 'Settings/', without_fields: ['vault_engine_projection'] }, set_fields: { imported: null }, dry_run: false, confirm_large_batch: true }]]);
});

it('leaves a field on the nodes whose other type has it, and says so', async () => {
  const writes = vault({ leftovers: { status: 7 }, fields: { status: ['task', 'project'] }, matched: ({ query }) => (query?.without_types ? 3 : 7) });
  show(<TypePage name="note" onGone={() => {}} />);
  await waitFor(() => expect((screen.getByRole('button', { name: 'Remove…' }) as HTMLButtonElement).disabled).toBe(false));
  press('Remove…');
  expect(await screen.findByText('4 nodes of type note keep it, because their other type has this field.')).toBeTruthy();
  expect(screen.getByText('This is about 3 nodes whose type doesn’t have this field.')).toBeTruthy();
  press('Remove from 3 nodes');
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]![1].query!.without_types).toEqual(['task', 'project']);
});

it('says what Remembrancer’s own fields are for, and doesn’t offer to remove them', async () => {
  vault({ leftovers: { vault_engine_projection: 2 }, matched: () => 0 });
  show(<TypePage name="note" onGone={() => {}} />);
  expect(await screen.findByText('on 2 nodes. Marks the nodes Remembrancer writes itself, such as the journal.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Remove…' })).toBeNull();
  expect(usedFor('source')).toBeNull();
  expect(usedFor('source', ['extractor_id', 'source'])).toBe('Says where Remembrancer got a transcript from.');
  expect(['wiki_kind', 'dossier', 'dossier_web', 'extractor_id'].map((field) => usedFor(field) !== null)).toEqual([true, true, true, true]);
});

const deleting = async (values: 'keep' | 'remove', gone = vi.fn()): Promise<typeof gone> => {
  show(<FieldPage name="mood" onMoved={() => {}} onGone={gone} />);
  fireEvent.click(await screen.findByRole('button', { name: 'More' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete field…' }));
  fireEvent.click(await screen.findByLabelText(values === 'keep' ? 'Keep the values, as plain text' : 'Remove them from the nodes too'));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Delete field', hidden: true }) as HTMLButtonElement).disabled).toBe(false));
  press('Delete field');
  return gone;
};

it('deletes a field and keeps its values, or removes them with it, as one undo', async () => {
  const writes = vault({ fields: { mood: ['recipe'] }, matched: () => 3 });
  await deleting('keep');
  await waitFor(() => expect(writes).toEqual([['delete-global-field', { name: 'mood' }]]));
  cleanup();
  writes.length = 0;
  const gone = await deleting('remove');
  await waitFor(() => expect(gone).toHaveBeenCalled());
  // The field first: a value its type requires can't be taken off a node.
  expect(writes.map(([name]) => name)).toEqual(['delete-global-field', 'update-node']);
  expect(said().filter((text) => text === 'Field “mood” deleted. Undo')).not.toEqual([]);
});

it('deletes nothing when the nodes can’t be written now, and says so when only the values stayed', async () => {
  let now = 'look';
  const writes = vault({ fields: { mood: ['recipe'] }, matched: () => 3, refuse: (name, args) => name === 'update-node' && (now === 'look' || args.dry_run === false) });
  const gone = await deleting('remove');
  expect(await screen.findByText(/saved a moment ago/)).toBeTruthy();
  expect([writes, gone.mock.calls]).toEqual([[], []]);
  now = 'write';
  press('Delete field');
  await waitFor(() => expect(gone).toHaveBeenCalled());
  expect(writes.map(([name]) => name)).toEqual(['delete-global-field']);
  expect(said().some((text) => text.startsWith('The field is deleted, but the nodes still have its values.'))).toBe(true);
});
