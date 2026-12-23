import { engine, errorText, ToolError } from '../lib/server.js';

/** A note's text as the Engine holds it, with what a save must quote to be sure nothing changed since. */
export interface BodyRead { body: string; version: number; hash: string | null }

export type DraftStatus =
  /** The file holds what is on screen. */
  | 'saved'
  | 'unsaved'
  | 'saving'
  /** Another editor just saved the file and the Engine hasn't read it yet: tried again by itself. */
  | 'waiting'
  /** The text changed elsewhere under unsaved text. Nothing is saved until the owner chooses. */
  | 'conflict'
  /** The save didn't go through. Tried again on the next change, or by hand. */
  | 'failed';

export interface DraftView {
  text: string;
  status: DraftStatus;
  /** When this tab last wrote the file. */
  savedAt: number | null;
  /** The other version, in a conflict. */
  theirs: string | null;
  /** Unsaved text that was set aside for the other version, to copy from. */
  setAside: string | null;
  error: string | null;
}

export interface DraftIo {
  read(): Promise<BodyRead>;
  /** Writes the text if the note is still at `base`; gives the version it became. */
  write(text: string, base: BodyRead, session: string): Promise<{ version: number | null }>;
  now(): number;
  /** Runs `work` in `ms`; gives a way to call it off. */
  later(work: () => void, ms: number): () => void;
}

const IDLE_MS = 1_200;
/** Someone typing without a pause still saves this often. */
const LONGEST_MS = 10_000;
const UNREAD_RETRY_MS = 2_500;
const UNREAD_RETRIES = 12;
/** The Engine keeps the saves of one session in one undo entry; after this long without one, a new entry starts. */
const SESSION_MS = 2 * 60_000;

const codeOf = (error: unknown): string => (error instanceof ToolError ? error.code : '');
const unreadChange = (error: unknown): boolean =>
  error instanceof ToolError && error.code === 'CONTENT_HASH_MISMATCH' && (error.details as { unread_file_change?: unknown } | undefined)?.unread_file_change === true;

/**
 * One note's text while it is edited: saved by itself a moment after typing stops, and only over the
 * version it was typed on. A change made elsewhere (Obsidian, an AI caller, another tab) shows at once
 * when nothing here is unsaved; under unsaved text it stops the saving and the owner chooses.
 */
export class NoteDraft {
  private base: BodyRead;
  /** The text on screen that stands for `base`: the Engine may store it a little differently (a last line break). */
  private clean: string;
  private view: DraftView;
  private running: Promise<void> | null = null;
  private callOff: (() => void) | null = null;
  private dirtySince: number | null = null;
  private unreadTries = 0;
  private session = { id: crypto.randomUUID(), at: 0 };
  private readonly listeners = new Set<() => void>();

  constructor(first: BodyRead, private readonly io: DraftIo) {
    this.base = first;
    this.clean = first.body;
    this.view = { text: first.body, status: 'saved', savedAt: null, theirs: null, setAside: null, error: null };
  }

  readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  readonly snapshot = (): DraftView => this.view;

  /** The text of a save on its way. */
  private sending: string | null = null;

  /** Whether the file may hold anything but what is on screen: a save on its way counts, and so does a
   *  conflict, where typing back the text from before it still leaves the other version in the file. */
  get unsaved(): boolean {
    return this.view.status === 'conflict' || this.view.text !== this.clean || (this.sending !== null && this.sending !== this.view.text);
  }

  /** The next save starts its own undo entry. One entry holds the note as it was before its first save, so a
   *  version made elsewhere in between would otherwise be in no entry, and nothing could bring it back. */
  private newSession(): void { this.session = { id: crypto.randomUUID(), at: 0 }; }

