import { expect, it, vi } from 'vitest';
import { editableFields, readTypesNamed } from '../../src/fields/index.js';
import type { CallFn } from '../../src/envelope.js';

const answer = (body: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(body) }] });
const TYPES: Record<string, object> = {
  project: { display_name: 'Project', icon: '▣', metadata: null, fields: [{ name: 'status', type: 'enum', enum_values: ['active', 'done'], required: true }, { name: 'types', type: 'string' }] },
  wiki: { display_name: null, icon: null, metadata: { engine_managed: true }, fields: [{ name: 'status', type: 'string' }] },
};

it("reads only the types a node has, and what may be edited by them", async () => {
  const call = vi.fn(async ({ arguments: args }: { arguments?: Record<string, unknown> }) => {
    const found = TYPES[args!['name'] as string];
    return answer(found ? { ok: true, data: found } : { ok: false, error: { code: 'NOT_FOUND', message: 'none' } });
  });
  const read = await readTypesNamed(call as unknown as CallFn, ['project', 'wiki', 'idea', 'project']);
  expect(call).toHaveBeenCalledTimes(3);
  expect(read.map(({ name, label, icon, managed }) => ({ name, label, icon, managed }))).toEqual([
    { name: 'project', label: 'Project', icon: '▣', managed: false }, { name: 'wiki', label: 'wiki', icon: null, managed: true },
  ]);
  const rule = { types: new Map(read.map((type) => [type.name, type])), wikiType: null, typeKey: 'types' };
  expect(editableFields(['project', 'idea'], rule)?.map((field) => field.name)).toEqual(['status']);
  expect(editableFields(['project', 'wiki'], rule)).toBeNull();
  expect(editableFields(['idea'], rule)).toBeNull();
});

it('says so when Engine does not answer for a type', async () => {
  const call = (async () => answer({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'busy' } })) as unknown as CallFn;
  await expect(readTypesNamed(call, ['project'])).rejects.toThrow('busy');
});
