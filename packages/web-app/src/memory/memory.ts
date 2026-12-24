import { useMemo } from 'react';
import { entityKinds } from '@vault/settings-registry';
import { factDay } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { useVault } from '../lib/vault.js';
import type { Tone } from '../ui/parts.js';

export interface Subject { name: string; node_id: string | null; title: string | null; status: 'linked' | 'unmatched' | 'ambiguous' | string; set_by: string }

export interface Memory {
  id: number; source: string; content: string; category: string | null; metadata: Record<string, unknown> | null;
  created_at: string; updated_at: string; expired_at: string | null; valid_at: string | null; invalid_at: string | null;
  superseded_by: number | null; evidence_kind: string; evidence_node_id: string | null; evidence_ref: string | null;
  expire_reason: string | null; changed_by: string | null; subjects?: Subject[]; distance?: number;
  /** Shown to every chat, whatever is asked. */
  always_show?: true;
  /** What the owner themselves said about it, which nothing but their next word changes. */
  owner_word?: { at: string; act: string; via: string; words?: string };
  /** What only they can settle: a newer source disagrees with their word, or the nightly check could not tell. `ask` is the question, when one was worded. */
  open_question?: { since: string; says: string; memory_id?: number; node_id?: string; ask?: string };
}

export interface MemoryChange { changed_at: string; change: 'reactivated' | 'edited' | 'ended' | 'owner' | 'checked'; reason: string | null; previous: Record<string, unknown> }
/** One place a memory was drawn from; the first is the one it rests on. An Engine from before them gives none. */
export interface MemorySource { kind: string; node_id: string | null; title: string | null; ref: string | null; quote: string | null; said_by: string | null }
export interface FullMemory extends Memory { lineage: Memory[]; history: MemoryChange[]; sources?: MemorySource[] }

export const CATEGORIES = ['fact', 'preference', 'rule', 'action', 'request', 'correction', 'note'] as const;

/** Where a fact stands: it holds, it held until a day, a later one took its place, or it was put away. */
export function standing(memory: Pick<Memory, 'expired_at' | 'invalid_at' | 'superseded_by' | 'expire_reason'>, now = Date.now()): { text: string; tone: Tone } {
  if (memory.expired_at) return memory.superseded_by !== null || memory.expire_reason === 'superseded-by-update' ? { text: 'Replaced', tone: 'todo' } : { text: 'Retired', tone: 'todo' };
  if (memory.invalid_at) return Date.parse(memory.invalid_at) > now ? { text: `True until ${factDay(memory.invalid_at)}`, tone: 'progress' } : { text: `Was true until ${factDay(memory.invalid_at)}`, tone: 'todo' };
  return { text: 'Current', tone: 'done' };
}

/** What sets a memory apart in a list. Most are simply current, and a label on each of them would say nothing. */
export function marks(memory: Memory, now = Date.now()): Array<{ text: string; tone?: Tone }> {
  const state = standing(memory, now);
  return [
    ...(memory.open_question && !memory.expired_at ? [{ text: 'Needs your answer', tone: 'progress' as const }] : []),
    ...(memory.always_show ? [{ text: 'Always shown' }] : []),
    ...(memory.expired_at || memory.invalid_at ? [{ text: state.text }] : []),
  ];
}

const REASONS: Record<string, string> = {
  contradicted: 'a later memory said otherwise', 'evidence-changed': 'its node no longer says it', 'source-deleted': 'its node was deleted',
  deleted: 'deleted', 'superseded-by-update': 'reworded or restated',
  'not-in-its-source': 'its source does not say it', 'check-undone': 'the check that made it was undone',
};
export const reasonText = (reason: string | null): string => (reason === null ? '' : REASONS[reason] ?? (reason.startsWith('duplicate-of:') ? 'it repeated another memory' : reason.startsWith('ruled-out:') ? 'you said it isn’t true' : reason));

const SOURCES: Record<string, string> = { owner: 'You', chat: 'Chat', curator: 'Curator', claude: 'Claude' };
export const sourceText = (source: string): string => SOURCES[source] ?? source;

/** Its subjects as update-memory takes them: the note itself where one is known, else the name. */
export const subjectArgs = (subjects: readonly Subject[]): string[] => subjects.map((subject) => subject.node_id ?? subject.name);

/** What a memory written here is drawn from: the owner, not a note or a conversation. */
export const FROM_APP = { kind: 'conversation', ref: 'web-app' } as const;

/** The kinds of note a memory can be about: people, companies and projects, unless the vault map says otherwise. */
export function useSubjectKinds(): readonly string[] {
  const { map: { vault } } = useVault();
  return useMemo(() => entityKinds(vault), [vault]);
}

const ACTS: Record<string, string> = { stated: 'You said it', corrected: 'You corrected it', confirmed: 'You confirmed it', brought_back: 'You brought it back', ended: 'You said it is no longer true', retired: 'You said it was never right' };
export const wordText = (word: NonNullable<Memory['owner_word']>): string => `${ACTS[word.act] ?? 'You said it'} on ${factDay(word.at)}${word.words ? `: “${word.words}”` : ''}`;

export const update = (id: number, change: object) => engine.run<Memory>('update-memory', { id, ...change });
export const expire = (id: number, change: object) => engine.run<Memory>('expire-memory', { id, ...change });
