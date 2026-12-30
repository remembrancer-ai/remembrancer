import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { ChangeLine, changeText, isJournal, whoMade } from '../lib/changes.js';
import { ago, counted, timeText } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import type { UndoOperation } from '../lib/types.js';
import { undoPast } from '../lib/undo.js';
import { useVault } from '../lib/vault.js';
import { Button, Menu, Quiet, Shown } from '../ui/parts.js';

/** The changes a list can be narrowed to, by the tools that make them. */
const TOOLS: ReadonlyArray<{ tool: string | null; label: string }> = [
  { tool: null, label: 'All changes' }, { tool: 'update-node', label: 'Edited nodes' }, { tool: 'create-node', label: 'New nodes' }, { tool: 'delete-node', label: 'Deleted nodes' }, { tool: 'merge-nodes', label: 'Merges' },
  { tool: 'batch-mutate', label: 'Several nodes at once' }, { tool: 'wiki-write', label: 'Wiki pages' }, { tool: 'update-schema', label: 'Types' }, { tool: 'update-global-field', label: 'Fields' },
];
const PAGE = 50;
const HOUR = 3_600_000;

/** How long a change can still be undone. */
export function keptFor(timestamp: string, hours: number, now = Date.now()): string {
  const left = Date.parse(timestamp) + hours * HOUR - now;
  return left <= 0 ? 'about to expire' : left < HOUR ? `${Math.max(1, Math.round(left / 60_000))} min` : left < 48 * HOUR ? `${Math.round(left / HOUR)} h` : counted(Math.round(left / (24 * HOUR)), 'day');
}

/** Every write through the Engine, each with its undo, one at a time or several together. */
export function Changes() {
  const [tool, setTool] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [journal, setJournal] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const { settings } = useVault();
  const hours = Number(settings.data?.domains.engine?.effective['undoRetentionHours'] ?? 24);
  const read = useTool<{ operations: UndoOperation[]; truncated: boolean }>(engine, 'list-undo-history', { status: all ? 'all' : 'active', limit, ...(tool ? { source_tool: tool } : {}) });
  const undo = (operations: UndoOperation[]): void => {
    setBusy(true);
    undoPast(operations).then(() => setTicked(new Set()), sayTrouble).finally(() => setBusy(false));
  };
  return (
    <>
      <div className="wa-bar">
        <Menu label="Which changes" button={TOOLS.find((entry) => entry.tool === tool)!.label} items={TOOLS.map((entry) => ({ label: entry.label, checked: entry.tool === tool, run: () => { setTool(entry.tool); setLimit(PAGE); } }))} />
        <Button pressed={all} onClick={() => setAll(!all)}>Include undone and expired</Button><Button pressed={journal} onClick={() => setJournal(!journal)}>Include the Curator’s journal</Button><span className="wa-spring" /><span className="wa-dim">A change can be undone for {hours < 48 ? `${hours} hours` : counted(Math.round(hours / 24), 'day')}</span></div>
      <Shown read={read} empty={(data) => data.operations.length === 0 && 'No changes to undo. Edits made in the files themselves are listed under Files.'}>{(data) => {
        const shown = journal ? data.operations : data.operations.filter((operation) => !isJournal(operation));
        const chosen = shown.filter((operation) => operation.status === 'active' && ticked.has(operation.operation_id));
        return (
          <>
            {chosen.length > 0 && <div className="wa-strip"><span>{counted(chosen.length, 'change')} selected</span><Button look="primary" icon="undo" disabled={busy} onClick={() => undo(chosen)}>{busy ? 'Undoing…' : `Undo ${chosen.length === 1 ? 'it' : 'them'}`}</Button><Button onClick={() => setTicked(new Set())}>Clear</Button></div>}
            {shown.length > 0 && <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th><span className="wa-hidden">Select</span></th><th>Change</th><th className="is-num">Nodes</th><th>Made by</th><th>When</th><th>Undo within</th><th /></tr></thead><tbody>
              {shown.map((operation) => (
                <tr key={operation.operation_id}>
                  <td>{operation.status === 'active' && <input type="checkbox" aria-label={`Select: ${changeText(operation)}`} checked={ticked.has(operation.operation_id)} onChange={(event) => { const next = new Set(ticked); if (event.target.checked) next.add(operation.operation_id); else next.delete(operation.operation_id); setTicked(next); }} />}</td>
                  <td><ChangeLine operation={operation} /></td><td className="is-num">{operation.node_count || ''}</td><td className="is-short" title={operation.made_by ?? undefined}>{whoMade(operation)}</td><td className="wa-dim is-short" title={timeText(operation.timestamp)}>{ago(operation.timestamp)}</td>
                  <td className="wa-dim is-short">{operation.status === 'active' ? keptFor(operation.timestamp, hours) : operation.status === 'undone' ? 'Undone' : 'Expired'}</td>
                  <td className="is-end">{operation.status === 'active' && <Button icon="undo" disabled={busy} onClick={() => undo([operation])}>Undo</Button>}</td>
                </tr>
              ))}
            </tbody></table></div>}
            {shown.length === 0 && <Quiet>Only the Curator’s journal has changed.</Quiet>}
            {data.truncated && limit < 100 && <div className="wa-actions is-start wa-hits-foot"><Button look="outline" onClick={() => setLimit(100)}>Show older</Button></div>}
          </>
        );
      }}</Shown>
    </>
  );
}
