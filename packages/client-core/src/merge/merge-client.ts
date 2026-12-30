import { unwrapEnvelope, type CallFn, type Envelope } from '../envelope.js';
import type { EngineConnection } from '../mcp-connection.js';
import { refusedValues } from '../refused-values.js';

/**
 * "Merge this note into…" (#883), over Engine: `merge-nodes` previews and merges, and
 * `undo-operations` takes it back. The same tools an AI caller has. Nothing here writes a file.
 */

/** One of the two notes, as the host has it. */
export interface MergeNote {
  title: string;
  /** Its id in Engine. Refuses while the host shows text Engine does not hold: it would be lost. */
  id(call: CallFn): Promise<string>;
}

export interface MergeRef { id: string; title: string; path: string }

export interface MergeConflict {
  field: string;
  kept: unknown;
  gone: unknown;
  /** The leaving note's value as it is sent when chosen: with its links, so they stay links. */
  take: unknown;
}

export interface MergePreview {
  conflicts: MergeConflict[];
  /** Fields the kept note gains, or whose list grows. */
  gains: string[];
  types: string[];
  /** The leaving note's title becomes another name of the kept note. */
  alias: boolean;
  text: 'added' | 'same' | 'none';
  /** Lines added, when the kept note holds the rest already. */
  newLines?: number;
  links: { notes: number; examples: MergeRef[]; left: Array<{ path: string; field: string }> };
  wiki: { removed: Array<MergeRef & { pinned: boolean; own_text: boolean }>; moved: MergeRef[]; links_left: number };
  moved: { memories: number; board_links: number; conversation_links: number; transcripts: number };
}

export interface MergeDone {
  operationId: string;
  notes: number;
  /** What Engine says needs attention, in its words. */
  warnings: string[];
}

/** Something changed between the preview and the merge: what was confirmed is not what would happen. */
export class NotesChanged extends Error {
  constructor() { super('Something changed since this was checked. Here is what would happen now.'); }
}

/** The merge was sent and no answer came back. */
export class MergeUnsure extends Error {}

export interface MergeUndo {
  undone: boolean;
  /** Notes changed since the merge: left as they are by an undo, or what stopped one. */
  changed: string[];
}

export interface MergeApi {
  preview(): Promise<MergePreview>;
  /** Merge, with the leaving note's value for each of these fields. */
  merge(take: readonly string[]): Promise<MergeDone>;
  /**
   * Undo the merge. A note changed since is left as it is now, and Engine undoes an operation only
   * once, so unless `rest` says that is accepted, such notes stop it and nothing is undone.
   */
  undo(operationId: string, rest?: boolean): Promise<MergeUndo>;
  close(): Promise<void>;
}

/** `merge-nodes`'s answer, the parts used here. */
interface MergeData {
  operation_id?: string;
  fields: {
    carried: Array<{ field: string }>;
    combined: Array<{ field: string }>;
    conflicts: Array<{ field: string; kept: unknown; others: Array<{ value: unknown; written?: unknown }> }>;
  };
  types_added: string[];
  aliases_added: string[];
  /** `added` is missing on an Engine from before #985, which added every text whole. */
  body: { joined: string[]; added?: Array<{ lines: number; whole: boolean }>; same_text: string[] };
  links: { notes: number; examples: MergeRef[]; fields_left_alone: Array<{ path: string; field: string }> };
  /** Missing on an Engine from before #884, which left a note with two wikis after a merge. */
  wiki?: MergePreview['wiki'];
  moved: MergePreview['moved'];
}

/** What Engine would do, and to which notes. */
interface Checked { ids: { keep: string; merge: string[] }; preview: MergePreview }

/** Engine's refusal as a sentence: the values it refused, when it names them. */
function refusal(env: Envelope<unknown>): Error {
  return new Error([env.error?.message ?? 'Engine refused the merge.', refusedValues(env.error?.details)].filter(Boolean).join(' '));
}

