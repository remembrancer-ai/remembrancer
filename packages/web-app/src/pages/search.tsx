import { Fragment, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { withoutLinkBrackets } from '@vault/chat-ui/markdown';
import { useAction, useTool } from '../lib/data.js';
import { ago, bytes, count, counted, dayText } from '../lib/format.js';
import { go, href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import type { NodeRow, VaultStats } from '../lib/types.js';
import { noteHref, openNote, useVault } from '../lib/vault.js';
import { Extracted } from '../note/attachment.js';
import { createNamed } from '../note/create.js';
import { useTypes } from '../note/types.js';
import { Icon, type Glyph } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { Head } from '../ui/head.js';
import { Button, ButtonLink, Chip, Dialog, Loading, Pill, Quiet, Row, Shown, Tabs, Trouble } from '../ui/parts.js';

type Mode = 'hybrid' | 'semantic' | 'fts';
const MODES = [{ id: 'hybrid', label: 'Both' }, { id: 'semantic', label: 'Meaning' }, { id: 'fts', label: 'Text' }] as const;
type Where = 'notes' | 'files' | 'web';
const WHERE = [{ id: 'notes', label: 'Nodes', icon: 'file' }, { id: 'files', label: 'Files and transcripts', icon: 'mic' }, { id: 'web', label: 'The web', icon: 'globe' }] as const;

/** A snippet with the words that matched marked, from the Engine's `<mark>` tags. Its links read as in a note, and anything else in it stays text. */
export function marked(snippet: string): ReactNode {
  return withoutLinkBrackets(snippet).split(/(<mark>.*?<\/mark>)/s).map((part, i) => {
    const hit = /^<mark>(.*)<\/mark>$/s.exec(part);
    return hit ? <mark key={i}>{hit[1]}</mark> : <Fragment key={i}>{part}</Fragment>;
  });
}

interface Hit extends NodeRow { matched_embed?: string }

const matchedBy = (hit: Hit): string => {
  const text = hit.match_sources?.includes('fts');
  const meaning = hit.match_sources?.includes('semantic');
  return text && meaning ? 'text and meaning' : meaning ? 'meaning' : 'text';
};

const PAGE = 15;

function Notes({ query, mode, types }: { query: string; mode: Mode; types: string[] }) {
  const { map } = useVault();
  const [limit, setLimit] = useState(PAGE);
  const [file, setFile] = useState<string | null>(null);
  // The settings notes document every setting, so nearly any word finds one.
  const args = { query, search_mode: mode, without_path_prefix: `${map.settingsDir}/`, ...(types.length > 0 ? { types } : {}) };
  const read = useTool<{ nodes: Hit[]; total: number }>(engine, 'query-nodes', query ? { ...args, limit } : null);
  if (!query) return <Quiet>Search by words or by meaning. This includes the text of PDFs, Office files, images and recordings in your notes.</Quiet>;
  return (
    <>
      {read.warnings.filter((warning) => warning.code === 'FTS_QUERY_INVALID').map((warning) => <div key={warning.code} className="wa-strip"><Icon name="alert" size={14} />{warning.message}</div>)}
      <Shown read={read} empty={(data) => data.nodes.length === 0 && `Nothing found for “${query}”.`}>{(data) => (
        <>
          {data.nodes.map((hit) => (
            <div key={hit.id} className="wa-hit">
              <div className="wa-hit-head"><Link className="wa-link" to={noteHref({ nodeId: hit.id })}>{hit.title ?? hit.file_path}</Link>{hit.types.map((type) => <Pill key={type}>{type}</Pill>)}</div>
              {hit.snippet && <p>{marked(hit.snippet)}</p>}
              <p className="wa-note">Matched by {matchedBy(hit)}{hit.matched_embed && <> in <button type="button" className="wa-link" onClick={() => setFile(hit.matched_embed!)}>{hit.matched_embed}</button></>} · edited {ago(Number(hit.file_mtime))} · {hit.file_path}</p>
            </div>
          ))}
          <div className="wa-actions is-start wa-hits-foot">
            {data.nodes.length >= limit && limit < 200 && <Button look="outline" disabled={read.busy} onClick={() => setLimit(Math.min(200, limit + PAGE * 2))}>{read.busy ? 'Reading…' : 'Show more'}</Button>}
            <ButtonLink icon="table" to={href('explore', { view: JSON.stringify({ kind: 'table', title: '', query: { ...args, limit: 50 }, display_fields: [] }) })}>Open as a table in Explore</ButtonLink>
          </div>
        </>
      )}</Shown>
      {file !== null && <Extracted name={file} onClose={() => setFile(null)} />}
    </>
  );
}

interface Transcript {
  embed_ref: string; vault_path: string | null; media_type: string; source_deleted: boolean;
  captured_at: string | number; materialized_node_id: string | null; text_length: number;
}
const MEDIA: Record<string, { label: string; icon: Glyph }> = {
  audio: { label: 'Recording', icon: 'mic' }, image: { label: 'Image', icon: 'eye' }, pdf: { label: 'PDF', icon: 'file' }, office: { label: 'Office file', icon: 'file' },
};

interface SweepItem { vault_path: string; bytes: number }
interface SweepPreview { matched: number; would_archive: SweepItem[]; skipped: Array<{ vault_path?: string; reason?: string }>; would_reclaim_bytes: number }

/** Moves old recordings out of the vault once their transcripts are kept as notes. */
function ArchiveOld({ onClose }: { onClose: () => void }) {
  const [days, setDays] = useState('30');
  const sweep = { media_types: ['audio'], min_age_days: Math.max(0, Number(days) || 0) };
  const preview = useTool<SweepPreview>(engine, 'archive-source', { sweep, dry_run: true }, { quiet: true });
  const { busy, error, run } = useAction();
  const items = preview.data?.would_archive ?? [];
  const archive = (): void => void run(async () => {
    const { data } = await engine.run<{ archived: unknown[]; bytes_reclaimed: number }>('archive-source', { sweep, dry_run: false });
    // Undo can't move a file back, so none is offered.
    wrote(`Archived ${counted(data.archived.length, 'recording')}, ${bytes(data.bytes_reclaimed)}.`);
    onClose();
  });
  return (
    <Dialog title="Archive old recordings" onClose={onClose} keep={busy}>
      <div className="wa-form">
        <label><span>Older than, in days</span><input className="wa-input" type="number" min={0} value={days} onChange={(event) => setDays(event.target.value)} /></label>
        <p className="wa-dim">Each transcript is saved as a node first. The recording then moves to .vault-engine/archive, which isn’t synced. To restore a recording, move its file back yourself.</p>
        {preview.error && <Trouble retry={preview.reload}>{preview.error}</Trouble>}
        {preview.loading && <Loading>Checking each recording…</Loading>}
        {preview.data && (items.length === 0 ? <Quiet>No recordings to archive.</Quiet> : <ul className="wa-plain-list">{items.slice(0, 12).map((item) => <li key={item.vault_path}>{item.vault_path} <span className="wa-dim">{bytes(item.bytes)}</span></li>)}{items.length > 12 && <li className="wa-dim">and {count(items.length - 12)} more</li>}</ul>)}
        {preview.data && preview.data.skipped.length > 0 && <p className="wa-dim">{counted(preview.data.skipped.length, 'recording')} left out, without a transcript that matches the file.</p>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="primary" icon="archive" disabled={busy || preview.busy || items.length === 0} onClick={archive}>{busy ? 'Archiving…' : `Archive ${counted(items.length, 'recording')}`}</Button></div>
      </div>
    </Dialog>
  );
}

function Files({ query }: { query: string }) {
  const read = useTool<{ transcripts: Transcript[]; count: number }>(engine, 'list-transcripts', { limit: 1000 });
  const stats = useTool<VaultStats>(engine, 'vault-stats');
  const [file, setFile] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const missing = (stats.data?.extractors?.unavailable ?? []).filter((extractor) => !stats.data!.extractors!.active.some((active) => active.mediaType === extractor.mediaType && active.id.includes('vision') === extractor.id.includes('vision')));
  const wanted = query.toLowerCase();
  const make = (row: Transcript): void => {
    engine.run<{ node_id: string; operation_id?: string }>('materialize-transcript', { embed_ref: row.embed_ref, dry_run: false })
      .then(({ data }) => { wrote('Transcript saved as a node. Nodes that embedded the file now point to it.', data.operation_id); openNote({ nodeId: data.node_id }); }, sayTrouble);
  };
  return (
    <>
      <div className="wa-bar"><span className="wa-dim">Text from files embedded in your notes. To add a file, embed it in a node.</span><span className="wa-spring" /><Button icon="archive" onClick={() => setSweeping(true)}>Archive old recordings…</Button></div>
      {missing.length > 0 && <div className="wa-strip"><Icon name="alert" size={14} /><span>Can’t read {[...new Set(missing.map((extractor) => ({ audio: 'recordings', image: 'photos and screenshots', pdf: 'scanned PDFs' }[extractor.mediaType ?? ''] ?? extractor.mediaType)))].join(', ')}: the Engine has no key for that service.</span><ButtonLink to={href('settings', 'connection')}>Settings</ButtonLink></div>}
      {(stats.data?.extractors?.disabled?.length ?? 0) > 0 && <div className="wa-strip"><Icon name="alert" size={14} /><span>Reading recordings, photos and scanned PDFs is turned off.</span><ButtonLink to={href('settings', 'engine')}>Settings</ButtonLink></div>}
      <Shown read={read} empty={(data) => data.transcripts.length === 0 && 'Nothing yet. Embed a PDF, an Office file, an image or a recording in a node, and its text shows here once read.'}>{(data) => {
        const rows = data.transcripts.filter((row) => (row.vault_path ?? row.embed_ref).toLowerCase().includes(wanted));
        return rows.length === 0 ? <Quiet>No file’s name has “{query}” in it.</Quiet> : (
          <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>File</th><th>File type</th><th>Read</th><th>State</th><th><span className="wa-hidden">Actions</span></th></tr></thead><tbody>
            {rows.map((row) => {
              const media = MEDIA[row.media_type] ?? { label: row.media_type, icon: 'file' as const };
              return (
                <tr key={row.embed_ref}>
                  <td><Icon name={media.icon} size={14} /> {(row.vault_path ?? row.embed_ref).split('/').pop()}</td><td className="wa-dim">{media.label}</td><td className="wa-dim is-short">{dayText(row.captured_at)}</td>
                  <td>{row.materialized_node_id ? <Link className="wa-link" to={noteHref({ nodeId: row.materialized_node_id })}>Has a node</Link> : row.source_deleted ? <Pill tone="todo">File gone, text kept</Pill> : <Pill tone="done">Text read</Pill>}</td>
                  <td className="is-end"><Button onClick={() => setFile(row.embed_ref)}>Read</Button>{!row.materialized_node_id && <Button onClick={() => make(row)}>Create node</Button>}</td>
                </tr>
              );
            })}
          </tbody></table></div>
        );
      }}</Shown>
      {file !== null && <Extracted name={file} onClose={() => setFile(null)} />}
      {sweeping && <ArchiveOld onClose={() => setSweeping(false)} />}
    </>
  );
}

function WebPageDialog({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const read = useTool<{ url: string; content: string }>(engine, 'fetch-url', { url }, { quiet: true });
  const { busy, error, run } = useAction();
  const text = read.data?.content ?? '';
  const name = title.trim();
  const save = (): void => void run(async () => {
    const made = await createNamed(name.slice(0, 120), `Saved from [${name.replace(/[[\]]/g, '')}](${url}) on ${new Date().toLocaleDateString('en-CA')}.\n\n${text}`);
    wrote(`Saved “${made.title}” as a node.`, made.operation_id);
    onClose();
    openNote({ nodeId: made.node_id });
  });
  return (
    <Dialog title={name} onClose={onClose} wide>
      <div className="wa-form">
        <a className="wa-link wa-mono" href={url} target="_blank" rel="noreferrer">{url}</a>
        {read.loading && <Loading>Reading the page…</Loading>}{read.error && <Trouble retry={read.reload}>{read.error}</Trouble>}
        {read.data && <pre className="wa-extracted">{text || 'The page has no readable text.'}</pre>}
        {error && <Trouble>{error}</Trouble>}
        <div className="wa-actions"><Button onClick={onClose}>Close</Button><Button look="primary" disabled={busy || !text} onClick={save}>{busy ? 'Saving…' : 'Save as a node'}</Button></div>
      </div>
    </Dialog>
  );
}

function Web({ query }: { query: string }) {
  const address = /^https?:\/\/\S+$/i.test(query);
  const read = useTool<{ results: Array<{ title: string; url: string; snippet?: string; published?: string }>; provider: string }>(engine, 'web-search', query && !address ? { query, num_results: 10 } : null, { quiet: true });
  const [page, setPage] = useState<{ url: string; title: string } | null>(null);
  useEffect(() => { if (address) setPage({ url: query, title: query }); }, [address, query]);
  return (
    <>
      {!query && <Quiet>Search the web, or paste an address to read that page. You can save a page as a node. Searches go to an outside search service.</Quiet>}
      {read.warnings.map((warning, i) => <div key={i} className="wa-strip"><Icon name="alert" size={14} />{warning.message}</div>)}
      {query && !address && <Shown read={read} empty={(data) => data.results.length === 0 && `Nothing found for “${query}”.`}>{(data) => (
        <>{data.results.map((result) => <Row key={result.url} icon="globe" title={<button type="button" className="wa-link" onClick={() => setPage(result)}>{result.title || result.url}</button>} note={<>{result.snippet}<span className="wa-hit-url">{result.url}{result.published ? ` · ${dayText(result.published)}` : ''}</span></>}><Button onClick={() => setPage(result)}>Read</Button></Row>)}<Quiet>Results from {data.provider}.</Quiet></>
      )}</Shown>}
      {page && <WebPageDialog {...page} onClose={() => { setPage(null); if (address) go(href('search', { in: 'web' }), { replace: true }); }} />}
    </>
  );
}

export default function SearchPage() {
  const place = usePlace();
  const query = place.query.get('q') ?? '';
  const mode = (MODES.find((entry) => entry.id === place.query.get('by'))?.id ?? 'hybrid') as Mode;
  const where = (WHERE.find((entry) => entry.id === place.query.get('in'))?.id ?? 'notes') as Where;
  const types = place.query.getAll('type').flatMap((value) => value.split(',')).filter(Boolean);
  const [text, setText] = useState(query);
  useEffect(() => setText(query), [query]);
  const known = useTypes().slice(0, 9);
  const show = (next: { q?: string; by?: Mode; in?: Where; types?: string[] }, replace = false): void => {
    const by = next.by ?? mode; const at = next.in ?? where;
    go(href('search', { q: next.q ?? query, by: by === 'hybrid' ? undefined : by, in: at === 'notes' ? undefined : at, type: (next.types ?? types).join(',') || undefined }), { replace });
  };
  const submit = (event: FormEvent): void => { event.preventDefault(); show({ q: text.trim() }); };
  return (
    <div className="wa-page" data-list>
      <Head title="Search" note="Nodes, files and the web" />
      <form className="wa-bar" role="search" onSubmit={submit}>
        <input className="wa-input wa-spring" type="search" aria-label="Search for" placeholder={where === 'web' ? 'Words, or a page’s address' : where === 'files' ? 'Part of a file’s name' : 'What are you looking for?'} value={text} onChange={(event) => { setText(event.target.value); if (where === 'files') show({ q: event.target.value }, true); }} />
        <Button submit look="primary" icon="search">Search</Button>
      </form>
      <div className="wa-bar"><Tabs label="Where to search" value={where} onChange={(next) => show({ in: next })} tabs={WHERE} /><span className="wa-spring" />
        {where === 'notes' && <Tabs label="How to match" value={mode} onChange={(next) => show({ by: next })} tabs={MODES} />}</div>
      {where === 'notes' && known.length > 0 && <div className="wa-bar wa-chips"><Chip on={types.length === 0} onClick={() => show({ types: [] })}>All types</Chip>{known.map(({ name }) => <Chip key={name} on={types.includes(name)} onClick={() => show({ types: types.includes(name) ? types.filter((type) => type !== name) : [...types, name] })}>{name}</Chip>)}</div>}
      {where === 'notes' ? <Notes key={`${query}|${mode}|${types.join()}`} query={query} mode={mode} types={types} /> : where === 'files' ? <Files query={query} /> : <Web query={query} />}
    </div>
  );
}
