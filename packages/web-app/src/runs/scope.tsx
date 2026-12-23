import { useTool } from '../lib/data.js';
import { count } from '../lib/format.js';
import { engine } from '../lib/server.js';
import type { VaultStats } from '../lib/types.js';

export interface Chosen { kind: string; folder: string }
export const EVERY_NOTE: Chosen = { kind: '', folder: '' };

/** The chosen notes as query-nodes filters, or nothing for every note. */
export function chosenQuery({ kind, folder }: Chosen): { query?: { types?: string[]; path_prefix?: string } } {
  const path = folder.trim().replace(/^\/+|\/+$/g, '');
  const query = { ...(kind ? { types: [kind] } : {}), ...(path ? { path_prefix: `${path}/` } : {}) };
  return Object.keys(query).length > 0 ? { query } : {};
}

/** Which notes a run reads: by kind, by folder, or all. */
export function ChooseNotes({ value, onChange, withKind = true }: { value: Chosen; onChange: (next: Chosen) => void; withKind?: boolean }) {
  const stats = useTool<VaultStats & { folders?: Array<{ path: string }> }>(engine, 'vault-stats', { include_folders: true });
  return (
    <>
      {withKind && (
        <label><span>Notes of the kind</span>
          <select className="wa-select" value={value.kind} onChange={(event) => onChange({ ...value, kind: event.target.value })}>
            <option value="">Any kind</option>
            {(stats.data?.type_counts ?? []).map(({ type, count: total }) => <option key={type} value={type}>{type} ({count(total)})</option>)}
          </select>
        </label>
      )}
      <label><span>In the folder</span><input className="wa-input" list="wa-run-folders" value={value.folder} onChange={(event) => onChange({ ...value, folder: event.target.value })} placeholder="The whole vault" />
        <datalist id="wa-run-folders">{(stats.data?.folders ?? []).map(({ path }) => path && <option key={path} value={path} />)}</datalist></label>
    </>
  );
}
