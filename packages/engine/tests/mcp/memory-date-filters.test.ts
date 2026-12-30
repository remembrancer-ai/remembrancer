import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestDb } from '../helpers/db.js';
import { registerMemoriesTools } from '../../src/mcp/tools/memories.js';
import { MemoryService } from '../../src/memories/service.js';
import { setStoredSettings } from '../../src/settings/store.js';
import { callTool } from './memories.test.js';

const day = (text: string): string => `${text}T00:00:00.000Z`;

// When a fact was true, when it was recorded, when it ended.
describe('list-memories date filters (#1008)', () => {
  let db: ReturnType<typeof createTestDb>;
  let server: McpServer;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T15:00:00.000Z'));
    db = createTestDb();
    setStoredSettings(db, 'curator', { tz: 'America/New_York' });
    server = new McpServer({ name: 'test', version: '0' });
    registerMemoriesTools(server, new MemoryService(db));
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  function add(content: string, dates: { recorded: string; became?: string | null; ended?: string; retired?: string; always?: boolean }): void {
    db.prepare(`INSERT INTO memories (source, scope, content, category, created_at, updated_at, valid_at, invalid_at, expired_at, always_show, evidence_kind)
      VALUES ('chat', 'vault', ?, 'fact', ?, ?, ?, ?, ?, ?, 'conversation')`)
      .run(content, dates.recorded, dates.recorded, dates.became ?? null, dates.ended ?? null, dates.retired ?? null, dates.always ? 1 : 0);
  }

  async function list(args: Record<string, unknown>): Promise<string[]> {
    const res = await callTool(server, 'list-memories', args);
    expect(res.error ?? null).toBeNull();
    const contents = (res.data.memories as Array<{ content: string }>).map((memory) => memory.content).sort();
    expect(res.data.total).toBe(contents.length);
    return contents;
  }

  describe('true_on', () => {
    it('gives a fact true on the day that was recorded after it, which as_of leaves out', async () => {
      add('Acme is on the trial plan', { became: day('2026-08-20'), recorded: '2026-11-08T09:00:00.000Z' });
      add('Dana joined Acme', { became: day('2026-09-02'), recorded: '2026-11-08T09:00:00.000Z' });
      expect(await list({ true_on: '2026-09-01' })).toEqual(['Acme is on the trial plan']);
      expect(await list({ as_of: '2026-09-01T23:59:59.999Z' })).toEqual([]);
    });

    it('counts the first and the last day of a fact, and none outside them', async () => {
      add('The pilot runs', { became: day('2026-06-01'), ended: day('2026-06-30'), recorded: '2026-11-08T09:00:00.000Z' });
      expect(await list({ true_on: '2026-05-31' })).toEqual([]);
      expect(await list({ true_on: '2026-06-01' })).toEqual(['The pilot runs']);
      expect(await list({ true_on: '2026-06-30' })).toEqual(['The pilot runs']);
      expect(await list({ true_on: '2026-07-01' })).toEqual([]);
    });

    it('leaves out retired memories unless they are asked for', async () => {
      add('The office is in Lisbon', { became: day('2026-06-01'), recorded: '2026-06-01T09:00:00.000Z', retired: '2026-10-01T09:00:00.000Z' });
      expect(await list({ true_on: '2026-07-01' })).toEqual([]);
      expect(await list({ true_on: '2026-07-01', include_superseded: true })).toEqual(['The office is in Lisbon']);
    });

    it('dates a fact with no start by the day it was recorded', async () => {
      add('Dana likes tea', { recorded: '2026-09-05T09:00:00.000Z' });
      expect(await list({ true_on: '2026-09-04' })).toEqual([]);
      expect(await list({ true_on: '2026-09-05' })).toEqual(['Dana likes tea']);
    });
  });

  describe('the ranges', () => {
    beforeEach(() => {
      add('one', { became: day('2026-03-01'), recorded: '2026-12-20T09:00:00.000Z', ended: day('2026-05-10') });
      add('two', { became: day('2026-04-01'), recorded: '2026-12-21T09:00:00.000Z' });
      add('three', { became: day('2026-05-01'), recorded: '2026-12-22T09:00:00.000Z', ended: day('2026-12-24') });
      add('four', { became: day('2026-06-01'), recorded: '2026-12-23T09:00:00.000Z', ended: day('2027-02-01') });
    });

    it('hold when a fact became true, both days included', async () => {
      expect(await list({ became_true_from: '2026-04-01', became_true_to: '2026-05-01' })).toEqual(['three', 'two']);
      expect(await list({ became_true_from: '2026-05-01' })).toEqual(['four', 'three']);
      expect(await list({ became_true_to: '2026-03-31' })).toEqual(['one']);
    });

    it('hold when a memory was recorded, both days included', async () => {
      expect(await list({ recorded_from: '2026-12-21', recorded_to: '2026-12-22' })).toEqual(['three', 'two']);
      expect(await list({ recorded_from: '2026-12-23' })).toEqual(['four']);
      expect(await list({ recorded_to: '9999-12-31' })).toHaveLength(4);
    });

    it('hold when a fact ended, and leave out one with no end', async () => {
      expect(await list({ ended_from: '2026-05-10', ended_to: '2026-12-24' })).toEqual(['one', 'three']);
      expect(await list({ ended_from: '2026-12-25' })).toEqual(['four']);
      expect(await list({ ended_to: '2026-05-10' })).toEqual(['one']);
    });

    it('give only facts that have ended, not one whose end is still to come', async () => {
      expect(await list({ ended: true })).toEqual(['one', 'three']);
    });

    it('leave out only the facts that have ended when asked for the others (#908)', async () => {
      expect(await list({ ended: false })).toEqual(['four', 'two']);
      expect(await list({ ended: false, became_true_from: '2026-05-01' })).toEqual(['four']);
      expect(await list({})).toHaveLength(4);
    });

    it('combine with each other and with the other filters', async () => {
      add('five', { became: day('2026-04-02'), recorded: '2026-12-21T10:00:00.000Z', always: true });
      expect(await list({ true_on: '2026-05-05', recorded_from: '2026-12-21' })).toEqual(['five', 'three', 'two']);
      expect(await list({ true_on: '2026-05-05', ended: true, became_true_from: '2026-04-01' })).toEqual(['three']);
      expect(await list({ true_on: '2026-05-05', always_show: true })).toEqual(['five']);
      expect(await list({ true_on: '2026-05-05', source: 'owner' })).toEqual([]);
    });

    it('refuse what is not a day', async () => {
      for (const args of [{ true_on: '2026-02-30' }, { recorded_from: 'last week' }, { ended_to: '2026-09-01T00:00:00Z' }]) {
        const res = await callTool(server, 'list-memories', args);
        expect(res.error?.code).toBe('INVALID_PARAMS');
        expect(res.error?.message).toContain(Object.keys(args)[0]);
      }
    });
  });

  describe('the day', () => {
    it('is the owner’s for a time, and the day itself for a date kept as midnight UTC', async () => {
      // 10 PM on December 20 in New York.
      add('said late', { became: '2026-12-21T03:00:00.000Z', recorded: '2026-12-21T03:00:00.000Z' });
      add('from a note', { became: day('2026-12-21'), recorded: '2026-12-21T15:00:00.000Z' });
      expect(await list({ became_true_to: '2026-12-20' })).toEqual(['said late']);
      expect(await list({ became_true_from: '2026-12-21' })).toEqual(['from a note']);
      expect(await list({ recorded_from: '2026-12-20', recorded_to: '2026-12-20' })).toEqual(['said late']);
    });
  });
});
