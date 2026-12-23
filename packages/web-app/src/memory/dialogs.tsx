import { useState, type FormEvent } from 'react';
import { entityKinds } from '@vault/settings-registry';
import { useAction } from '../lib/data.js';
import { today } from '../lib/format.js';
import { engine, ToolError } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { useVault } from '../lib/vault.js';
import type { FullNote } from '../note/note.js';
import { Button, Dialog, Trouble } from '../ui/parts.js';
import { CATEGORIES, expire, FROM_APP, subjectArgs, update, type Memory, type Subject } from './memory.js';
import { EditSubjects } from './subjects.js';

function Category({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const known = (CATEGORIES as readonly string[]).includes(value) || value === '';
  return <label><span>Kind of memory</span><select className="wa-select" value={value} onChange={(event) => onChange(event.target.value)}>{value === '' && <option value="">None</option>}{!known && <option>{value}</option>}{CATEGORIES.map((name) => <option key={name}>{name}</option>)}</select></label>;
}

/** Beside the memory: what the Engine's check of it against the others came to. */
interface Created extends Memory { operation?: 'add' | 'update' | 'contradict' | 'noop' }

const MADE: Record<string, string> = { update: 'Remembered. It replaces an earlier memory.', contradict: 'Remembered. An earlier memory is now a past fact.', noop: 'That was known already.' };

export function NewMemory({ from, onClose, onMade }: { /** The note it is drawn from; without one, it is the owner's word. */ from?: FullNote; onClose: () => void; onMade?: (id: number) => void }) {
  const { map: { vault } } = useVault();
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('fact');
  const [since, setSince] = useState('');
  // People, companies and projects are what a memory can be about; any other note is where it is filed.
  const isSubject = from?.types.some((type) => entityKinds(vault).includes(type)) ?? false;
  const [subjects, setSubjects] = useState<Subject[]>(from && isSubject ? [{ name: from.title ?? from.file_path, node_id: from.id, title: from.title, status: 'linked', set_by: 'tool' }] : []);
  const hash = from?.metadata?.content_hash;
  const { busy, error, run } = useAction();
  const save = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const args = { source: 'owner', content: content.trim(), category, evidence: from && hash ? { kind: 'note', node_id: from.id, hash } : FROM_APP, ...(from ? { scope: 'node', node_id: from.id } : {}), ...(subjects.length > 0 ? { subjects: subjectArgs(subjects) } : {}), ...(since.trim() ? { true_since: since.trim() } : {}) };
      const made = await engine.run<Created>('create-memory', args).catch((failure: unknown) => {
        const known = failure instanceof ToolError && failure.code === 'DUPLICATE_MEMORY' ? (failure.details as { existing_id?: number } | undefined)?.existing_id : undefined;
        if (known === undefined) throw failure;
        return { data: { id: known, operation: 'noop' as const }, warnings: [] };
      });
      wrote(MADE[made.data.operation ?? 'add'] ?? 'Remembered.');
      // A date it couldn't read, say: the memory was kept, dated today.
      for (const warning of made.warnings) if (warning.severity !== 'info' && warning.message) sayTrouble(warning.message);
      onClose();
      onMade?.(made.data.id);
    });
  };
  return (
    <Dialog title="New memory" onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        <label><span>What to remember</span><textarea className="wa-area" rows={3} required maxLength={10_000} value={content} onChange={(event) => setContent(event.target.value)} placeholder="Northwind reviews its budget each March." /></label>
        <div className="wa-field"><span>About</span><EditSubjects value={subjects} onChange={setSubjects} /></div>
        <Category value={category} onChange={setCategory} />
        <label><span>True since (a day, a month or a year; today when empty)</span><input className="wa-input" value={since} onChange={(event) => setSince(event.target.value)} placeholder="March 2026" /></label>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !content.trim()}>{busy ? 'Saving…' : 'Remember it'}</Button></div>
      </form>
    </Dialog>
  );
}

/** Changes a memory. New wording makes a new version. */
export function EditMemory({ memory, onClose, onSaved }: { memory: Memory; onClose: () => void; onSaved: (id: number) => void }) {
  const [content, setContent] = useState(memory.content);
  const [category, setCategory] = useState(memory.category ?? '');
  const { busy, error, run } = useAction();
  const reworded = content.trim() !== memory.content;
  const save = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const change = { ...(reworded ? { content: content.trim(), evidence: FROM_APP } : {}), ...(category !== (memory.category ?? '') ? { category } : {}) };
      const kept = Object.keys(change).length > 0 ? (await update(memory.id, change)).data : memory;
      wrote('Memory changed. Its earlier wording is kept in its history.');
      onClose();
      onSaved(kept.id);
    });
  };
  return (
    <Dialog title="Edit memory" onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        <label><span>What it says</span><textarea className="wa-area" rows={4} required maxLength={10_000} value={content} onChange={(event) => setContent(event.target.value)} /></label>
        <Category value={category} onChange={setCategory} />
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !content.trim()}>{busy ? 'Saving…' : 'Save'}</Button></div>
      </form>
    </Dialog>
  );
}

/** A fact that was true and has changed: it stays readable as a past fact. */
export function EndFact({ memory, onClose }: { memory: Memory; onClose: () => void }) {
  const [until, setUntil] = useState(today());
  const [why, setWhy] = useState('');
  const { busy, error, run } = useAction();
  const save = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      await expire(memory.id, { keep_readable: true, reason: why.trim() || 'no longer true', invalid_at: until === today() ? new Date().toISOString() : `${until}T00:00:00.000Z` });
      wrote('Kept as a past fact.');
      onClose();
    });
  };
  return (
    <Dialog title="No longer true?" onClose={onClose} keep={busy}>
      <form className="wa-form" onSubmit={save}>
        <p>{memory.content}</p>
        <label><span>It was true until</span><input className="wa-input" type="date" required value={until} onChange={(event) => setUntil(event.target.value)} /></label>
        <label><span>Why (optional)</span><input className="wa-input" value={why} onChange={(event) => setWhy(event.target.value)} /></label>
        <p className="wa-dim">Chat and wikis still see it, as something that was true until then.</p>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={busy || !until}>{busy ? 'Saving…' : 'End it'}</Button></div>
      </form>
    </Dialog>
  );
}

/** Out of sight, with a way back; or gone for good. */
export function PutAway({ memory, how, onClose, onDone }: { memory: Memory; how: 'retire' | 'purge'; onClose: () => void; onDone: () => void }) {
  const { busy, error, run } = useAction();
  const act = (): void => void run(async () => {
    if (how === 'purge') await expire(memory.id, { purge: true, confirm: true });
    else await expire(memory.id, { reason: 'deleted' });
    wrote(how === 'purge' ? 'Erased.' : 'Retired. Show replaced and retired ones to bring it back.');
    onClose();
    onDone();
  });
  return (
    <Dialog title={how === 'purge' ? 'Erase this memory for good?' : 'Retire this memory?'} onClose={onClose} keep={busy}>
      <div className="wa-form">
        <p>{memory.content}</p>
        <p className="wa-dim">{how === 'purge' ? 'The memory and its search entry are deleted. This can’t be undone.' : 'For a memory that was never right. Chat, wikis and search stop seeing it. You can bring it back.'}</p>
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="danger" disabled={busy} onClick={act}>{busy ? 'Working…' : how === 'purge' ? 'Erase for good' : 'Retire'}</Button></div>
      </div>
    </Dialog>
  );
}
