import { describe, expect, it, vi } from 'vitest';
import { jsonSchema, type ToolSet } from 'ai';
import { permissionNeeded, withPermissions, type AskedCall, type ChatPermissions } from '../../src/chat/permissions.js';

const curators = (tool: string): boolean => ['curate-project-wiki', 'curator-status', 'fill-fields', 'check-memories'].includes(tool);
const PARAMETERS: Record<string, string[]> = { 'fill-fields': ['action', 'sample', 'dry_run', 'limit_usd'], 'check-memories': ['action', 'dry_run', 'run_id', 'limit_usd'], 'curate-project-wiki': ['dry_run', 'preview'], 'merge-nodes': ['dry_run'], 'update-node': ['dry_run'] };
const need = (tool: string, args: Record<string, unknown> = {}) => permissionNeeded(tool, args, curators, (parameter) => PARAMETERS[tool]?.includes(parameter) ?? false);

describe('permissionNeeded', () => {
  it('lets reading and previews through', () => {
    for (const tool of ['query-nodes', 'get-node', 'list-memories', 'describe-schema', 'read-embedded', 'cleanup-report', 'vault-stats', 'curator-status', 'present-viz', 'load-vault-tools']) expect([tool, need(tool)]).toEqual([tool, null]);
    expect(need('merge-nodes', { dry_run: true })).toBeNull();
  });

  it('counts everything else as a change, an unknown tool too', () => {
    for (const tool of ['update-node', 'create-memory', 'undo-operations', 'update-settings', 'embed-attachment', 'refresh-model-pricing', 'a-tool-from-next-year']) expect([tool, need(tool)]).toEqual([tool, 'changes']);
    // A preview is only one that says so: some tools preview by default, and some don't.
    expect(need('update-node', { dry_run: 'true' })).toBe('changes');
    expect(need('curate-project-wiki')).toBe('curator');
    expect(need('web-search')).toBe('web');
    expect(need('fetch-url', { dry_run: true })).toBe('web');
  });
});

describe('a preview that pays a model', () => {
  it('needs leave like the work itself', () => {
    expect(need('curate-project-wiki', { dry_run: true })).toBeNull();
    expect(need('curate-project-wiki', { dry_run: true, preview: true })).toBe('curator');
    // A paid run previews by default, on a sample of five.
    for (const args of [{}, { action: 'preview' }, { action: 'preview', sample: 5 }, { sample: 3, dry_run: true }, { action: 'start', limit_usd: 1 }, { action: 'start', dry_run: true }]) expect([args, need('fill-fields', args)]).toEqual([args, 'curator']);
    for (const args of [{ sample: 0 }, { action: 'preview', sample: 0 }, { action: 'status' }, { action: 'undo', run_id: 'r', dry_run: true }]) expect([args, need('fill-fields', args)]).toEqual([args, null]);
    // Its preview asks the model about every memory it covers; with no action it tells its status.
    for (const args of [{ action: 'preview' }, { action: 'run' }, { action: 'apply', run_id: 'r' }]) expect([args, need('check-memories', args)]).toEqual([args, 'curator']);
    for (const args of [{}, { action: 'status' }, { action: 'undo', run_id: 'r', dry_run: true }]) expect([args, need('check-memories', args)]).toEqual([args, null]);
  });
});

it('does not believe an argument the tool does not declare: the server would drop it and write', () => {
  for (const args of [{ dry_run: true }, { sample: 0 }, { action: 'status' }, { action: 'preview', sample: 0 }]) expect([args, need('create-memory', args)]).toEqual([args, 'changes']);
  expect(need('update-node', { sample: 0 })).toBe('changes');
  expect(need('update-node', { action: 'status' })).toBe('changes');
});

describe('withPermissions', () => {
  const setup = (permissions: Partial<ChatPermissions>, answer = true) => {
    const update = vi.fn(async () => ({ ok: true }));
    const read = vi.fn(async () => ({ ok: true }));
    const ask = vi.fn(async (_call: AskedCall, _signal?: AbortSignal) => answer);
    const signal = new AbortController().signal;
    const tools = withPermissions({ 'update-node': { execute: update }, 'get-node': { execute: read } } as unknown as ToolSet,
      { permissions: () => ({ changes: 'ask', curator: 'ask', web: 'on', ...permissions }), isCurators: curators, ask }, signal) as unknown as Record<string, { execute: (input: unknown, options: unknown) => Promise<unknown> }>;
    return { update, read, ask, tools, signal };
  };

  it('reads what a tool declares from its own schema', async () => {
    const run = vi.fn(async () => ({ ok: true }));
    const ask = vi.fn(async () => false);
    const tools = withPermissions({
      'merge-nodes': { execute: run, inputSchema: jsonSchema({ type: 'object', properties: { dry_run: { type: 'boolean' } } }) },
      'create-memory': { execute: run, inputSchema: jsonSchema({ type: 'object', properties: { content: { type: 'string' } } }) },
    } as unknown as ToolSet, { permissions: () => ({ changes: 'ask', curator: 'ask', web: 'on' }), isCurators: curators, ask }) as unknown as Record<string, { execute: (input: unknown, options: unknown) => Promise<unknown> }>;
    await tools['merge-nodes']!.execute({ dry_run: true }, {});
    expect(run).toHaveBeenCalledTimes(1);
    await tools['create-memory']!.execute({ content: 'x', dry_run: true }, {});
    expect(run).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks, with what the call would do, and runs it on a yes', async () => {
    const { update, ask, tools, signal } = setup({});
    await tools['update-node']!.execute({ node_id: 'n1' }, { toolCallId: 'c1' });
    expect(ask).toHaveBeenCalledWith({ id: 'c1', tool: 'update-node', args: { node_id: 'n1' }, group: 'changes' }, signal);
    expect(update).toHaveBeenCalledWith({ node_id: 'n1' }, { toolCallId: 'c1' });
  });

  it('runs nothing on a no, and tells the model', async () => {
    const { update, tools } = setup({}, false);
    expect(await tools['update-node']!.execute({}, { toolCallId: 'c1' })).toMatchObject({ ok: false, error: { code: 'DECLINED' } });
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses without asking what is turned off, and never asks about reading', async () => {
    const { update, read, ask, tools } = setup({ changes: 'off' });
    expect(await tools['update-node']!.execute({}, {})).toMatchObject({ ok: false, error: { code: 'TURNED_OFF' } });
    await tools['get-node']!.execute({}, {});
    expect(update).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });
});
