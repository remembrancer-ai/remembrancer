import { describe, expect, it } from 'vitest';
import { wrapEngineTools, type EngineToolInfo } from '../src/tools.js';
import { userSentence, userTextsOf } from '../src/owner-words.js';
import { CHAT_MODEL_META_KEY, stampMemoryEvidence } from '../src/evidence-stamp.js';

type Executable = { execute: (input: unknown, opts: unknown) => Promise<unknown> };

const TOOLS: EngineToolInfo[] = [
  { name: 'create-memory', description: 'c', inputSchema: { type: 'object' } },
  { name: 'update-memory', description: 'u', inputSchema: { type: 'object' } },
  { name: 'query-nodes', description: 'q', inputSchema: { type: 'object' } },
];

function harness() {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const base = wrapEngineTools(TOOLS, async (name, args) => {
    calls.push({ name, args });
    return { content: [{ type: 'text', text: '{"ok":true,"data":{"id":1},"warnings":[]}' }] };
  });
  const stamped = stampMemoryEvidence(base, { conversationId: 'conv-1', messageIndex: 4 });
  return { calls, base, stamped };
}

describe('CHAT_MODEL_META_KEY', () => {
  it('is the key the Engine reads (CHAT_MODEL_META_KEY in its src/auth/client-label.ts)', () => {
    expect(CHAT_MODEL_META_KEY).toBe('vault-engine/chat-model');
  });
});

describe('userSentence', () => {
  const said = ['No, **Dana** runs Acme now.\nLee left in May.', 'Yes, create the task. I don\'t think Sam runs Northwind.', 'the rent is $2,100'];
  it.each([
    ['Dana runs Acme now', 'No, **Dana** runs Acme now.'], ['dana runs acme', 'No, **Dana** runs Acme now.'], ['rent is $2,100', 'the rent is $2,100'],
    ['acme now. Lee left', 'No, **Dana** runs Acme now. Lee left in May.'],
    // What came around it shows.
    ['Sam runs Northwind', 'I don\'t think Sam runs Northwind.'],
    ['Dana runs Northwind', null], ['ana runs Acme', null], ['rent is $2,10', null], ['Dana … Lee left', null], ['…', null], ['', null],
    // A word or two, and not all they last said.
    ['yes', null], ['the rent', null], ['I', null],
  ] as const)('%s: %s', (quote, expected) => { expect(userSentence(quote, said)).toBe(expected); });
  it('takes a short answer when it is one, in letters or not', () => {
    expect(userSentence('yes', ['Is it?', 'Yes.'])).toBe('Yes.');
    expect(userSentence('no', ['No. She left in May.'])).toBe('No.');
    expect(userSentence('👍', ['thanks', '👍'])).toBe('👍');
    expect(userSentence('👍', ['👍', 'thanks'])).toBeNull();
  });
  it('reads scripts written without spaces', () => {
    expect(userSentence('张伟现在负责项目', ['不对,张伟现在负责项目了。谢谢'])).toBe('不对,张伟现在负责项目了。');
    expect(userSentence('田中さんが担当', ['今は田中さんが担当です'])).toBe('今は田中さんが担当です');
    expect(userSentence('张伟负责', ['不对,张伟现在负责项目了'])).toBeNull();
  });
  it('keeps the quote alone when the sentence runs on', () => {
    const long = `${'word '.repeat(200)}Dana runs Acme ${'word '.repeat(200)}`;
    expect(userSentence('Dana runs Acme', [long])).toBe('Dana runs Acme');
  });
  it('reads only what the user typed', () => {
    expect(userTextsOf([
      { role: 'user', parts: [{ type: 'text', text: 'hello' }, { type: 'file' }] },
      { role: 'assistant', parts: [{ type: 'text', text: 'Dana runs Acme' }] }, { role: 'user' },
    ])).toEqual(['hello']);
  });
});

