import { describe, expect, it } from 'vitest';
import { asSchema } from 'ai';
import { readArgsWrittenAsText } from '../src/tool-args.js';
import { wrapEngineTools } from '../src/tools.js';

// The shapes query-nodes advertises: shared definitions by reference, some inline.
const SCHEMA = {
  type: 'object',
  properties: {
    types: { $ref: '#/definitions/names' },
    references: { anyOf: [{ $ref: '#/definitions/link' }, { type: 'null' }] },
    include_fields: { type: 'array', items: { type: 'string' } },
    query: { type: 'string' },
    subject: { anyOf: [{ type: 'string' }, { type: 'array' }] },
    loop: { $ref: '#/definitions/loop' },
  },
  definitions: { names: { type: 'array', items: { type: 'string' } }, link: { type: 'object' }, loop: { $ref: '#/definitions/loop' } },
};
const read = (input: unknown) => readArgsWrittenAsText(input, SCHEMA);

describe('readArgsWrittenAsText', () => {
  it('reads a list or an object written as text', () => {
    expect(read({ types: '["task"]', references: '{"target": "Northwind"}', include_fields: ' ["due"]' }))
      .toEqual({ types: ['task'], references: { target: 'Northwind' }, include_fields: ['due'] });
  });

  it('leaves text where text is allowed, or where it is no JSON of an allowed type', () => {
    const input = { query: '["task"]', subject: '["a"]', types: '["task"', references: '["Northwind"]', loop: '[1]', unknown: '[1]' };
    expect(read(input)).toBe(input);
  });

  it('returns arguments that are fine, or no arguments, as they were', () => {
    const input = { types: ['task'], query: 'plan' };
    expect(read(input)).toBe(input);
    expect(read(null)).toBeNull();
    expect(readArgsWrittenAsText(input, {})).toBe(input);
  });

  it('is what every wrapped tool is called with', async () => {
    const set = wrapEngineTools([{ name: 'query-nodes', description: '', inputSchema: SCHEMA }], async () => ({ content: [] }));
    expect(await asSchema(set['query-nodes']!.inputSchema).validate!({ types: '["task"]' })).toEqual({ success: true, value: { types: ['task'] } });
  });
});
