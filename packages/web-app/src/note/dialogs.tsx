import { useState, type FormEvent } from 'react';
import { LinkPicker, writtenValue } from '@vault/client-core/form';
import { useAction, useTool } from '../lib/data.js';
import { counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { wrote } from '../lib/toasts.js';
import { Button, Dialog, Loading, Trouble } from '../ui/parts.js';
import { byName, none, Pick } from '../ui/pick.js';
import { findFor } from './find.js';
import { useGuesses } from './guesses.js';
import { useTypes, withoutType } from './types.js';

export interface NoteRef { id: string; title: string | null; version?: number }

export function RenameNote({ note, onClose }: { note: NoteRef; onClose: () => void }) {
  const [title, setTitle] = useState(note.title ?? '');
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const { data } = await engine.run<{ operation_id?: string }>('update-node', { node_id: note.id, set_title: title.trim(), dry_run: false, ...(note.version ? { expected_version: note.version } : {}) });
      wrote(`Renamed to “${title.trim()}”. Links to it are updated.`, data.operation_id);
      onClose();
    });
  };
  return (
    <Dialog title="Rename node" onClose={onClose}>
      <form className="wa-form" onSubmit={submit}>
        <label><span>Title</span><input className="wa-input" autoFocus required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <p className="wa-dim">This also renames the file and updates every link to the node.</p>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !title.trim() || title.trim() === note.title}>{busy ? 'Renaming…' : 'Rename'}</Button></div>
      </form>
    </Dialog>
  );
}

interface DeletePreview { title: string | null; incoming_reference_count: number; referencing_nodes: Array<{ title?: string | null }> }

export function DeleteNote({ note, onClose, onDeleted }: { note: NoteRef; onClose: () => void; onDeleted?: () => void }) {
  const preview = useTool<DeletePreview>(engine, 'delete-node', { node_id: note.id, dry_run: true });
  const { busy, error, run } = useAction();
  const remove = (): void => void run(async () => {
    const { data } = await engine.run<{ operation_id?: string }>('delete-node', { node_id: note.id, confirm: true, ...(note.version ? { expected_version: note.version } : {}) });
    wrote(`Deleted “${note.title}”.`, data.operation_id);
    onClose();
    onDeleted?.();
  });
  return (
    <Dialog title={`Delete “${note.title}”?`} onClose={onClose}>
      <div className="wa-form">
        {preview.loading ? <Loading>Checking what links to it…</Loading> : preview.data && (
          <p>{preview.data.incoming_reference_count === 0 ? 'Nothing links to it.' : `${counted(preview.data.incoming_reference_count, 'link')} to it will stop working${preview.data.referencing_nodes.length > 0 ? `, from ${preview.data.referencing_nodes.slice(0, 3).map((node) => node.title).join(', ')}` : ''}.`} You can undo this.</p>
        )}
        {(error ?? preview.error) && <Trouble>{error ?? preview.error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="danger" icon="trash" disabled={busy || preview.data === undefined} onClick={remove}>{busy ? 'Deleting…' : 'Delete node'}</Button></div>
      </div>
    </Dialog>
  );
}

/** Moves the note's file; its name and links stay. */
export function MoveNote({ note, onClose }: { note: NoteRef & { file_path: string }; onClose: () => void }) {
  const here = note.file_path.split('/').slice(0, -1).join('/');
  const [folder, setFolder] = useState(here);
  const folders = useTool<{ folders: Array<{ path: string }> }>(engine, 'vault-stats', { include_folders: true });
  const { busy, error, run } = useAction();
  const wanted = folder.trim().replace(/^\/+|\/+$/g, '');
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const { data } = await engine.run<{ operation_id?: string }>('update-node', { node_id: note.id, set_directory: wanted, dry_run: false });
      wrote(`Moved to ${wanted || 'the top of the vault'}.`, data.operation_id);
      onClose();
    });
  };
  return (
    <Dialog title={`Move “${note.title}”`} onClose={onClose}>
      <form className="wa-form" onSubmit={submit}>
        <label><span>Folder</span><input className="wa-input" list="wa-folders" value={folder} onChange={(event) => setFolder(event.target.value)} placeholder="The top of the vault" /></label>
        <datalist id="wa-folders">{(folders.data?.folders ?? []).map(({ path }) => path && <option key={path} value={path} />)}</datalist>
        <p className="wa-dim">A new folder is created if needed. Links to the node keep working.</p>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || wanted === here}>{busy ? 'Moving…' : 'Move'}</Button></div>
      </form>
    </Dialog>
  );
}

/** A new note: a title, a type and the links it most likely has, from the node that is open; the rest is written in the editor. `fields` are for the type it opens with, and are left out when another is chosen. `task`: the type of one that is a task and nothing else. */
export function NewNote({ title: initial = '', type: givenType, task, fields = {}, onClose, onCreated }: { title?: string; type?: string; task?: string; fields?: Record<string, unknown>; onClose: () => void; onCreated: (id: string, title: string) => void }) {
  const initialType = task ?? givenType;
  const [title, setTitle] = useState(initial);
  const [type, setType] = useState(initialType ?? '');
  const types = useTypes();
  const { busy, error, run } = useAction();
  const set = type === (initialType ?? '') ? Object.entries(fields) : [];
  const guesses = useGuesses(type || null);
  /** The guesses that were changed or cleared, for the type they were made for. */
  const [changed, setChanged] = useState<{ type: string; links: Readonly<Record<string, readonly string[]>> }>({ type, links: {} });
  const own = changed.type === type ? changed.links : {};
  const linked = guesses.map((guess) => ({ ...guess, links: own[guess.field.name] ?? [guess.link] }));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const given = [...linked.flatMap(({ field, many, links }) => (links.length > 0 ? [[field.name, writtenValue(field, many ? links : links[0])] as const] : [])), ...set];
    void run(async () => {
      const { data } = await engine.run<{ node_id: string; operation_id?: string }>('create-node', { title: title.trim(), types: type ? [type] : [], ...(given.length > 0 ? { fields: Object.fromEntries(given) } : {}), dry_run: false })
        .catch((failure: unknown) => { throw task ? withoutType(failure, task, 'tasks') : failure; });
      wrote(`Created “${title.trim()}”.`, data.operation_id);
      onClose();
      onCreated(data.node_id, title.trim());
    });
  };
  return (
    <Dialog title={task ? 'New task' : 'New node'} onClose={onClose}>
      <form className="wa-form" onSubmit={submit}>
        <label><span>Title</span><input className="wa-input" autoFocus required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        {!task && <label><span>Type</span><Pick label="Type" value={type} onChange={setType} options={[none(), ...byName(types.filter((row) => row.has_schema).map((row) => row.name))]} /></label>}
        {linked.map(({ field: { name, referenceTarget }, label, many, links }) => (
          <div key={name} className="wa-field wa-node-form"><span>{label}</span><LinkPicker label={label} many={many} value={links} search={(text) => findFor(referenceTarget, text)} onChange={(next) => setChanged({ type, links: { ...own, [name]: next } })} /></div>
        ))}
        {set.length > 0 && <p className="wa-dim">From this view’s filters: {set.map(([name, value]) => `${name} ${Array.isArray(value) ? value.join(', ') : String(value)}`).join(', ')}</p>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !title.trim()}>{busy ? 'Creating…' : task ? 'Create task' : 'Create node'}</Button></div>
      </form>
    </Dialog>
  );
}