describe('owner_words', () => {
  const tools: EngineToolInfo[] = ['create-memory', 'update-memory', 'expire-memory'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } }));
  it.each(tools.map((t) => t.name))('%s goes out with a quote the user typed and is refused with any other', async (name) => {
    const calls: Array<Record<string, unknown>> = [];
    const base = wrapEngineTools(tools, async (_name, args) => { calls.push(args); return { content: [{ type: 'text', text: '{"ok":true,"data":{"id":1},"warnings":[]}' }] }; });
    const run = (userTexts?: string[]) => (stampMemoryEvidence(base, { conversationId: 'c', messageIndex: 0, ...(userTexts ? { userTexts } : {}) })[name] as never as Executable)
      .execute({ id: 1, reason: 'said so', owner_words: 'Dana runs Acme', owner_words_ref: 'made up' }, {});
    expect(await run(['yes, Dana runs Acme'])).toMatchObject({ ok: true });
    // As they typed it, with where: the Engine takes a chat's quote only with that.
    expect(calls[0]).toMatchObject({ owner_words: 'yes, Dana runs Acme', owner_words_ref: 'c#0' });
    for (const texts of [['Lee runs Acme'], undefined]) expect(await run(texts)).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } });
    expect(calls).toHaveLength(1);
  });
});

describe('stampMemoryEvidence', () => {
  it('OVERWRITES model-supplied evidence on create-memory (anti-confabulation, spec E2E smoke)', async () => {
    const { calls, stamped } = harness();
    await (stamped['create-memory'] as never as Executable).execute(
      { source: 'chat', content: 'fact', evidence: { kind: 'note', node_id: 'nX', hash: 'hX' } },
      {},
    );
    expect(calls[0]?.args.evidence).toEqual({ kind: 'conversation', ref: 'conv-1#4' });
    expect(calls[0]?.args.content).toBe('fact'); // other args untouched
  });

  it('stamps create-memory when the model supplied no evidence', async () => {
    const { calls, stamped } = harness();
    await (stamped['create-memory'] as never as Executable).execute({ source: 'chat', content: 'fact' }, {});
    expect(calls[0]?.args.evidence).toEqual({ kind: 'conversation', ref: 'conv-1#4' });
  });

  it('stamps update-memory only when content is present; strips evidence otherwise', async () => {
    const { calls, stamped } = harness();
    const update = stamped['update-memory'] as never as Executable;
    await update.execute({ id: 3, content: 'new text', evidence: { kind: 'note', node_id: 'n', hash: 'h' } }, {});
    expect(calls[0]?.args.evidence).toEqual({ kind: 'conversation', ref: 'conv-1#4' });
    await update.execute({ id: 3, category: 'preference', evidence: { kind: 'conversation', ref: 'fake#9' } }, {});
    expect(calls[1]?.args).toEqual({ id: 3, category: 'preference' }); // stripped, not stamped
  });

  it('leaves non-memory tools untouched by reference and tolerates absent memory tools', () => {
    const { base, stamped } = harness();
    expect(stamped['query-nodes']).toBe(base['query-nodes']);
    const none = wrapEngineTools([TOOLS[2]!], async () => ({ content: [] }));
    expect(() => stampMemoryEvidence(none, { conversationId: 'c', messageIndex: 0 })).not.toThrow();
  });

  it('attributes create-memory spend to the chat service and conversation, dropping model-supplied usage (#298)', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const base = wrapEngineTools(TOOLS, async (_name, args) => {
      calls.push(args);
      return { content: [{ type: 'text', text: '{"ok":true,"data":{"id":1},"warnings":[]}' }] };
    });
    const stamped = stampMemoryEvidence(base, { conversationId: 'conv-1', messageIndex: 4, service: 'chat-plugin' });
    await (stamped['create-memory'] as never as Executable).execute({ source: 'chat', content: 'fact', usage: { service: 'curator' } }, {});
    expect(calls[0]?.usage).toEqual({ service: 'chat-plugin', conversation_id: 'conv-1' });
    await (stamped['update-memory'] as never as Executable).execute({ id: 3, content: 'x', usage: { service: 'curator' } }, {});
    expect(calls[1]).not.toHaveProperty('usage');
    const { calls: unattributed, stamped: noService } = harness();
    await (noService['create-memory'] as never as Executable).execute({ source: 'chat', content: 'fact', usage: { service: 'curator' } }, {});
    expect(unattributed[0]?.args).not.toHaveProperty('usage');
  });

  it('tolerates a null/undefined input object', async () => {
    const { calls, stamped } = harness();
    await (stamped['create-memory'] as never as Executable).execute(undefined, {});
    expect(calls[0]?.args.evidence).toEqual({ kind: 'conversation', ref: 'conv-1#4' });
  });
});
