import { Modal, SuggestModal, TFile, type App } from 'obsidian';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { mergeClient, MergeNotes, type MergeApi, type MergeNote } from '@vault/client-core/merge';
import type { EngineConnection } from '../engine/transport.js';
import { noteTypes } from '../engine/type-key.js';
import type { NoteCandidate } from '@vault/client-core/form';
import { linkCandidates, type CandidateDeps } from '../tasks/candidates.js';
import { keepOpenOnClickOutside } from '../wiki/keep-open.js';
import { vaultNote } from './vault-note.js';

interface Target extends NoteCandidate { file: TFile }

/**
 * Pick the note to keep. Notes of the leaving note's own type come first, and are the ones listed
 * before anything is typed. Wiki pages are left out: Engine doesn't merge into one.
 */
export class MergeTargetModal extends SuggestModal<Target> {
  constructor(
    app: App,
    private readonly gone: TFile,
    private readonly deps: CandidateDeps & { wikiType(): string | null },
    private readonly onPick: (kept: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder(`Merge “${gone.basename}” into…`);
  }

  private typesOf(file: TFile): string[] {
    return noteTypes(this.app.metadataCache.getFileCache(file)?.frontmatter?.[this.deps.typeKey()]);
  }

  getSuggestions(query: string): Target[] {
    const wikiType = this.deps.wikiType();
    return linkCandidates(this.app, this.deps, this.typesOf(this.gone)[0] ?? null, query).flatMap(candidate => {
      const file = this.app.metadataCache.getFirstLinkpathDest(candidate.link.slice(2, -2), '');
      if (!(file instanceof TFile) || file.path === this.gone.path) return [];
      return wikiType !== null && this.typesOf(file).includes(wikiType) ? [] : [{ ...candidate, file }];
    });
  }

  renderSuggestion(target: Target, el: HTMLElement): void {
    el.createDiv({ text: target.label });
    if (target.folder !== '') el.createDiv({ cls: 'vm-folder', text: target.folder });
  }

  onChooseSuggestion(target: Target): void {
    this.onPick(target.file);
  }
}

export interface MergeModalInput {
  gone: TFile;
  kept: TFile;
  /** The leaving note is of the vault map's project kind. */
  project: boolean;
  connect(): Promise<EngineConnection>;
}

/** The merge's dialog. Only its own buttons, × and Esc close it, and nothing does while a merge or
 *  an undo is on its way: its answer holds the undo. */
export class MergeModal extends Modal {
  private root: Root | null = null;
  private api: MergeApi | null = null;
  private busy = false;

  constructor(app: App, private readonly input: MergeModalInput) {
    super(app);
    keepOpenOnClickOutside(this);
  }

  onOpen(): void {
    const { gone, kept, project, connect } = this.input;
    const note = (file: TFile): MergeNote => vaultNote({ title: file.basename, path: file.path, read: () => this.app.vault.read(file) });
    this.api = mergeClient({ gone: note(gone), kept: note(kept), connect });
    this.root = createRoot(this.contentEl);
    this.root.render(createElement(MergeNotes, {
      api: this.api, gone: gone.basename, kept: kept.basename, project,
      undoLater: 'After you close this, you can still ask Vault Chat to undo it, for one day unless you changed how long undo records are kept.',
      onClose: () => this.close(),
      onOpenKept: () => { this.close(); void this.app.workspace.getLeaf(false).openFile(kept); },
      onBusy: busy => { this.busy = busy; },
    }));
  }

  override close(): void {
    if (!this.busy) super.close();
  }

  onClose(): void {
    this.root?.unmount();
    this.root = null;
    void this.api?.close();
    this.api = null;
  }
}
