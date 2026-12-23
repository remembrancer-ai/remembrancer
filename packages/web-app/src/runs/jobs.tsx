import type { ReactNode } from 'react';
import { counted, dayText } from '../lib/format.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Row } from '../ui/parts.js';

/** The Curator's paid runs over notes or memories of the owner's choosing. One runs at a time. */
export type JobName = 'extract-memories' | 'guess-memory-subjects' | 'fill-fields' | 'type-notes';

/** What a preview answers with: a count, and once a sample was asked for, the sample and an estimate. */
export interface JobPreview {
  notes?: number; memories?: number;
  scope_note?: string | null; sample_note?: string | null; invalid_values_note?: string | null; moves_note?: string | null; run_ceiling_note?: string;
  model: string; provider: string | null;
  sample: Array<Record<string, unknown>>; sample_asked: number; sample_cost_usd: number | null;
  estimated_cost_usd: number | null; estimated_total_usd?: number | null; estimated_minutes: number | null;
  next?: { arguments: { limit_usd: number } };
}

export interface JobRun {
  run_id: string; job: JobName; status: string; model: string; provider: string | null; notes?: number; memories?: number;
  spent_usd: number; limit_usd: number; detail: string | null; created_at: string; finished_at: string | null; undone_at: string | null;
  undoable_notes?: number; undoable_memories?: number; counts: Record<string, unknown>; fields?: string[];
}

interface Job {
  title: string;
  of: 'note' | 'memory';
  /** What the run does, before anyone pays for it. */
  what: string;
  sample: (row: Record<string, unknown>, index: number) => ReactNode;
  did: (counts: Record<string, unknown>) => string;
}

const n = (counts: Record<string, unknown>, name: string): number => (typeof counts[name] === 'number' ? counts[name] : 0);
const words = (parts: Array<string | false>): string => parts.filter(Boolean).join(', ');
const text = (value: unknown): string => (Array.isArray(value) ? value.map(text).join(', ') : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? dayText(value) : String(value ?? '')).replace(/\[\[|\]\]/g, '');
const note = (row: Record<string, unknown>): ReactNode => <Link className="wa-link" to={noteHref({ nodeId: String(row['id']) })}>{String(row['title'])}</Link>;

export const JOBS: Record<JobName, Job> = {
  'extract-memories': {
    title: 'Collect memories from notes', of: 'note',
    what: 'A model reads each note for facts worth keeping, as the nightly sweep does, and drops earlier facts the note no longer supports. A note is not read again until it changes.',
    sample: (row, i) => {
      const facts = row['facts'] as Array<{ content: string; subjects?: string[] }>;
      return <Row key={i} title={note(row)} note={facts.length === 0 ? 'Nothing worth keeping' : <ul className="wa-plain-list">{facts.map((fact) => <li key={fact.content}>{fact.content}{fact.subjects && fact.subjects.length > 0 && <span className="wa-faint"> · about {fact.subjects.join(', ')}</span>}</li>)}</ul>} />;
    },
    did: (c) => words([`${counted(n(c, 'created') + n(c, 'replaced'), 'memory', 'memories')} from ${counted(n(c, 'asked'), 'note')}`, n(c, 'retired') > 0 && `${n(c, 'retired')} no longer supported`, n(c, 'errors') > 0 && counted(n(c, 'errors'), 'error')]),
  },
  'guess-memory-subjects': {
    title: 'Name who memories are about', of: 'memory',
    what: 'A model names the people, companies and projects in each memory that has none. Names set another way stay as they are.',
    sample: (row, i) => {
      const subjects = row['subjects'] as Array<{ name: string; title: string | null; status: string }>;
      return <Row key={i} title={String(row['content'])} note={subjects.length === 0 ? 'Names no one' : `About ${subjects.map((subject) => (subject.status === 'linked' ? subject.title ?? subject.name : `${subject.name} (no note yet)`)).join(', ')}`} />;
    },
    did: (c) => words([`${counted(n(c, 'given'), 'memory', 'memories')} given a subject`, n(c, 'none') > 0 && `${n(c, 'none')} name no one`, n(c, 'errors') > 0 && counted(n(c, 'errors'), 'error')]),
  },
  'fill-fields': {
    title: 'Fill empty fields', of: 'note',
    what: 'A model reads each note and writes only what the note clearly says. A field that holds a value is left alone.',
    sample: (row, i) => {
      const set = Object.entries(row['set'] as Record<string, unknown>);
      const replaces = (row['replaces'] ?? {}) as Record<string, unknown>;
      return <Row key={i} title={note(row)} note={set.length === 0 ? 'The note doesn’t say' : set.map(([field, value]) => `${field}: ${field in replaces ? `${text(replaces[field])} → ` : ''}${text(value)}`).join(' · ')} />;
    },
    did: (c) => words([`${counted(n(c, 'fields_set'), 'value')} in ${counted(n(c, 'filled'), 'note')}`, n(c, 'fields_replaced') > 0 && `${n(c, 'fields_replaced')} replaced`, n(c, 'left_empty') > 0 && `${n(c, 'left_empty')} left empty`, n(c, 'errors') > 0 && counted(n(c, 'errors'), 'error')]),
  },
  'type-notes': {
    title: 'Give notes a type', of: 'note',
    what: 'A model reads each note without a type and picks one of your types, or none when nothing clearly fits. It moves nothing.',
    sample: (row, i) => <Row key={i} title={<>{note(row)} <span className="wa-dim">→ {row['type'] === null ? 'none' : String(row['type'])}</span></>} note={row['refused'] ? `Not possible: ${String(row['refused'])}` : String(row['reason'] ?? '')} />,
    did: (c) => {
      const kinds = Object.entries((c['by_type'] ?? {}) as Record<string, number>).map(([type, count]) => `${count} ${type}`).join(', ');
      return words([`${counted(n(c, 'typed'), 'note')} typed${kinds && ` (${kinds})`}`, n(c, 'left_untyped') > 0 && `${n(c, 'left_untyped')} left without`, n(c, 'errors') > 0 && counted(n(c, 'errors'), 'error')]);
    },
  },
};

export const inScope = (answer: { notes?: number; memories?: number }): number => answer.notes ?? answer.memories ?? 0;
export const undoable = (run: JobRun): number => run.undoable_notes ?? run.undoable_memories ?? 0;
export const isRunning = (run: Pick<JobRun, 'status'>): boolean => run.status === 'queued' || run.status === 'running';

/** How a run ended, in words. */
export function statusText(run: Pick<JobRun, 'status' | 'undone_at'>): string {
  if (run.undone_at) return 'Undone';
  switch (run.status) {
    case 'queued': return 'Waiting';
    case 'running': return 'Running';
    case 'completed': return 'Done';
    case 'interrupted': return 'Interrupted';
    case 'failed': return 'Failed';
    default: return 'Stopped';
  }
}
