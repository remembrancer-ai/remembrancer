import { describe, expect, it } from 'vitest';
import { guessedLinks, guessFirst, type OpenNode } from '../../src/form/guess-links.js';
import type { TaskField } from '../../src/fields/index.js';
import { MEETING, PROJECT, TASK_SCHEMA } from './fixtures.js';

const REMODEL = '[[Kitchen remodel]]';
const project: OpenNode = { link: REMODEL, types: ['project'], fields: { people: ['[[Avery]]'] } };
const task = (open: OpenNode | null, change: (field: TaskField) => Partial<TaskField> = () => ({})) =>
  guessedLinks(TASK_SCHEMA.fields.map(field => ({ ...field, ...change(field) })), ['task'], open);

describe('guessedLinks: what a link field probably says, from the node that is open (#1060)', () => {
  it('is the open node, where it has the type the field links to', () => {
    expect(task(project)).toEqual({ project: REMODEL });
    expect(guessedLinks(MEETING.fields, ['meeting'], project)).toEqual({ project: REMODEL });
    expect(task({ ...project, types: ['area', 'project'] })).toEqual({ project: REMODEL });
  });

  it('else the one link the open node holds in the same field, however it is written there', () => {
    for (const held of [REMODEL, [REMODEL], [['Kitchen remodel']], [REMODEL, '']]) {
      expect(task({ link: '[[Measure the sink]]', types: ['meeting'], fields: { project: held } })).toEqual({ project: REMODEL });
    }
  });

  it('is none where that node holds several, or none, or nothing is open', () => {
    for (const held of [[REMODEL, '[[Garden]]'], [], null, undefined, '']) {
      expect(task({ link: '[[Kickoff]]', types: ['meeting'], fields: { project: held } })).toEqual({});
    }
    expect(task(null)).toEqual({});
  });

  it("is none for a field that links to the node's own type: a new task is not blocked by the open one", () => {
    expect(task({ link: '[[Measure the sink]]', types: ['task'], fields: { project: [REMODEL], blockedBy: ['[[Buy tape]]'] } })).toEqual({ project: REMODEL });
  });

  it('is none for a field with a default of its own, one that may link to anything, and one that is no link', () => {
    expect(task(project, field => (field.name === 'project' ? { defaultValue: ['[[Inbox]]'] } : {}))).toEqual({});
    expect(task({ ...project, fields: { project: REMODEL } }, field => (field.name === 'project' ? { referenceTarget: null } : {}))).toEqual({});
    expect(guessedLinks(PROJECT.fields, ['project'], { link: '[[2026-12-15]]', types: ['daily-note'], fields: { size: 'large', tags: ['home'] } })).toEqual({});
    expect(guessedLinks(MEETING.fields, ['meeting'], { link: '[[2026-12-15]]', types: ['daily-note'], fields: {} })).toEqual({});
  });
});

it('guessFirst puts the guess on top, once', () => {
  const note = (label: string) => ({ link: `[[${label}]]`, label, folder: '' });
  expect(guessFirst(note('Kitchen remodel'), [note('Garden'), note('Kitchen remodel')]).map(({ label }) => label)).toEqual(['Kitchen remodel', 'Garden']);
  expect(guessFirst(null, [note('Garden')])).toEqual([note('Garden')]);
});
