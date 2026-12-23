import { expect, it, vi } from 'vitest';
import { openChatSession } from '../../src/chat/session.js';

const text = (body: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(body) }] });

function engine(answers: Record<string, unknown> = {}) {
  const call = vi.fn(async ({ name }: { name: string }) => text(name in answers ? { ok: true, data: answers[name] } : { ok: false, error: { code: 'X', message: 'no' } }));
  return { call, listTools: vi.fn(async () => [{ name: 'query-nodes', description: 'q', inputSchema: { type: 'object' } }]) };
}
const host = (over: object) => ({ keys: {}, makeModel: () => ({}) as never, service: 'chat-web' as const, modelName: 'test chat', ...over });

it('looks notes up by name, and by id for a saved chat', async () => {
  const conn = engine({ 'query-nodes': { nodes: [{ id: 'n1', title: 'Acme', types: ['company'] }], total: 1 } });
  const session = await openChatSession(host({ engine: conn as never }));
  expect(await session.searchNodes('acme')).toEqual([{ id: 'n1', title: 'Acme', type: 'company' }]);
  expect(conn.call).toHaveBeenLastCalledWith(expect.objectContaining({ arguments: expect.objectContaining({ title_contains: 'acme' }) }));
  expect(await session.resolveNodes(['n1', 'gone'])).toEqual([{ id: 'n1', title: 'Acme', type: 'company' }, { id: 'gone', title: 'gone', type: '' }]);
  expect(await session.resolveNodes([])).toEqual([]);
});

it('opens on an Engine that refuses the lookups, with ids for names', async () => {
  const session = await openChatSession(host({ engine: engine() as never }));
  expect(await session.searchNodes('x')).toEqual([]);
  expect(await session.resolveNodes(['n1'])).toEqual([{ id: 'n1', title: 'n1', type: '' }]);
});
