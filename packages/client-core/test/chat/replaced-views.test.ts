import { describe, expect, it } from 'vitest';
import { replacedViews } from '../../src/chat/replaced-views.js';

const card = (toolCallId: string, query: Record<string, unknown>, o: { collapsed?: boolean; replace?: boolean; title?: string; kind?: string } = {}) => ({
  type: 'data-viz',
  data: { toolCallId, spec: { kind: o.kind ?? 'table', title: o.title ?? toolCallId, query, display_fields: [] }, ...(o.collapsed ? { collapsed: true } : {}), ...(o.replace ? { replace: true } : {}) },
});
const search = (id: string, query: Record<string, unknown>) => card(id, query, { collapsed: true, title: 'task' });
const replaced = (...parts: Array<{ type: string; data?: unknown }>) => [...replacedViews(parts)];
const NORTHWIND = { types: ['task'], references: { target: 'Northwind' } };

describe('replacedViews', () => {
  it("a presented view replaces the answer's searches, before it or after", () => {
    expect(replaced(search('a', NORTHWIND), search('b', { types: ['project'] }), { type: 'text' }, card('c', NORTHWIND), search('d', NORTHWIND))).toEqual(['a', 'b', 'd']);
  });

  it('with none presented, a search replaces the one before it for the same types', () => {
    expect(replaced(search('a', NORTHWIND), search('b', { types: ['person'] }), search('c', { ...NORTHWIND, sort_by: 'due' }))).toEqual(['a']);
  });

  it('a view presented again, in another order or under the same title, replaces the first', () => {
    expect(replaced(card('a', { ...NORTHWIND, limit: 20 }), card('b', { sort_by: 'due', ...NORTHWIND }))).toEqual(['a']);
    expect(replaced(card('a', NORTHWIND, { title: 'Next due' }), card('b', { types: ['task'] }, { title: 'Next due' }))).toEqual(['a']);
  });

  it('a view the model put in place of the last one replaces that one only', () => {
    const open = { ...NORTHWIND, fields: { status: { ne: 'done' } } };
    expect(replaced(card('a', { types: ['person'] }), card('b', NORTHWIND), search('s', NORTHWIND), card('c', open, { replace: true, kind: 'list' }))).toEqual(['b', 's']);
    expect(replaced(card('a', NORTHWIND, { replace: true }))).toEqual([]);
  });

  it('keeps views that differ: other notes, or the same notes drawn another way', () => {
    expect(replaced(card('a', NORTHWIND), card('b', { types: ['task'], references: { target: 'Atlas' } }))).toEqual([]);
    expect(replaced(card('a', NORTHWIND, { kind: 'kanban', title: 'Tasks' }), card('b', NORTHWIND, { kind: 'calendar', title: 'Tasks' }))).toEqual([]);
  });

  it('leaves an answer with one card, or none, as it is', () => {
    expect(replaced(search('a', NORTHWIND))).toEqual([]);
    expect(replaced({ type: 'text' })).toEqual([]);
  });
});