export function mergeClient(input: { gone: MergeNote; kept: MergeNote; connect(): Promise<Pick<EngineConnection, 'call' | 'close'>> }): MergeApi {
  const { gone, kept } = input;
  let conn: Promise<Pick<EngineConnection, 'call' | 'close'>> | null = null;
  const call: CallFn = async request => {
    conn ??= input.connect();
    try {
      return await (await conn).call(request);
    } catch (error) {
      // The next try connects again.
      conn = null;
      throw error;
    }
  };

  const check = async (): Promise<Checked> => {
    const ids = { merge: [await gone.id(call)], keep: await kept.id(call) };
    const env = unwrapEnvelope<MergeData>(await call({ name: 'merge-nodes', arguments: { ...ids, dry_run: true } }));
    if (!env.ok || !env.data) throw refusal(env);
    const { fields, body, links, wiki, moved, types_added, aliases_added } = env.data;
    if (wiki === undefined) throw new Error('This Engine is older than the plugin and can leave a merged node with two wikis. Update Engine, then merge.');
    return { ids, preview: {
      conflicts: fields.conflicts.map(({ field, kept: mine, others: [other] }) => ({ field, kept: mine, gone: other?.value, take: other?.written ?? other?.value })),
      gains: [...new Set([...fields.carried, ...fields.combined].map(entry => entry.field))],
      types: types_added,
      alias: aliases_added.length > 0,
      text: body.joined.length > 0 ? 'added' : body.same_text.length > 0 ? 'same' : 'none',
      ...(body.added?.[0]?.whole === false ? { newLines: body.added[0].lines } : {}),
      links: { notes: links.notes, examples: links.examples, left: links.fields_left_alone },
      wiki, moved,
    } };
  };

  let shown: Checked | null = null;

  return {
    async preview() {
      shown = await check();
      return shown.preview;
    },

    async merge(take) {
      // Engine works out the merge again when it runs it. What was confirmed covers only what was
      // shown: a wiki page that has text of its own by now, say, would be deleted without a word.
      const now = await check();
      if (shown === null || JSON.stringify(now) !== JSON.stringify(shown)) throw new NotesChanged();
      const chosen = now.preview.conflicts.filter(conflict => take.includes(conflict.field));
      let result: Awaited<ReturnType<CallFn>>;
      try {
        result = await call({ name: 'merge-nodes', arguments: {
          ...now.ids, dry_run: false,
          ...(chosen.length === 0 ? {} : { set_fields: Object.fromEntries(chosen.map(conflict => [conflict.field, conflict.take])) }),
        } });
      } catch {
        throw new MergeUnsure();
      }
      const env = unwrapEnvelope<MergeData>(result);
      if (!env.ok || typeof env.data?.operation_id !== 'string') throw refusal(env);
      return {
        operationId: env.data.operation_id,
        notes: env.data.links.notes,
        // The conflicts were settled in the dialog.
        warnings: ((env.warnings ?? []) as Array<{ code: string; message: string }>)
          .flatMap(warning => (warning.code === 'MERGE_CONFLICT' ? [] : [warning.message])),
      };
    },

    async undo(operationId, rest = false) {
      const run = async (dryRun: boolean): Promise<string[]> => {
        const env = unwrapEnvelope<{ conflicts?: Array<{ file_path: string }> }>(
          await call({ name: 'undo-operations', arguments: { operation_ids: [operationId], dry_run: dryRun } }));
        if (!env.ok) throw new Error(env.error?.message ?? 'Engine refused the undo.');
        return (env.data?.conflicts ?? []).map(conflict => conflict.file_path);
      };
      const changed = rest ? [] : await run(true);
      // A note can change between the check and the undo, so the undo's own answer is what counts.
      return changed.length > 0 ? { undone: false, changed } : { undone: true, changed: await run(false) };
    },

    async close() {
      const open = conn;
      conn = null;
      await (await open?.catch(() => null))?.close().catch(() => {});
    },
  };
}
