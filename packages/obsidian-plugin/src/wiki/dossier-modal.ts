import { Modal, type App } from 'obsidian';
import { keepOpenOnClickOutside } from './keep-open.js';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DossierBuild, type NoteKind } from '@vault/viz-ui';
import { dossierKindOf as kindOf, offersDossier as offers } from '@vault/client-core/curator';
import type { VaultSettings } from '@vault/settings-registry';
import { noteTypes } from '../engine/type-key.js';
import { makeWikiRebuildClient } from '../provenance/wiki-rebuild-client.js';

/** Whether to offer a dossier for a note with this frontmatter value under the type key. */
export const offersDossier = (types: unknown, vault: VaultSettings): boolean => offers(noteTypes(types), vault);

/** The note's kind for the wiki panel, from the same value. */
export const dossierKindOf = (types: unknown, vault: VaultSettings): NoteKind | null => kindOf(noteTypes(types), vault);

export interface DossierModalInput {
  /** The note's file name, shown until Engine names it. */
  noteTitle: string;
  /** The note's path: Engine resolves it to the one note, never a namesake in another folder. */
  notePath: string;
  endpoint: string;
  token: string;
  /** Resolves the note's path to its Engine node. */
  note: (path: string) => Promise<{ id: string; title: string }>;
  /** Open the dossier's page by its title. */
  onOpenPage: (title: string) => void;
  /** The dialog closed: a build may be running now, which an open wiki panel should show. */
  onClosed?: () => void;
  connect?: Parameters<typeof makeWikiRebuildClient>[0]['connect'];
}

/** "Build dossier" (#715): build-dossier's free dry run, the paid build on confirm, its status, and
 *  the page to open. Closing it closes its Curator connection but doesn't stop a build. */
export class DossierModal extends Modal {
  private root: Root | null = null;
  private client: ReturnType<typeof makeWikiRebuildClient> | null = null;

  constructor(app: App, private readonly input: DossierModalInput) {
    super(app);
    keepOpenOnClickOutside(this);
  }

  onOpen(): void {
    const { endpoint, token, connect } = this.input;
    this.client = makeWikiRebuildClient({ endpoint, token, ...(connect ? { connect } : {}) });
    // The same dialog as the wiki panel's, which opens this flow too (#554).
    this.modalEl?.classList.add('vp-rebuild-modal');
    this.root = createRoot(this.contentEl);
    this.root.render(createElement(DossierBuild, {
      api: this.client.dossier, note: this.input.note, noteTitle: this.input.noteTitle, noteRef: this.input.notePath,
      onClose: () => this.close(),
      onOpenPage: title => { this.close(); this.input.onOpenPage(title); },
    }));
  }

  onClose(): void {
    this.root?.unmount();
    this.root = null;
    void this.client?.close();
    this.client = null;
    this.input.onClosed?.();
  }
}
