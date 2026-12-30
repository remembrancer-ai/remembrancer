import { isTask, namedFields, type NoteTypes, type PreviewRef, type TaskChipSource, type TaskFacts, type ViewVocabulary } from '@vault/viz-ui';
import { refusedValues } from '@vault/client-core';
import { fieldLabel, sameFieldValue } from '@vault/client-core/fields';
import { retryUnreadSave } from '@vault/contract';
import { onDataChanged } from './data.js';
import { engine, ToolError } from './server.js';
import { sayTrouble, wrote } from './toasts.js';

/** What the chips' links are read with: the vault map's names and its time zone; and what no menu may
 *  change, a wiki page and the key types are kept under. */
export interface ChipVault { vocabulary: ViewVocabulary; timeZone: string | null; wikiType: string | null; typeKey: string }

/** An open menu: where, and the node it changes, as its chip showed it. */
export interface ChipMenuAt { x: number; y: number; id: string; title: string; seen: TaskFacts }

type Fields = Readonly<Record<string, unknown>>;
interface Row { id: string; title: string | null; types: string[]; fields?: Record<string, unknown>; version?: number; content_hash?: string | null }
/** What is known, and which of the reads sent it came with: an older one never replaces it. */
interface Known<T> { value: T; read: number }

/** The Engine takes this many links in one call. */
const PER_READ = 200;
/** Links drawn in the same moment are read together. */
const GATHER_MS = 20;
/** Changes made elsewhere (Obsidian, an AI client, the Curator) show within this. */
export const AGAIN_MS = 30_000;
/** Past this many links or nodes, what no chip has asked for in a while is dropped. */
const MOST_KEPT = 4_000;
const WHILE_ROUNDS = 5;
/** Calls after which a chip may show something old. */
const CHANGES_NODES = /^(update|create|delete|merge|rename|edit|undo|batch|materialize|classify|wiki)-/;
/** What a save of a node's text sends beside it. No chip shows a text, and one is saved every few seconds while it is typed. */
const WITH_TEXT = new Set(['node_id', 'set_body', 'append_body', 'edit_session_id', 'expected_version', 'expected_content_hash', 'dry_run']);
const onlyText = (tool: string, args: object): boolean => tool === 'update-node' && Object.keys(args).every((key) => WITH_TEXT.has(key));

const NO_VAULT: ChipVault = { vocabulary: { taskType: null } as ViewVocabulary, timeZone: null, wikiType: null, typeKey: 'types' };

const shown = (value: unknown): string => {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  const text = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  return text === '' ? 'empty' : `“${text.replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1')}”`;
};
const named = (field: string): string => fieldLabel({ name: field, label: null }).toLowerCase();
const sorted = (types: readonly string[]): string => JSON.stringify([...types].sort());

/**
 * The nodes the links on screen name, for the chips that draw them (#977). One for the whole app,
 * so a change to one moves every chip for it. A link to a task is a task chip, and one to a node of
 * any other type the vault defines has its type's icon, always.
 *
 * A text has only the links' own words, so the Engine says which node each names (`query-nodes`
 * with `links`). A link is asked about when a chip for it is drawn and only then: when something
 * may have changed, the chips draw again, and what is on screen is what is read again.
 *
 * A change goes through `update-node` with the version and content hash just read, as the
 * plugin's panes that show the Engine's data do (#840). What the node holds then is checked against
 * what its chip or its menu showed: a value changed since is left alone, and the owner is told.
 */
export class EngineChips implements TaskChipSource {
  private vault = NO_VAULT;
  private defined: NoteTypes = new Map();
  private n = 0;
  private readonly listeners = new Set<() => void>();
  /** Goes up when what is known may be old. */
  private round = 1;
  /** The round each link was last asked about in. A failed read is not repeated before the next one. */
  private asked = new Map<string, number>();
  private wanted = new Set<string>();
  /** The same for nodes asked for by id. */
  private askedNodes = new Map<string, number>();
  private wantedNodes = new Set<string>();
  /** The round a list last looked at each node in, read again or not. */
  private looked = new Map<string, number>();
  private gathering: ReturnType<typeof setTimeout> | undefined;
  /** Counts reads and writes in the order they were made. */
  private clock = 0;
  /** Reads up to this one were of another vault map, or another sign-in. */
  private since = 0;
  private links = new Map<string, Known<string | null>>();
  /** By id; null for one that is not there. */
  private nodes = new Map<string, Known<Row | null>>();
  /** Changes on their way, by node, shown at once. */
  private edits = new Map<string, Fields[]>();
  /** The last write to each node: the next waits for it. */
  private writing = new Map<string, Promise<void>>();
  private menuAt: ChipMenuAt | null = null;

