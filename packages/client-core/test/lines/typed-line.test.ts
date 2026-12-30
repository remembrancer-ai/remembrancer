import { describe, expect, it } from 'vitest';
import { canStartType, linesAt, placeOf, typeMenu } from '../../src/lines/index.js';

// What a line takes along is tested where a text is parsed: packages/web-app/test/type-line.test.ts and
// packages/obsidian-plugin/test/tasks/convert-line.test.ts.
const TYPES = [{ name: 'task', label: 'Task' }, { name: 'daily-note', label: 'Daily Note' }, { name: 'subtask', label: 'Subtask' }];
const menu = (typed: string): string[] => typeMenu(TYPES, typed).map((choice) => (choice.kind === 'type' ? choice.type.label : choice.kind));

describe('the types offered for what was typed (#1030)', () => {
  it('match from the start of a word, by name or label', () => {
    expect(menu('')).toEqual(['Task', 'Daily Note', 'Subtask']);
    expect(menu('TA')).toEqual(['Task', 'new']);
    expect(menu('note')).toEqual(['Daily Note', 'new']);
    expect(menu('daily_note')).toEqual(['Daily Note']);
  });

  it('put a word that no type has first, as it is, and a new type last; a number is neither', () => {
    expect(menu('ask')).toEqual(['word', 'new']);
    expect(menu('12')).toEqual([]);
  });

  it('start at the start of a word or after a link', () => {
    for (const before of ['', 'Kickoff ', '- ', '[[Acme]]']) expect(canStartType(before), before).toBe(true);
    for (const before of ['C', '#', 'a[0]', '[[Plan ', 'https://example.com/']) expect(canStartType(before), before).toBe(false);
  });
});

it('finds lines where they were, or where they went, and only whole ones', () => {
  expect(linesAt('a\nb\nc', 2, 'b')).toBe(2);
  expect(linesAt('new\na\nb\nc', 2, 'b\nc')).toBe(6);
  expect(linesAt('a\nbc', 2, 'b')).toBeNull();
  expect(linesAt('b\nb', 5, 'b')).toBeNull();
  expect(placeOf('a [[b]] c', 9, '[[b]]')).toBe(2);
});
