import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { CHAT_MODEL_META_KEY } from '../../src/auth/client-label.js';
import { addUndoTables } from '../../src/db/migrate.js';
import { createTestDb } from '../helpers/db.js';
import { callerInWords, madeBy, recordCallers } from '../../src/undo/made-by.js';
import { createOperation, listOperations } from '../../src/undo/operation.js';

describe('who made a change (#940)', () => {
  it('names the caller', () => {
    const words = (clientId?: string, chatModel?: string) => callerInWords({ clientId, chatModel }, id => `client ${id} "Claude"`);
    expect(words('service-web-app')).toBe('web app');
    expect(words('service-web-app', 'web app chat')).toBe('web app chat');
    expect(words('service-obsidian-plugin')).toBe('Obsidian');
    expect(words('service-vault-curator')).toBe('Curator');
    expect(words('service-installer')).toBe('installer');
    expect(words()).toBe('a local client');
    // A signed-in client can't pass for one of ours.
    expect(words('ab12', 'web app chat')).toBe('client ab12 "Claude"');
  });

  describe('through a tool call', () => {
    let db: Database.Database;
    let server: McpServer;
    let client: Client;
    beforeEach(async () => {
      db = createTestDb();
      server = new McpServer({ name: 'made-by-test', version: '1' });
      const write = async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        createOperation(db, { source_tool: 'update-node', description: madeBy() ?? '' });
        return { content: [] };
      };
      recordCallers(server, db, () => {
        server.tool('plain', 'No arguments.', write);
        server.tool('shaped', 'With arguments.', { id: z.string() }, write);
        server.registerTool('registered', { inputSchema: { id: z.string() } }, write);
      });
      client = new Client({ name: 'test', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
    });
    afterEach(async () => { await client.close(); await server.close(); db.close(); });

    it('keeps it with the operation, for calls that overlap too', async () => {
      const call = (name: string, chat?: string) => client.callTool({ name, arguments: { id: 'x' }, ...(chat ? { _meta: { [CHAT_MODEL_META_KEY]: chat } } : {}) });
      await Promise.all([call('plain', 'Obsidian chat'), call('shaped', 'web app chat'), call('registered')]);
      const kept = listOperations(db, {}).operations;
      expect(kept.map(o => o.made_by).sort()).toEqual(['Obsidian chat', 'a local client', 'web app chat']);
      expect(kept.every(o => o.made_by === o.description)).toBe(true);
    });

    it('is empty for the Engine\'s own work', () => {
      createOperation(db, { source_tool: 'watcher', description: '' });
      expect(listOperations(db, {}).operations[0]!.made_by).toBeNull();
    });
  });

  it('adds the column to a database from before it, whose changes have nobody', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE undo_operations (operation_id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, source_tool TEXT NOT NULL,
      description TEXT NOT NULL, node_count INTEGER NOT NULL, status TEXT NOT NULL)`);
    db.prepare("INSERT INTO undo_operations VALUES ('o1', 1, 'update-node', 'x', 1, 'active')").run();
    addUndoTables(db);
    addUndoTables(db);
    expect(listOperations(db, {}).operations).toMatchObject([{ operation_id: 'o1', made_by: null }]);
    db.close();
  });
});
