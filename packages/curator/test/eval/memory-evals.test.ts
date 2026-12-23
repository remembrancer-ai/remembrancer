import { describe, expect, it } from 'vitest';
import { MEMORY_CHECK_FIXTURES, scoreMemoryCheck } from '../../src/eval/memory-check-fixtures.js';
import { CONVERSATION_FIXTURES } from '../../src/eval/conversation-fixtures.js';
import { checkQuestions } from '../../src/memory-check/questions.js';
import type { CheckVerdictName } from '../../src/engine.js';
import { buildConversationUser } from '../../src/conversation-sweep.js';
import { CONVERSATION_JUDGE_SYSTEM_PROMPT, judgeConversation } from '../../src/eval/extraction.js';
import type { LlmClient, StructuredCallRequest } from '../../src/llm/types.js';

describe('memory check eval fixtures', () => {
  it('are well formed: unique ids, and a repeat names an entry it was shown', () => {
    expect(new Set(MEMORY_CHECK_FIXTURES.map(f => f.id)).size).toBe(MEMORY_CHECK_FIXTURES.length);
    expect(new Set(MEMORY_CHECK_FIXTURES.map(f => f.packet.memory_id)).size).toBe(MEMORY_CHECK_FIXTURES.length);
    for (const { id, expected, sameAs, packet } of MEMORY_CHECK_FIXTURES) {
      expect(sameAs !== undefined, id).toBe(expected.includes('same_as'));
      if (sameAs !== undefined) expect(packet.refs[`#${sameAs}`]?.memory_id, id).toBe(sameAs);
      for (const ref of Object.keys(packet.refs)) if (ref !== 'entry') expect(packet.text, id).toContain(ref);
    }
  });

  it('cover every verdict, and what the older comparison got wrong (#349, #888, #891)', () => {
    expect([...new Set(MEMORY_CHECK_FIXTURES.flatMap(f => f.expected))].sort())
      .toEqual(['cannot_tell', 'ended', 'never_right', 'part_changed', 'same_as', 'stands']);
    const why = MEMORY_CHECK_FIXTURES.map(f => f.why).join(' ');
    for (const issue of ['#349', '#888', '#891']) expect(why).toContain(issue);
  });

  it('go through the check\'s own requests and answers', () => {
    const packets = MEMORY_CHECK_FIXTURES.map(f => f.packet);
    const asked = checkQuestions({ entityNouns: [], memoryCheckMaxTokens: 8000 } as never, 'claude-haiku-5-5', packets, 5);
    expect(asked).toHaveLength(Math.ceil(MEMORY_CHECK_FIXTURES.length / 5));
    for (const { packet } of MEMORY_CHECK_FIXTURES) expect(asked.map(({ request }) => request.user).join('\n')).toContain(packet.text);
  });

  it('score the verdict exactly, and which entry a repeat repeats', () => {
    const [repeat, changed] = ['vaguer-repeat', 'one-dropped-out'].map(id => MEMORY_CHECK_FIXTURES.find(f => f.id === id)!);
    const score = (verdicts: Array<[number, { verdict: CheckVerdictName; same_as?: number }]>) => scoreMemoryCheck([repeat!, changed!], new Map(verdicts));
    expect(score([[repeat!.packet.memory_id, { verdict: 'same_as', same_as: repeat!.sameAs! }], [changed!.packet.memory_id, { verdict: 'part_changed' }]]))
      .toEqual({ correct: 2, total: 2, mismatches: [] });
    const wrong = score([[repeat!.packet.memory_id, { verdict: 'same_as', same_as: 7 }]]);
    expect(wrong).toMatchObject({ correct: 0, total: 2 });
    expect(wrong.mismatches[0]).toContain('vaguer-repeat: expected same_as, got same_as (7)');
    expect(wrong.mismatches[1]).toContain('one-dropped-out: expected ended or part_changed, got no answer');
  });
});

describe('conversation eval fixtures (#605)', () => {
  it('each starts with the user and covers chats that should keep nothing', () => {
    expect(new Set(CONVERSATION_FIXTURES.map(f => f.title)).size).toBe(CONVERSATION_FIXTURES.length);
    for (const f of CONVERSATION_FIXTURES) expect(f.turns[0]?.role, f.title).toBe('user');
    expect(CONVERSATION_FIXTURES.filter(f => f.expected.length === 0).length).toBeGreaterThanOrEqual(3);
    expect(CONVERSATION_FIXTURES.filter(f => f.expected.length > 0).length).toBeGreaterThanOrEqual(3);
  });

  it('render through the production user builder', () => {
    const f = CONVERSATION_FIXTURES.find(fixture => fixture.title === 'Meeting-free Fridays')!;
    const user = buildConversationUser({ title: f.title }, f.turns, [], 2);
    expect(user).toContain('CONVERSATION: Meeting-free Fridays');
    expect(user).toContain('USER: Yes, do that.');
    expect(user).toContain('PER-CONVERSATION CAP: at most 2 facts.');
  });
});

describe('conversation judge (#605)', () => {
  function judgeLlm(output: unknown): { llm: LlmClient; reqs: StructuredCallRequest[] } {
    const reqs: StructuredCallRequest[] = [];
    return { reqs, llm: { structuredCall: async (req) => { reqs.push(req); return { output, usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0 } }; } } };
  }

  it('tells the judge the expected list is complete, and says so when it is empty', async () => {
    const { llm, reqs } = judgeLlm({ found: [], violations: [] });
    await judgeConversation(llm, 'm', { title: 'Contract renewal lookup', expected: [] }, []);
    expect(reqs[0]!.system).toBe(CONVERSATION_JUDGE_SYSTEM_PROMPT);
    expect(reqs[0]!.system).toContain('the expected list is complete');
    expect(reqs[0]!.user).toContain('nothing in this chat should be kept');
  });

  it('a lasting fact the user never stated costs precision', async () => {
    const kept = ['The Contoso contract renews on March 1, 2027.'];
    const { llm } = judgeLlm({ found: [], violations: kept });
    const score = await judgeConversation(llm, 'm', { title: 'Contract renewal lookup', expected: [] }, kept);
    expect(score.precision).toBe(0);
    expect(score.coverage).toBe(1);
  });
});
