import { Modal, type App } from 'obsidian';
import { useState, type FormEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';

export interface NewType { name: string; directory: string }

/** "Create type" in the menu of types (#1030): its name and the folder its nodes go in. Engine makes it, and
 *  its fields are added later, in the web app or by an AI caller. */
function NewTypeForm({ named, onSave, onCancel }: { named: string; onSave: (type: NewType) => Promise<string | null>; onCancel: () => void }) {
  const [name, setName] = useState(named);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || name.trim() === '') return;
    setBusy(true);
    setProblem(null);
    const why = await onSave({ name: name.trim(), directory: folder.trim().replace(/^\/+|\/+$/g, '') });
    if (why !== null) { setProblem(why); setBusy(false); }
  };
  return (
    <form className="vt-form" onSubmit={event => void save(event)}>
      <div className="vt-rest">
        <label className="vt-field"><span className="vt-label">Name</span><input type="text" className="vt-input" autoFocus value={name} onChange={event => setName(event.target.value)} placeholder="recipe" /></label>
        <label className="vt-field"><span className="vt-label">Folder</span><input type="text" className="vt-input" value={folder} onChange={event => setFolder(event.target.value)} placeholder="Where its new nodes go. Empty: the top of the vault" /></label>
      </div>
      {problem !== null && <p className="vt-problem" role="alert">{problem}</p>}
      <div className="vt-actions">
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className="mod-cta" disabled={busy || name.trim() === ''}>{busy ? 'Creating…' : 'Create type'}</button>
      </div>
    </form>
  );
}

export class NewTypeModal extends Modal {
  private root: Root | null = null;

  /** `create` makes the type; `then` is called with its name once it is there. */
  constructor(app: App, private readonly named: string, private readonly create: (type: NewType) => Promise<void>, private readonly then: (name: string) => void) {
    super(app);
  }

  override onOpen(): void {
    this.modalEl.classList.add('vt-modal');
    this.titleEl.textContent = 'New type';
    this.root = createRoot(this.contentEl);
    this.root.render(<NewTypeForm named={this.named} onCancel={() => this.close()} onSave={async (type) => {
      try { await this.create(type); } catch (err) { return `Not created: ${err instanceof Error ? err.message : String(err)}`; }
      // Closed while Engine was still answering: the type is there, and the line is left as it is.
      if (this.root === null) return null;
      this.close();
      this.then(type.name);
      return null;
    }} />);
  }

  override onClose(): void {
    this.root?.unmount();
    this.root = null;
  }
}