  private show(change: Partial<DraftView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of [...this.listeners]) listener();
  }

  type(text: string): void {
    if (text === this.view.text) return;
    const { status } = this.view;
    const next: DraftStatus = status === 'conflict' || status === 'saving' || status === 'waiting' ? status : text === this.clean ? 'saved' : 'unsaved';
    this.show({ text, status: next, ...(next === 'unsaved' ? { error: null } : {}) });
    if (this.unsaved) { this.dirtySince ??= this.io.now(); this.schedule(); } else { this.dirtySince = null; }
  }

  private schedule(ms?: number): void {
    if (this.view.status === 'conflict') return;
    this.callOff?.();
    const wait = ms ?? Math.max(0, Math.min(IDLE_MS, (this.dirtySince ?? this.io.now()) + LONGEST_MS - this.io.now()));
    this.callOff = this.io.later(() => { this.callOff = null; void this.save(); }, wait);
  }

  /** The note was read again. Nothing here is ever replaced while it holds unsaved text. */
  took(read: BodyRead): void {
    // An answer sent before the last save describes the note before it.
    if (this.running || read.version < this.base.version) return;
    if (read.version !== this.base.version) this.newSession();
    if (read.body === this.view.text) {
      this.base = read;
      this.clean = read.body;
      this.dirtySince = null;
      if (this.view.status !== 'saved') this.show({ status: 'saved', theirs: null, error: null });
      return;
    }
    if (read.body === this.base.body) { this.base = read; return; }
    if (!this.unsaved) {
      this.base = read;
      this.clean = read.body;
      this.show({ text: read.body, status: 'saved' });
      return;
    }
    this.base = read;
    this.callOff?.();
    this.show({ status: 'conflict', theirs: read.body });
  }

  /** Saves now if anything is unsaved, and waits for it. */
  async flush(): Promise<void> {
    this.callOff?.();
    this.callOff = null;
    if (this.running) await this.running;
    if (this.unsaved && this.view.status !== 'conflict') await this.save();
  }

  private save(): Promise<void> {
    this.running ??= this.write().finally(() => {
      this.running = null;
      // Typed while the save was running.
      if (this.unsaved && (this.view.status === 'unsaved')) this.schedule();
    });
    return this.running;
  }

  private async write(): Promise<void> {
    if (!this.unsaved || this.view.status === 'conflict') return;
    const text = this.view.text;
    const base = this.base;
    if (this.io.now() - this.session.at > SESSION_MS) this.newSession();
    this.sending = text;
    this.show({ status: 'saving', error: null });
    try {
      const { version } = await this.io.write(text, base, this.session.id);
      this.landed(text, { body: text, version: version ?? base.version, hash: null });
      // What the file holds now: the hash the next save quotes, and the text as it was stored.
      const read = await this.io.read().catch(() => null);
      if (read) this.adopt(text, read, version);
    } catch (error) {
      await this.failed(error, text, base);
    }
  }

  private landed(text: string, base: BodyRead): void {
    this.sending = null;
    this.base = base;
    this.clean = text;
    this.unreadTries = 0;
    this.session.at = this.io.now();
    this.dirtySince = this.unsaved ? this.io.now() : null;
    this.show({ status: this.unsaved ? 'unsaved' : 'saved', savedAt: this.io.now(), theirs: null, error: null });
  }

  /** Reads back what a save stored. A version past the save's own is somebody else's change. */
  private adopt(sent: string, read: BodyRead, saved: number | null): void {
    if (saved === null || read.version === saved || read.body === sent) { this.base = read; return; }
    const running = this.running;
    this.running = null;
    this.took(read);
    this.running = running;
  }

  private async failed(error: unknown, text: string, base: BodyRead): Promise<void> {
    if (unreadChange(error) && this.unreadTries < UNREAD_RETRIES) {
      this.sending = null;
      this.unreadTries++;
      this.show({ status: 'waiting' });
      this.schedule(UNREAD_RETRY_MS);
      return;
    }
    // Refused because the note moved on, or the answer was lost and the save may have been made: look.
    const read = await this.io.read().catch(() => null);
    if (read && read.body === text && read.version > base.version) { this.landed(text, read); return; }
    this.sending = null;
    if (read && read.version !== base.version) this.newSession();
    if (read && read.body !== base.body) {
      this.base = read;
      this.show({ status: 'conflict', theirs: read.body });
      return;
    }
    const moved = codeOf(error) === 'STALE_NODE' || codeOf(error) === 'CONTENT_HASH_MISMATCH';
    if (read && moved && read.version !== base.version) {
      // Only its fields or kinds changed: the text is still the one typed on.
      this.base = read;
      this.show({ status: 'unsaved' });
      return;
    }
    // Typed back to what the file holds while the save was failing: there is nothing left to save.
    if (read && !this.unsaved) this.show({ status: 'saved', error: null });
    else this.show({ status: 'failed', error: errorText(error) });
  }

  /** Conflict: this text is saved over the other version, which stays in the undo history. */
  keepMine(): Promise<void> {
    if (this.view.status !== 'conflict') return Promise.resolve();
    this.clean = this.base.body;
    this.show({ status: this.view.text === this.clean ? 'saved' : 'unsaved', theirs: null });
    return this.flush();
  }

  /** Conflict: the other version is shown, and the unsaved text set aside to copy from. */
  takeTheirs(): void {
    if (this.view.status !== 'conflict') return;
    this.clean = this.base.body;
    this.dirtySince = null;
    this.show({ text: this.base.body, status: 'saved', theirs: null, setAside: this.view.text });
  }

  dropSetAside(): void { this.show({ setAside: null }); }

  close(): void { this.callOff?.(); this.callOff = null; }
}