  readonly version = (): number => this.n;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  vocabulary(): ViewVocabulary { return this.vault.vocabulary; }
  timeZone(): string | null { return this.vault.timeZone; }
  details(): boolean { return true; }
  types(): NoteTypes { return this.defined; }
  /** What a menu may not change by. */
  fixed(): Pick<ChipVault, 'wikiType' | 'typeKey'> { return this.vault; }
  menuButton(): boolean { return true; }

  private changed(): void {
    this.n++;
    for (const listener of [...this.listeners]) listener();
  }

  /** The names to read by. Other names read other fields, so what was read by the old ones goes. */
  use(vault: ChipVault): void {
    this.forget();
    this.vault = vault;
    this.changed();
  }

  /** The types the vault defines, for the icons. */
  useTypes(types: NoteTypes): void {
    this.defined = types;
    this.changed();
  }

  /** For the sign-out, too: nothing of what was read stays. */
  forget(): void {
    clearTimeout(this.gathering);
    this.gathering = undefined;
    this.clock++;
    this.asked = new Map(); this.wanted = new Set(); this.askedNodes = new Map(); this.wantedNodes = new Set(); this.looked = new Map(); this.links = new Map(); this.nodes = new Map();
    this.since = this.clock;
    this.menuAt = null;
  }
  /** Something in the vault may have changed: what is on screen is read again. */
  stale(): void {
    if (this.links.size + this.nodes.size > MOST_KEPT) this.tidy();
    this.round++;
    this.changed();
  }

  /** Drops what no chip has asked for in a while. */
  private tidy(): void {
    const old = (round: number | undefined): boolean => (round ?? 0) < this.round - WHILE_ROUNDS;
    for (const link of [...this.links.keys()]) if (old(this.asked.get(link))) { this.links.delete(link); this.asked.delete(link); }
    const kept = new Set([...this.links.values()].map(({ value }) => value));
    for (const id of [...this.nodes.keys()]) if (!kept.has(id) && !this.edits.has(id) && old(this.looked.get(id))) { this.nodes.delete(id); this.askedNodes.delete(id); this.looked.delete(id); }
  }

