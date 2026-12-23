import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EngineConnection } from '../../src/engine/transport.js';
import { mergeClient, MergeUnsure, NotesChanged } from '@vault/client-core/merge';
import { vaultNote } from '../../src/merge/vault-note.js';

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const reply = (body: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(body) }] });

const GONE = '---\ntypes:\n  - project\nlead: "[[Bob]]"\nstage: two\n---\nOld.\n';
const KEPT = '---\ntypes:\n  - project\nlead: "[[Ann]]"\nstage: one\n---\nNew.\n';

const answer = {
  dry_run: true,
  fields: { carried: [{ field: 'company' }], combined: [{ field: 'tags' }, { field: 'company' }],
    conflicts: [{ field: 'lead', kept: 'Ann', others: [{ note: 'g', value: 'Bob', written: '[[Bob]]' }] }, { field: 'stage', kept: 'one', others: [{ note: 'g', value: 'two' }] }] },
  types_added: [], aliases_added: ['Beta'], body: { joined: ['g'], same_text: [], empty: [] },
  links: { notes: 2, examples: [{ id: 'n', title: 'Log', path: 'Log.md' }], fields_left_alone: [] },
  wiki: { removed: [], moved: [], links_left: 0 }, moved: { memories: 0, board_links: 0, conversation_links: 0, transcripts: 0 },
};

function setup(over: { files?: Record<string, string>; engine?: Record<string, string>; merge?: (args: Record<string, unknown>) => unknown; undo?: (args: Record<string, unknown>) => unknown } = {}) {
  const files: Record<string, string> = { 'Beta.md': GONE, 'Alpha.md': KEPT, ...over.files };
  const engine: Record<string, string> = { 'Beta.md': GONE, 'Alpha.md': KEPT, ...over.engine };
  const call = vi.fn(async ({ name, arguments: args }: { name: string; arguments: Record<string, unknown> }) => {
    if (name === 'get-node') {
      const path = args['file_path'] as string;
      return reply({ ok: true, data: { id: path === 'Beta.md' ? 'g' : 'k', version: 1, types: ['project'], metadata: { content_hash: hash(engine[path]!) } } });
    }
    if (name === 'merge-nodes') return reply(over.merge?.(args) ?? { ok: true, data: args['dry_run'] ? answer : { ...answer, dry_run: false, operation_id: 'op' }, warnings: [] });
    return reply(over.undo?.(args) ?? { ok: true, data: { conflicts: [] }, warnings: [] });
  });
  const close = vi.fn(async () => {});
  const connect = vi.fn(async () => ({ call, close, listTools: async () => [] }) as unknown as EngineConnection);
  const note = (title: string) => vaultNote({ title, path: `${title}.md`, read: async () => files[`${title}.md`]! });
  const api = mergeClient({ gone: note('Beta'), kept: note('Alpha'), connect });
  const sent = (name: string) => call.mock.calls.map(([request]) => request).filter(request => request.name === name).map(request => request.arguments);
  return { api, files, engine, sent, connect, close, call };
}