interface NodeText { body: string | null; version: number; metadata?: { content_hash?: string | null } }

export const bodyOf = (node: NodeText): BodyRead => ({ body: node.body ?? '', version: node.version, hash: node.metadata?.content_hash ?? null });

function ioFor(id: string): DraftIo {
  return {
    async read() { return bodyOf((await engine.run<NodeText>('get-node', { node_id: id, include_embeds: false })).data); },
    async write(text, base, session) {
      const { data } = await engine.run<{ version?: number }>('update-node', {
        node_id: id, set_body: text, expected_version: base.version, ...(base.hash ? { expected_content_hash: base.hash } : {}), edit_session_id: session, dry_run: false,
      });
      return { version: data.version ?? null };
    },
    now: () => Date.now(),
    later(work, ms) { const timer = setTimeout(work, ms); return () => clearTimeout(timer); },
  };
}

/** Drafts by note, kept past the page so an unsaved one is still there on the way back. */
const drafts = new Map<string, NoteDraft>();
/** Notes on screen. One can be back before the save made on leaving it is done. */
const shown = new Map<string, number>();

export function draftOf(id: string, first: BodyRead): NoteDraft {
  let draft = drafts.get(id);
  if (!draft) { draft = new NoteDraft(first, ioFor(id)); drafts.set(id, draft); }
  return draft;
}

/** A note is on screen, until the answer is called. Leaving saves what is unsaved, and lets go of a
 *  draft that is safely in the file unless the note is on screen again by then. */
export function showDraft(id: string): () => Promise<void> {
  shown.set(id, (shown.get(id) ?? 0) + 1);
  return async () => {
    const left = (shown.get(id) ?? 1) - 1;
    if (left > 0) shown.set(id, left); else shown.delete(id);
    const draft = drafts.get(id);
    if (!draft) return;
    await draft.flush();
    if (!shown.has(id) && !draft.unsaved && draft.snapshot().setAside === null && drafts.get(id) === draft) { draft.close(); drafts.delete(id); }
  };
}

/** Text that is in no file: what a note deleted elsewhere would take with it. */
export function unsavedText(id: string): string | null {
  const draft = drafts.get(id);
  return draft?.unsaved ? draft.snapshot().text : null;
}

/** A deleted or merged note's draft has nowhere to go. */
export function dropDraft(id: string): void { drafts.get(id)?.close(); drafts.delete(id); }

export const anyUnsaved = (): boolean => [...drafts.values()].some((draft) => draft.unsaved);

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (!anyUnsaved()) return;
    for (const draft of drafts.values()) void draft.flush();
    event.preventDefault();
  });
}
