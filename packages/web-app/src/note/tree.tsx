import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { useRead, useTool } from '../lib/data.js';
import { count } from '../lib/format.js';
import { engine } from '../lib/server.js';
import type { NodeRow } from '../lib/types.js';
import { noteHref } from '../lib/vault.js';
import { Icon } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { Button, Shown } from '../ui/parts.js';

export interface Folder { path: string; name: string; /** Notes in it and below it. */ notes: number; /** Notes directly in it. */ own: number; folders: Folder[] }

/** Folders as a tree, from the Engine's flat list of the ones that hold notes. */
export function folderTree(rows: ReadonlyArray<{ path: string; notes: number }>): Folder {
  const root: Folder = { path: '', name: '', notes: 0, own: 0, folders: [] };
  const known = new Map<string, Folder>([['', root]]);
  const at = (path: string): Folder => {
    const found = known.get(path);
    if (found) return found;
    const cut = path.lastIndexOf('/');
    const made: Folder = { path, name: path.slice(cut + 1), notes: 0, own: 0, folders: [] };
    known.set(path, made);
    at(cut === -1 ? '' : path.slice(0, cut)).folders.push(made);
    return made;
  };
  for (const row of rows) at(row.path).own = row.notes;
  const total = (folder: Folder): number => {
    folder.folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    folder.notes = folder.own + folder.folders.reduce((sum, child) => sum + total(child), 0);
    return folder.notes;
  };
  total(root);
  return root;
}

const PAGE = 100;

function Notes({ folder, current }: { folder: string; current: string | null }) {
  const [shown, setShown] = useState(PAGE);
  const read = useRead(`folder:${folder}:${shown}`, async () => {
    const nodes: NodeRow[] = [];
    let total = shown;
    while (nodes.length < Math.min(shown, total)) {
      const { data } = await engine.run<{ nodes: NodeRow[]; total: number }>('query-nodes', { path_dir: folder, select: ['id', 'title', 'file_path'], sort_by: 'title', limit: Math.min(200, shown - nodes.length), offset: nodes.length });
      nodes.push(...data.nodes);
      total = data.nodes.length === 0 ? nodes.length : data.total;
    }
    return { data: { nodes, total }, warnings: [] };
  });
  return (
    <Shown read={read}>{(data) => (
      <>
        {data.nodes.map((note) => (
          <Link key={note.id} to={noteHref({ nodeId: note.id })} className={`wa-leaf${note.id === current ? ' is-on' : ''}`} aria-current={note.id === current ? 'page' : undefined}>{note.title ?? note.file_path}</Link>
        ))}
        {data.total > data.nodes.length && <Button onClick={() => setShown(shown + PAGE * 2)}>Show {count(Math.min(PAGE * 2, data.total - data.nodes.length))} more of {count(data.total)}</Button>}
      </>
    )}</Shown>
  );
}

function Branch({ folder, open, toggle, current }: { folder: Folder; open: ReadonlySet<string>; toggle: (path: string) => void; current: string | null }) {
  const isOpen = open.has(folder.path);
  return (
    <div className="wa-branch">
      <button type="button" className="wa-leaf is-folder" aria-expanded={isOpen} onClick={() => toggle(folder.path)}>
        <Icon name={isOpen ? 'down' : 'right'} size={14} /><span>{folder.name}</span><span className="wa-faint">{count(folder.notes)}</span>
      </button>
      {isOpen && (
        <div className="wa-branch-in">
          {folder.folders.map((child) => <Branch key={child.path} folder={child} open={open} toggle={toggle} current={current} />)}
          {folder.own > 0 && <Notes folder={folder.path} current={current} />}
        </div>
      )}
    </div>
  );
}

const KEY = 'remembrancer.folders';
const readOpen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]); } catch { return new Set(); } };

/** The vault's folders. Each one's notes are read when it is opened, so a large vault costs nothing up front. */
export function FolderTree({ current, path }: { current: string | null; path: string | null }) {
  const read = useTool<{ folders: Array<{ path: string; notes: number }> }>(engine, 'vault-stats', { include_folders: true });
  const [open, setOpen] = useState<ReadonlySet<string>>(readOpen);
  const tree = useMemo(() => folderTree(read.data?.folders ?? []), [read.data]);
  const save = (next: ReadonlySet<string>): void => { setOpen(next); try { localStorage.setItem(KEY, JSON.stringify([...next])); } catch { /* Kept for this visit. */ } };
  // The folders down to the open note.
  useEffect(() => {
    if (!path?.includes('/')) return;
    const parts = path.split('/').slice(0, -1);
    const down = parts.map((_part, i) => parts.slice(0, i + 1).join('/'));
    setOpen((was) => (down.every((folder) => was.has(folder)) ? was : new Set([...was, ...down])));
  }, [path]);
  /** Right opens a folder and goes into it, Left closes it and goes up to the one it is in. */
  const keys = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const leaf = (event.target as Element).closest<HTMLElement>('.wa-leaf');
    if (step === 0 || !leaf || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const isOpen = leaf.getAttribute('aria-expanded');
    event.preventDefault();
    if (isOpen === (step === 1 ? 'false' : 'true')) { leaf.click(); return; }
    const near = step === -1 ? leaf.closest('.wa-branch-in')?.parentElement : isOpen === null ? null : leaf.nextElementSibling;
    near?.querySelector<HTMLElement>('.wa-leaf')?.focus();
  };
  const toggle = (folder: string): void => { const next = new Set(open); if (!next.delete(folder)) next.add(folder); save(next); };
  return (
    <nav className="wa-tree" aria-label="Folders" onKeyDown={keys}>
      <Shown read={read}>{() => (
        <>
          {tree.folders.map((folder) => <Branch key={folder.path} folder={folder} open={open} toggle={toggle} current={current} />)}
          {tree.own > 0 && <Notes folder="" current={current} />}
        </>
      )}</Shown>
    </nav>
  );
}
