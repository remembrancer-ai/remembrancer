import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { ago, bytes, count, counted, timeText } from '../lib/format.js';
import { curator, engine } from '../lib/server.js';
import type { CuratorStatus, DoctorReport, Fallback, VaultStats } from '../lib/types.js';
import { useVault } from '../lib/vault.js';
import { Button, Loading, Pair, Pill, Quiet, Row, Section, Trouble } from '../ui/parts.js';

type Stats = VaultStats & { archived_sources?: number; archived_bytes?: number };
type Doctor = DoctorReport & { size: DoctorReport['size'] & { free_bytes?: number } };

const MEDIA: Record<string, string> = { audio: 'Recordings', image: 'Pictures', pdf: 'Scanned PDFs', office: 'Office files' };

/** "embedding_meta_dangling_node" as words. */
const checkName = (name: string): string => { const text = name.replaceAll('_', ' '); return text.charAt(0).toUpperCase() + text.slice(1); };

/** Whether the pieces work: the watcher, the readers of files, the database, and what quietly fell back. */
export function Health() {
  const { session } = useVault();
  const stats = useTool<Stats>(engine, 'vault-stats');
  const status = useTool<CuratorStatus>(curator, 'curator-status', session.curator ? {} : null);
  const usage = useTool<{ fallbacks?: Fallback[] }>(engine, 'usage-report', session.curator ? null : { limit: 1 });
  // The checks read the whole database, so they run when asked.
  const [asked, setAsked] = useState<{ full?: true } | null>(null);
  const [full, setFull] = useState(false);
  const doctor = useTool<Doctor>(engine, 'vault-doctor', asked, { quiet: true });
  const check = (): void => { if (asked !== null && (asked.full ?? false) === full) doctor.reload(); else setAsked(full ? { full: true } : {}); };
  const fallbacks = [...(status.data?.fallbacks.groups ?? usage.data?.fallbacks ?? [])].sort((a, b) => Number(b.attention === true) - Number(a.attention === true));
  // An empty list is good news only once it has been read.
  const known = session.curator ? status : usage;
  const failed = (doctor.data?.invariants ?? []).filter((check) => !check.ok);
  const extractors = stats.data?.extractors;
  return (
    <div className="wa-stack">
      {stats.error && <Trouble retry={stats.reload}>{stats.error}</Trouble>}
      <section className="wa-card"><header className="wa-card-head"><h2>Files</h2></header>
        {!stats.data ? <Loading /> : <dl className="wa-pairs">
          <Pair name="File watcher">{stats.data.watcher.last_event_at ? `Last read a change ${ago(stats.data.watcher.last_event_at)}` : 'No change read yet'}</Pair>
          <Pair name="Notes">{count(stats.data.node_count)}</Pair>
          {stats.data.search_index && <Pair name="Search by meaning">{stats.data.search_index.pending > 0 ? `Reading ${count(stats.data.search_index.pending)} more` : stats.data.search_index.nodes_unindexed > 0 ? `${count(stats.data.search_index.nodes_unindexed)} not read yet` : 'Every note is read'}</Pair>}
          <Pair name="Recordings">{counted(stats.data.retained_transcripts, 'transcript')} kept{(stats.data.archived_sources ?? 0) > 0 && `, ${counted(stats.data.archived_sources!, 'recording')} archived (${bytes(stats.data.archived_bytes)})`}</Pair>
        </dl>}
        {(extractors?.unavailable.length ?? 0) > 0 && <Section title="Kinds of file that can’t be read">{extractors!.unavailable.map((reader) => <Row key={reader.id} title={`${MEDIA[reader.mediaType ?? ''] ?? reader.mediaType ?? reader.id}${reader.extensions ? ` (${reader.extensions.join(', ')})` : ''}`} note={reader.missingKey ? `The Engine needs ${reader.missingKey}` : reader.reason} />)}</Section>}
        {(extractors?.disabled?.length ?? 0) > 0 && <Quiet>Recordings, pictures and scanned PDFs aren’t read: that is turned off under Settings, Files and backups.</Quiet>}
      </section>
      <section className="wa-card"><header className="wa-card-head"><h2>Database</h2><label className="wa-check"><input type="checkbox" checked={full} onChange={(event) => setFull(event.target.checked)} /><span>Every page of it (slower)</span></label><Button look="outline" disabled={doctor.busy} onClick={check}>{doctor.busy ? 'Checking…' : 'Run checks'}</Button></header>
        {doctor.error && <Trouble retry={doctor.reload}>{doctor.error}</Trouble>}
        {!doctor.data ? <Quiet>{doctor.busy ? 'Reading the whole database…' : `${stats.data ? `${bytes(stats.data.db_bytes)}. ` : ''}The checks read all of it, so they run when you ask.`}</Quiet> : <>
          <dl className="wa-pairs">
            <Pair name="File"><Pill tone={doctor.data.integrity.ok ? 'done' : 'blocked'}>{doctor.data.integrity.ok ? 'Sound' : 'Damaged'}</Pill>{!doctor.data.integrity.ok && ` ${doctor.data.integrity.messages.slice(0, 3).join('; ')}`}</Pair>
            <Pair name="Size">{bytes(doctor.data.size.db_bytes)}{(doctor.data.size.free_bytes ?? 0) > 0 && <span className="wa-dim"> · {bytes(doctor.data.size.free_bytes)} of it free</span>}</Pair>
            <Pair name="Last backup">{doctor.data.backup.last_backup_at ? `${timeText(doctor.data.backup.last_backup_at)}${doctor.data.backup.last_backup_ok ? '' : ', which failed'} · ${counted(doctor.data.backup.backup_count, 'backup')} kept` : 'None yet'}</Pair>
          </dl>
          <Section title={failed.length === 0 ? `All ${count(doctor.data.invariants.length)} checks passed` : `${counted(failed.length, 'check')} to look at`}>{failed.map((check) => <Row key={check.name} icon="alert" title={`${checkName(check.name)}: ${count(check.count)}`} note={check.detail} />)}</Section>
        </>}
      </section>
      <section className="wa-card"><Section title="What quietly fell back this week">
        {!known.data ? known.error ? <Trouble retry={known.reload}>{known.error}</Trouble> : <Loading /> : fallbacks.length === 0 ? <Quiet>Nothing. When a service fails and another way is used instead, it is said here.</Quiet> : fallbacks.map((entry, i) => <Row key={i} {...(entry.attention ? { icon: 'alert' as const } : {})} title={entry.line ?? entry.message ?? ''} note={entry.attention ? 'This will not fix itself.' : entry.last_at && `last ${ago(entry.last_at)}`} />)}
      </Section></section>
    </div>
  );
}
