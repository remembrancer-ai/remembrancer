import { describe, expect, it } from 'vitest';
import { ENDED_FACTS_NOTE, endedAt, endedSuffix } from '../src/ended-facts.js';
import { memoryConflicts, renderWikiMemories, withSourceLabels } from '../src/wiki-memories.js';
import { plannerMemories } from '../src/page-sources.js';
import { pageRules, withRulesSection } from '../src/page-rules.js';
import { buildConversationUser } from '../src/conversation-sweep.js';
import { snapshotMemory } from '../src/db/request-execution.js';
import type { Memory } from '../src/types.js';

// An ended fact (#903): a memory whose fact was true and changed stays live, with invalid_at set,
// and every prompt shows it as past.

const mem = (id: number, over: Partial<Memory> = {}): Memory => ({
  id, source: 'curator', scope: 'vault', node_id: null, content: `memory ${id}`, category: 'fact',
  created_at: '2026-10-01T09:00:00.000Z', updated_at: '2026-10-01T09:00:00.000Z', ...over,
});
const day = (iso: string) => iso.slice(0, 10);
const ended = (id: number, over: Partial<Memory> = {}) => mem(id, { invalid_at: '2026-12-19T00:00:00.000Z', superseded_by: 99, ...over });

describe('endedAt', () => {
  it('is the end of a live memory with invalid_at, and null for a current or a retired one', () => {
    expect(endedAt(ended(1))).toBe('2026-12-19T00:00:00.000Z');
    expect(endedAt(mem(2))).toBeNull();
    expect(endedAt(mem(3, { invalid_at: null }))).toBeNull();
    expect(endedAt(ended(4, { expired_at: '2026-12-20T00:00:00.000Z' }))).toBeNull();
    expect(endedSuffix(ended(1))).toBe(' (true until 2026-12-19)');
    expect(endedSuffix(mem(2))).toBe('');
  });
});

describe('wiki memory blocks', () => {
  it('label an ended fact "true until <day>", the owner\'s included, and say how to read one', () => {
    const labelled = withSourceLabels([ended(1, { evidence_kind: 'note', valid_at: '2026-11-14T00:00:00.000Z' }), mem(2, { valid_at: '2026-11-20T00:00:00.000Z' }),
      ended(3, { source: 'owner' })], new Map(), day);
    expect(labelled[0]!.source_label).toBe('noted 2026-11-14, true until 2026-12-19, from a note');
    expect(labelled[1]!.source_label).toBe('noted 2026-11-20');
    expect(labelled[2]!.source_label).toBe('true until 2026-12-19');
    const { lines } = renderWikiMemories([...labelled, mem(4, { source: 'owner', content: 'Write in British English.' })], 'project');
    // An ended standing note no longer stands: only the current one is shown.
    expect(lines[0]).toBe('## OWNER MEMORIES (the owner\'s own standing notes: follow them)');
    expect(lines[1]).toBe('- [fact] Write in British English.');
    expect(lines.join('\n')).not.toContain('memory 3');
    expect(lines.find(l => l.startsWith('## MEMORIES'))).toContain(`; ${ENDED_FACTS_NOTE})`);
    expect(lines).toContain('- [fact] noted 2026-11-14, true until 2026-12-19, from a note: memory 1');
  });

  it('say what holds now when the build has the memory that replaced it (#908)', () => {
    const labels = (...memories: Memory[]) => withSourceLabels(memories, new Map(), day).map(m => m.source_label);
    expect(labels(ended(1, { superseded_by: 2 }), mem(2, { content: 'Lives in "Porto"\nsince December.' }))[0])
      .toBe('noted 2026-10-01, true until 2026-12-19 (now: "Lives in \'Porto\' since December.")');
    // One that has ended itself, or was retired, doesn't hold now.
    expect(labels(ended(1, { superseded_by: 2 }), ended(2))[0]).toBe('noted 2026-10-01, true until 2026-12-19');
    expect(labels(ended(1, { superseded_by: 2 }), mem(2, { expired_at: '2026-12-20T00:00:00.000Z' }))[0]).toBe('noted 2026-10-01, true until 2026-12-19');
    const long = labels(ended(1, { superseded_by: 2 }), mem(2, { content: 'x'.repeat(500) }))[0]!;
    expect(long).toContain(`${'x'.repeat(200)}… (cut)`);
    expect(long).not.toContain('x'.repeat(201));
  });

  it('are as they were when no memory has ended', () => {
    const { lines } = renderWikiMemories(withSourceLabels([mem(1, { valid_at: '2026-11-20T00:00:00.000Z' }), mem(2, { source: 'owner' })], new Map(), day), 'project');
    expect(lines.join('\n')).not.toContain('true until');
    expect(lines[0]).toBe('## OWNER MEMORIES (the owner\'s own standing notes: follow them)');
    expect(lines.find(l => l.startsWith('## MEMORIES'))).toMatch(/where it came from\)$/);
  });

  it('leave the end out when asked: a dossier\'s past facts say it themselves', () => {
    expect(withSourceLabels([ended(1)], new Map(), day, { showEnd: false })[0]!.source_label).toBe('noted 2026-10-01');
  });
});

describe('a build\'s memories in doubt and the planner\'s memories', () => {
  it('leave out a memory that has ended: it is settled, and no page\'s rule', () => {
    const open_question = { since: '2026-10-05T00:00:00Z', says: 'Lee runs it now.' };
    const memories = [mem(1, { open_question }), ended(2, { open_question }), mem(3), mem(4, { source: 'owner', open_question }),
      mem(5, { open_question, owner_word: { at: '2026-10-01T00:00:00Z', act: 'confirmed', via: 'memory note' } })];
    expect(memoryConflicts(memories)).toEqual([{ memory: memories[0], says: 'Lee runs it now.' }]);
    expect(plannerMemories(memories).map(m => m.id)).toEqual([1, 3, 5]);
  });
});

describe('page rules', () => {
  it('drop a rule whose memory ended: it stopped holding', () => {
    const body = withRulesSection('Page text.', [mem(5, { category: 'rule', content: 'Never say beta.' })]);
    const rules = pageRules([6], body, [ended(5, { category: 'rule' }), mem(6, { category: 'rule', content: 'Name the server product.' })]);
    expect(rules.map(r => r.id)).toEqual([6]);
  });
});

describe('the conversation sweep\'s already-known list', () => {
  it('marks an ended fact', () => {
    const chat = buildConversationUser({ title: 'Chat' }, [], [ended(1, { content: 'Lives in Lisbon.' })], 5);
    expect(chat).toContain('- Lives in Lisbon. (true until 2026-12-19)');
  });
});

describe('a requested page\'s snapshot', () => {
  it('keeps an ended fact\'s end, and adds nothing to a current one', () => {
    expect(snapshotMemory(ended(1))).toMatchObject({ id: 1, invalid_at: '2026-12-19T00:00:00.000Z' });
    expect(snapshotMemory(mem(2))).not.toHaveProperty('invalid_at');
    expect(snapshotMemory(ended(3, { expired_at: '2026-12-20T00:00:00.000Z' }))).not.toHaveProperty('invalid_at');
  });
});
