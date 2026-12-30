import { todayKey } from '@vault/viz-ui';
import { writeNext } from '../lib/cursor.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { openNote } from '../lib/vault.js';
import { withoutType } from './types.js';

/** Opens today's daily note, named by its day as in Obsidian (`2026-12-28`), and makes it when there is none yet. */
export async function openDaily(type: string | null, timeZone: string | null): Promise<void> {
  const day = todayKey(timeZone);
  const { data } = await engine.run<{ nodes: Array<{ id: string; types: string[] }> }>('query-nodes', { title_eq: day, select: ['id', 'types'], limit: 20 });
  const known = data.nodes.find((node) => type !== null && node.types.includes(type)) ?? data.nodes[0];
  const open = (nodeId: string): void => { writeNext(); openNote({ nodeId }); };
  if (known) { open(known.id); return; }
  if (type === null) throw new Error('Your vault map names no type for daily notes, so none was made. Choose one in Settings, under Vault map.');
  const made = (await engine.run<{ node_id: string; operation_id?: string }>('create-node', { title: day, types: [type], dry_run: false }).catch((error: unknown) => { throw withoutType(error, type, 'daily notes'); })).data;
  wrote(`Created “${day}”.`, made.operation_id);
  open(made.node_id);
}