describe('mergeClient', () => {
  it('previews over merge-nodes, one connection for all of it', async () => {
    const f = setup();
    const preview = await f.api.preview();
    expect(f.sent('merge-nodes')).toEqual([{ keep: 'k', merge: ['g'], dry_run: true }]);
    expect(preview).toMatchObject({ gains: ['company', 'tags'], alias: true, text: 'added', links: { notes: 2, left: [] } });
    expect(preview.conflicts).toEqual([
      { field: 'lead', kept: 'Ann', gone: 'Bob', take: '[[Bob]]' }, { field: 'stage', kept: 'one', gone: 'two', take: 'two' }]);
    await f.api.merge([]);
    expect(f.connect).toHaveBeenCalledTimes(1);
    await f.api.close();
    expect(f.close).toHaveBeenCalledTimes(1);
  });

  it('sends the chosen values as the note writes them, so a link stays a link', async () => {
    const f = setup();
    await f.api.preview();
    expect(await f.api.merge(['lead'])).toEqual({ operationId: 'op', notes: 2, warnings: [] });
    expect(f.sent('merge-nodes').at(-1)).toEqual({ keep: 'k', merge: ['g'], dry_run: false, set_fields: { lead: '[[Bob]]' } });
  });

  it('will not check or merge over text Engine has not read', async () => {
    const f = setup({ files: { 'Beta.md': `${GONE}Just typed.\n` } });
    await expect(f.api.preview()).rejects.toThrow('“Beta” has a change Engine has not read yet. Try again in a moment.');
    expect(f.sent('merge-nodes')).toEqual([]);
  });

  it('merges only what was shown: anything that would happen differently now stops it (Codex, #885)', async () => {
    let page = { id: 'h', title: 'Beta Wiki', path: 'h', pinned: false, own_text: false };
    const f = setup({ merge: args => ({ ok: true, data: { ...answer, wiki: { removed: [page], moved: [], links_left: 0 }, operation_id: 'op', dry_run: args['dry_run'] } }) });
    await f.api.preview();
    page = { ...page, own_text: true };
    await expect(f.api.merge([])).rejects.toBeInstanceOf(NotesChanged);
    expect(f.sent('merge-nodes').every(args => args['dry_run'] === true)).toBe(true);
    expect((await f.api.preview()).wiki.removed[0]!.own_text).toBe(true);
    expect((await f.api.merge([])).operationId).toBe('op');
  });

  it('tells a merge with no answer from one Engine refused, and connects again for the next call', async () => {
    const f = setup();
    await f.api.preview();
    // The two reads and the check that come before the merge are answered.
    const answered = f.call.getMockImplementation()!;
    f.call.mockImplementationOnce(answered).mockImplementationOnce(answered).mockImplementationOnce(answered)
      .mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    await expect(f.api.merge([])).rejects.toBeInstanceOf(MergeUnsure);
    await f.api.preview();
    expect(f.connect).toHaveBeenCalledTimes(2);

    const refused = setup({ merge: () => ({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Validation failed with 1 error(s) in Alpha.md. Nothing was changed.',
      details: { issues: [{ severity: 'error', message: 'stage must be one of: one' }] } } }) });
    await expect(refused.api.preview()).rejects.toThrow('Validation failed with 1 error(s) in Alpha.md. Nothing was changed. stage must be one of: one');
  });

  it('refuses an Engine that would leave the note with two wikis', async () => {
    const { wiki: _wiki, ...older } = answer;
    await expect(setup({ merge: () => ({ ok: true, data: older }) }).api.preview()).rejects.toThrow(/Update Engine, then merge/);
  });

  it('passes on what Engine warns of, but not the conflicts the dialog settled', async () => {
    const f = setup({ merge: args => ({ ok: true, data: { ...answer, operation_id: 'op', dry_run: args['dry_run'] },
      warnings: [{ code: 'MERGE_CONFLICT', message: '2 fields differ' }, { code: 'UNDO_FILE_KEPT', message: 'Beta.md was saved while the merge ran' }] }) });
    await f.api.preview();
    expect((await f.api.merge([])).warnings).toEqual(['Beta.md was saved while the merge ran']);
  });

  it('checks an undo first, and undoes nothing while a note changed since, until told to undo the rest', async () => {
    const clean = setup();
    expect(await clean.api.undo('op')).toEqual({ undone: true, changed: [] });
    expect(clean.sent('undo-operations').map(args => args['dry_run'])).toEqual([true, false]);

    const changed = setup({ undo: () => ({ ok: true, data: { conflicts: [{ file_path: 'Alpha.md' }] } }) });
    expect(await changed.api.undo('op')).toEqual({ undone: false, changed: ['Alpha.md'] });
    expect(changed.sent('undo-operations')).toEqual([{ operation_ids: ['op'], dry_run: true }]);
    expect(await changed.api.undo('op', true)).toEqual({ undone: true, changed: ['Alpha.md'] });
    expect(changed.sent('undo-operations').at(-1)).toEqual({ operation_ids: ['op'], dry_run: false });
  });

  it('names a note that changed between the check and the undo itself (Codex, #885)', async () => {
    const f = setup({ undo: args => ({ ok: true, data: { conflicts: args['dry_run'] ? [] : [{ file_path: 'Log.md' }] } }) });
    expect(await f.api.undo('op')).toEqual({ undone: true, changed: ['Log.md'] });
  });
});
