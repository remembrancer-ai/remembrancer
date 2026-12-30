import { useTool } from '../lib/data.js';
import { count } from '../lib/format.js';
import { engine } from '../lib/server.js';
import type { VaultStats } from '../lib/types.js';
import { none, Pick } from '../ui/pick.js';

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
        <label><span>Type</span>
          <Pick label="Type" value={value.kind} onChange={(kind) => onChange({ ...value, kind })}
            options={[none('Any type'), ...(stats.data?.type_counts ?? []).map(({ type, count: total }) => ({ value: type, label: `${type} (${count(total)})` }))]} />
        </label>
      )}
      <label><span>Folder</span><input className="wa-input" list="wa-run-folders" value={value.folder} onChange={(event) => onChange({ ...value, folder: event.target.value })} placeholder="The whole vault" />
        <datalist id="wa-run-folders">{(stats.data?.folders ?? []).map(({ path }) => path && <option key={path} value={path} />)}</datalist></label>
    </>
  );
}