  /** Keeps the chips current while the app is open; gives what stops it. */
  follow(): () => void {
    const seen = (): void => { if (document.visibilityState === 'visible' && this.listeners.size > 0) this.stale(); };
    const answered = (tool: string, args: object): void => { if (CHANGES_NODES.test(tool) && !onlyText(tool, args)) this.stale(); };
    const timer = setInterval(seen, AGAIN_MS);
    document.addEventListener('visibilitychange', seen);
    engine.answered.add(answered);
    const stop = onDataChanged(() => this.stale());
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', seen);
      engine.answered.delete(answered);
      stop();
    };
  }

  facts(link: string): TaskFacts | null {
    this.want(link);
    const id = this.links.get(link)?.value;
    return id ? this.held(id) : null;
  }

  private held(id: string): TaskFacts | null {
    const row = this.nodes.get(id)?.value;
    if (!row) return null;
    const edits = this.edits.get(row.id) ?? [];
    return { types: row.types, fields: Object.assign({}, row.fields, ...edits) as Fields };
  }

  /**
   * A node by its id, for a list that knows its nodes: null when there is none, undefined until it was
   * read. It is read again with each round only when `fresh`, for the rows on screen: a list can hold a
   * thousand more.
   */
  node(id: string, fresh: boolean): { title: string | null; facts: TaskFacts } | null | undefined {
    this.looked.set(id, this.round);
    const known = this.nodes.get(id);
    if (fresh || !known) this.wantNode(id);
    const facts = this.held(id);
    return !known ? undefined : facts && { title: known.value!.title, facts };
  }

  /** The chips' source where the chip of `link` is the node `id`, whatever else has that name. */
  of(id: string, link: string): TaskChipSource {
    return {
      version: this.version, subscribe: this.subscribe,
      vocabulary: () => this.vocabulary(), timeZone: () => this.timeZone(), details: () => true, types: () => this.defined, menuButton: () => true,
      facts: (other) => (other === link ? this.node(id, true)?.facts ?? null : this.facts(other)),
      setFields: (_link, _sourcePath, fields, seen) => this.change(id, fields, seen),
      openMenu: (at, _link, _sourcePath, seen) => this.showMenu(at, id, link, seen),
    };
  }

  /** The node a link opens, when a chip has read it: the one ticked and the one opened are the same
   *  even where two nodes share a name. */
  opens(ref: PreviewRef): PreviewRef {
    const id = 'title' in ref ? this.links.get(ref.title)?.value : null;
    return id ? { nodeId: id } : ref;
  }

  /** Nothing is a chip in a vault with no types. */
  private get idle(): boolean { return this.vault.vocabulary.taskType === null && this.defined.size === 0; }

  private want(link: string): void {
    if (this.idle || link.trim() === '' || this.asked.get(link) === this.round) return;
    this.asked.set(link, this.round);
    this.wanted.add(link);
    this.gather();
  }

  private wantNode(id: string): void {
    if (this.idle || this.askedNodes.get(id) === this.round) return;
    this.askedNodes.set(id, this.round);
    this.wantedNodes.add(id);
    this.gather();
  }

  private gather(): void {
    this.gathering ??= setTimeout(() => { this.gathering = undefined; void this.read(); }, GATHER_MS);
  }

  private async read(): Promise<void> {
    const inParts = (all: Set<string>): string[][] => {
      const keys = [...all];
      all.clear();
      return Array.from({ length: Math.ceil(keys.length / PER_READ) }, (_, i) => keys.slice(i * PER_READ, (i + 1) * PER_READ));
    };
    const parts = [...inParts(this.wanted).map((links) => ({ links, node_ids: undefined })), ...inParts(this.wantedNodes).map((ids) => ({ node_ids: ids, links: undefined }))];
    const v = this.vault.vocabulary;
    const fields = [...new Set(namedFields(v.taskStatusField, v.priorityField, v.dueField, v.scheduledField, v.taskBlockedByField, v.taskCompletedField, v.projectStatusField, v.dateField))];
    await Promise.all(parts.map(async (part) => {
      const read = ++this.clock;
      try {
        const { data } = await engine.run<{ nodes: Row[]; link_targets?: Array<{ link: string; node_id: string | null }> }>('query-nodes', {
          ...part, select: ['id', 'title', 'types'], ...(fields.length > 0 ? { include_fields: fields } : {}), limit: PER_READ,
        });
        if (read > this.since) this.took(read, data.nodes, data.link_targets ?? [], part.node_ids ?? []);
      } catch { /* The links stay links, and are asked about again with the next round. */ }
    }));
  }

  private took(read: number, rows: Row[], targets: Array<{ link: string; node_id: string | null }>, asked: string[]): void {
    let news = false;
    const keep = <T>(all: Map<string, Known<T>>, key: string, value: T): void => {
      const known = all.get(key);
      if (known && known.read > read) return;
      if (!known || JSON.stringify(known.value) !== JSON.stringify(value)) news = true;
      all.set(key, { value, read });
    };
    for (const row of rows) keep<Row | null>(this.nodes, row.id, row);
    const there = new Set(rows.map((row) => row.id));
    for (const id of asked) if (!there.has(id)) keep<Row | null>(this.nodes, id, null);
    for (const { link, node_id } of targets) keep(this.links, link, node_id);
    if (news) this.changed();
  }

  async setFields(link: string, _sourcePath: string | undefined, fields: Record<string, string | null>, seen: TaskFacts): Promise<void> {
    const id = this.links.get(link)?.value;
    if (id) await this.change(id, fields, seen);
  }

  /** Changes fields of a node, shown at once and put back when the Engine doesn't take it. Never rejects. */
  async change(id: string, fields: Fields, seen: TaskFacts): Promise<void> {
    const title = this.nodes.get(id)?.value?.title ?? 'This node';
    this.edits.set(id, [...this.edits.get(id) ?? [], fields]);
    this.changed();
    const turn = (this.writing.get(id) ?? Promise.resolve()).then(() => this.write(id, title, fields, seen));
    this.writing.set(id, turn.then(() => {}, () => {}));
    let done: string | null | undefined;
    let trouble: unknown;
    try { done = await turn; } catch (error) { trouble = error; }
    const left = (this.edits.get(id) ?? []).filter((edit) => edit !== fields);
    if (left.length > 0) this.edits.set(id, left); else { this.edits.delete(id); this.writing.delete(id); }
    this.stale();
    if (trouble !== undefined) sayTrouble(trouble instanceof ToolError ? `Couldn’t change “${title}”: ${refusedValues(trouble.details) || trouble.message}` : trouble);
    else if (done !== undefined) wrote(Object.entries(fields).map(([field, value]) => `“${title}”: ${named(field)} is now ${shown(value)}.`).join(' '), done);
  }

  /** Gives the operation, to undo it by; undefined when the task held it all already. */
  private async write(id: string, title: string, fields: Fields, seen: TaskFacts): Promise<string | null | undefined> {
    const once = async (): Promise<string | null | undefined> => {
      const { data } = await engine.run<{ nodes: Row[] }>('query-nodes', { node_ids: [id], select: ['id', 'title', 'version', 'types', 'content_hash'], include_fields: Object.keys(fields), limit: 1 });
      const now = data.nodes[0];
      if (!now) throw new Error(`“${title}” is not there any more.`);
      // A task stays one whatever else it is. Of any other node the menu's fields were those of its types then.
      const v = this.vault.vocabulary;
      if (isTask(seen, v) ? !isTask({ types: now.types, fields: {} }, v) : sorted(now.types) !== sorted(seen.types)) {
        throw new Error(isTask(seen, v) ? `“${title}” is not a task any more. Nothing was changed.` : `“${title}” has another type now. Nothing was changed.`);
      }
      for (const [field, value] of Object.entries(fields)) {
        const held = now.fields?.[field];
        if (!sameFieldValue(held, seen.fields[field]) && !sameFieldValue(held, value)) throw new Error(`“${title}” changed elsewhere: ${named(field)} is ${shown(held)} now. Nothing was changed.`);
      }
      const sent = Object.entries(fields).every(([field, value]) => sameFieldValue(now.fields?.[field], value)) ? undefined
        : (await engine.run<{ operation_id?: string }>('update-node', {
          node_id: id, set_fields: fields, dry_run: false, expected_version: now.version,
          ...(now.content_hash ? { expected_content_hash: now.content_hash } : {}),
        })).data.operation_id ?? null;
      // Held until it is read again, and not replaced by a read sent before this.
      const known = this.nodes.get(id);
      if (known?.value) this.nodes.set(id, { value: { ...known.value, fields: { ...known.value.fields, ...fields } }, read: ++this.clock });
      return sent;
    };
    const current = (): Promise<string | null | undefined> => retryUnreadSave(once);
    // Saved elsewhere between the read and the write: read again, and check again.
    return current().catch((error: unknown) => { if (error instanceof ToolError && error.code === 'STALE_NODE') return current(); throw error; });
  }

  readonly menu = (): ChipMenuAt | null => this.menuAt;

  openMenu(at: { x: number; y: number }, link: string, _sourcePath: string | undefined, seen: TaskFacts): void {
    const id = this.links.get(link)?.value;
    if (id) this.showMenu(at, id, link, seen);
  }

  private showMenu(at: { x: number; y: number }, id: string, link: string, seen: TaskFacts): void {
    this.menuAt = { ...at, id, title: this.nodes.get(id)?.value?.title ?? link, seen };
    this.changed();
  }

  closeMenu(): void {
    if (this.menuAt === null) return;
    this.menuAt = null;
    this.changed();
  }
}

export const chips = new EngineChips();
