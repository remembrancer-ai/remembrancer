import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { EditorView } from '@codemirror/view';
import { useAction, useRead, useTool } from '../lib/data.js';
import { setCurrentNote } from '../lib/current-note.js';
import { ago, count, counted } from '../lib/format.js';
import { go, href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { say, sayTrouble, wrote } from '../lib/toasts.js';
import type { NodeRow } from '../lib/types.js';
import { noteHref, openNote } from '../lib/vault.js';
import { attach } from '../note/attachment.js';
import { apply, lines, link, wikilink, wrap } from '../note/commands.js';
import { createNamed } from '../note/create.js';
import { DeleteNote, MoveNote, NewNote } from '../note/dialogs.js';
import { bodyOf, draftOf, dropDraft, showDraft, unsavedText, type NoteDraft } from '../note/draft.js';
import { MarkdownEditor, showLine } from '../note/editor.js';
import { findNotes, linkNames } from '../note/find.js';
import { MergeNote } from '../note/merge.js';
import { useNote, type FullNote } from '../note/note.js';
import { closed, opened, togglePin, useOpenNotes } from '../note/open-notes.js';
import { outlineOf, wordCount } from '../note/outline.js';
import { Kinds, Properties } from '../note/panels.js';
import { Validity } from '../note/preview.js';
import { NoteRail } from '../note/rail.js';
import { ReadNote } from '../note/read.js';
import { FolderTree } from '../note/tree.js';
import { Icon, type Glyph } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Loading, Menu, Quiet, Row, Shown, Tabs, Trouble } from '../ui/parts.js';

type Mode = 'edit' | 'read' | 'markdown';
const MODES = [{ id: 'edit', label: 'Edit' }, { id: 'read', label: 'Read' }, { id: 'markdown', label: 'Markdown' }] as const;

/** A choice of the owner's kept in this browser. */
function useKept<T extends string>(key: string, first: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => { try { return (localStorage.getItem(key) as T | null) ?? first; } catch { return first; } });
  return [value, (next) => { setValue(next); try { localStorage.setItem(key, next); } catch { /* For this visit. */ } }];
}

function OpenNotes({ current }: { current: string | null }) {
  const notes = useOpenNotes();
  if (notes.length === 0) return null;
  return (
    <div className="wa-open" role="group" aria-label="Notes at hand">
      {notes.map((note) => (
        <span key={note.id} className={`wa-open-note${note.id === current ? ' is-on' : ''}`}>
          <Link to={noteHref({ nodeId: note.id })} aria-current={note.id === current ? 'page' : undefined}>{note.title}</Link>
          <Button icon="pin" label={note.pinned ? 'Unpin' : 'Keep at hand'} pressed={note.pinned ?? false} onClick={() => togglePin(note.id)} />
          <Button icon="close" label={`Close ${note.title}`} onClick={() => closed(note.id)} />
        </span>
      ))}
    </div>
  );
}

const TOOLS: ReadonlyArray<{ label: string; show: ReactNode; run: (view: EditorView | null) => void }> = [
  { label: 'Bold', show: <b>B</b>, run: (view) => apply(view, wrap('**')) },
  { label: 'Italic', show: <i>I</i>, run: (view) => apply(view, wrap('*')) },
  { label: 'Heading 1', show: 'H1', run: (view) => apply(view, lines('heading1')) },
  { label: 'Heading 2', show: 'H2', run: (view) => apply(view, lines('heading2')) },
];
const LINE_TOOLS: ReadonlyArray<{ label: string; icon: Glyph; run: (view: EditorView | null) => void }> = [
  { label: 'Bulleted list', icon: 'list', run: (view) => apply(view, lines('bullets')) },
  { label: 'Checklist', icon: 'check', run: (view) => apply(view, lines('tasks')) },
  { label: 'Link a note', icon: 'file', run: (view) => apply(view, wikilink) },
  { label: 'Link a page', icon: 'link', run: (view) => apply(view, link) },
];

/** Where the text stands: in the file, on its way, or stuck. */
function SaveState({ draft }: { draft: NoteDraft }) {
  const { status, savedAt, error } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const [, tick] = useState(0);
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), 20_000); return () => clearInterval(timer); }, []);
  const said = {
    saved: savedAt === null ? 'In the file' : `Saved to the file ${ago(savedAt)}`, unsaved: 'Unsaved', saving: 'Saving…',
    waiting: 'Waiting for the Engine to read a change in the file', conflict: 'Not saved: changed elsewhere', failed: 'Not saved',
  }[status];
  return (
    <span className="wa-save" role="status" title={error ?? undefined}>
      <span className={`wa-dot is-${status === 'saved' ? 'done' : status === 'conflict' || status === 'failed' ? 'blocked' : 'progress'}`} />{said}
      {status === 'failed' && <Button onClick={() => void draft.flush()}>Try again</Button>}
    </span>
  );
}

function Conflict({ draft }: { draft: NoteDraft }) {
  const { status, theirs, setAside, error } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  return (
    <>
      {status === 'failed' && error && <Trouble retry={() => void draft.flush()}>{error}. Your text is still here.</Trouble>}
      {status === 'conflict' && (
        <div className="wa-conflict" role="alert">
          <div className="wa-strip"><Icon name="alert" /><span className="wa-spring">This note’s text was changed somewhere else while you were writing. Nothing is saved until you choose.</span>
            <Button look="outline" onClick={() => draft.takeTheirs()}>Use the other version</Button><Button look="primary" onClick={() => void draft.keepMine()}>Keep mine</Button></div>
          <details><summary>The other version</summary><pre className="wa-extracted">{theirs}</pre></details>
        </div>
      )}
      {setAside !== null && (
        <div className="wa-conflict"><div className="wa-strip"><span className="wa-spring">The text you hadn’t saved, to copy from.</span>
          <Button onClick={() => { void navigator.clipboard.writeText(setAside).then(() => say('Copied.')); }}>Copy</Button><Button onClick={() => draft.dropSetAside()}>Dismiss</Button></div>
          <pre className="wa-extracted">{setAside}</pre></div>
      )}
    </>
  );
}

function Title({ note, draft }: { note: FullNote; draft: NoteDraft }) {
  const [title, setTitle] = useState(note.title ?? '');
  const given = useRef(false);
  useEffect(() => setTitle(note.title ?? ''), [note.title]);
  const commit = async (): Promise<void> => {
    const wanted = title.trim();
    if (given.current) { given.current = false; return; }
    if (wanted === '' || wanted === note.title) { setTitle(note.title ?? ''); return; }
    try {
      // The text first: a rename makes a new version, and the text was typed on this one.
      await draft.flush();
      const { data } = await engine.run<{ operation_id?: string }>('update-node', { node_id: note.id, set_title: wanted, dry_run: false });
      wrote(`Renamed to “${wanted}”. Links to it follow.`, data.operation_id);
    } catch (error) { setTitle(note.title ?? ''); sayTrouble(error); }
  };
  return <input className="wa-title" aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} onBlur={() => void commit()}
    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { given.current = true; setTitle(note.title ?? ''); event.currentTarget.blur(); } }} />;
}

/** Text typed in a note that was deleted somewhere else before it could be saved. */
function LeftText({ title, text, onKept }: { title: string; text: string; onKept: () => void }) {
  const { busy, error, run } = useAction();
  const write = (): void => void run(async () => {
    const made = await createNamed(title, text);
    onKept();
    wrote(`Wrote “${made.title}” again.`, made.operation_id);
    openNote({ nodeId: made.node_id });
  });
  return (
    <div className="wa-conflict"><div className="wa-strip"><span className="wa-spring">You had text here that wasn’t saved.</span>
      <Button onClick={() => { void navigator.clipboard.writeText(text).then(() => say('Copied.')); }}>Copy</Button><Button look="outline" disabled={busy} onClick={write}>Write it as a new note</Button></div>
      {error && <Trouble>{error}</Trouble>}<pre className="wa-extracted">{text}</pre></div>
  );
}

function OpenedNote({ id, treeButton }: { id: string; treeButton: ReactNode }) {
  const read = useNote({ node_id: id });
  const note = read.data;
  // A change made in the file, by a chat or in another tab moves the version on; the note is read again when it does.
  const live = useTool<{ nodes: Array<{ version: number }> }>(engine, 'query-nodes', { node_ids: [id], select: ['id', 'version'], limit: 1 }, { pollMs: 3_000 });
  const latest = live.data?.nodes[0]?.version;
  const { reload } = read;
  useEffect(() => { if (note && latest !== undefined && latest > note.version) reload(); }, [latest, note, reload]);
  useEffect(() => {
    if (!note) return;
    setCurrentNote({ id: note.id, title: note.title ?? note.file_path, path: note.file_path });
    opened(note.id, note.title ?? note.file_path);
  }, [note?.id, note?.title, note?.file_path]);
  // A merge takes the note away while its dialog, which holds the undo, is still open.
  const [merging, setMerging] = useState(false);
  const deleted = live.data !== undefined && live.data.nodes.length === 0 && !merging;
  const left = deleted ? unsavedText(id) : null;
  useEffect(() => { if (deleted) { closed(id); if (left === null) dropDraft(id); } }, [deleted, left, id]);
  if (deleted) return <div className="is-body wa-note-page"><div className="wa-bar">{treeButton}</div><Quiet>This note is no longer in the vault.</Quiet>{left !== null && <LeftText title={note?.title ?? 'Untitled'} text={left} onKept={() => dropDraft(id)} />}<div className="wa-actions is-start"><ButtonLink look="outline" to={href('note')}>Notes edited lately</ButtonLink></div></div>;
  if (!note) return <div className="is-body wa-note-page"><div className="wa-bar">{treeButton}</div>{read.error ? <Trouble retry={read.reload}>{read.error}</Trouble> : <Loading />}</div>;
  return <Editing note={note} reload={read.reload} treeButton={treeButton} merging={merging} onMerging={setMerging} />;
}

function Editing({ note, reload, treeButton, merging, onMerging }: { note: FullNote; reload: () => void; treeButton: ReactNode; merging: boolean; onMerging: (merging: boolean) => void }) {
  const first = useRef(note);
  const draft = useMemo(() => draftOf(note.id, bodyOf(first.current)), [note.id]);
  const { text } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const view = useRef<EditorView | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useKept<Mode>('remembrancer.note-mode', 'edit');
  const [fields, setFields] = useKept<'open' | 'shut'>('remembrancer.note-fields', 'open');
  const [rail, setRail] = useKept<'open' | 'shut'>('remembrancer.note-rail', 'open');
  const [dialog, setDialog] = useState<'delete' | 'move' | null>(null);
  useEffect(() => draft.took(bodyOf(note)), [draft, note]);
  useEffect(() => { const leave = showDraft(note.id); return () => { void leave(); }; }, [note.id]);
  const headings = useMemo(() => outlineOf(text), [text]);
  const words = useMemo(() => wordCount(text), [text]);
  const findTitles = useCallback(async (typed: string) => linkNames(await findNotes(typed, { limit: 12 })), []);
  const onFiles = useCallback(async (files: File[]) => attach(files).catch((error: unknown) => { sayTrouble(error); return null; }), []);
  /** For what takes the note away: its undo brings back what is in the file, so everything has to be there first. */
  const onceSaved = (next: () => void): void => void draft.flush().then(() => {
    if (draft.unsaved) sayTrouble('This note’s text isn’t in the file yet. Save it or settle the conflict first.'); else next();
  });
  const gone = (to: string): void => { dropDraft(note.id); closed(note.id); go(to, { replace: true }); };
  const showHeading = (line: number, index: number): void => {
    if (mode === 'read') scroller.current?.querySelectorAll('.wa-read :is(h1, h2, h3, h4, h5, h6)')[index]?.scrollIntoView({ block: 'start' });
    else showLine(view.current, line);
  };
  const { incoming, outgoing } = note.link_counts ?? { incoming: 0, outgoing: 0 };
  return (
    <>
      <div className="is-body wa-note-page">
        <div className="wa-bar wa-note-bar">
          {treeButton}
          {mode !== 'read' && <>
            {TOOLS.map((tool) => <Button key={tool.label} label={tool.label} aria-label={tool.label} onMouseDown={(event) => event.preventDefault()} onClick={() => tool.run(view.current)}>{tool.show}</Button>)}
            {LINE_TOOLS.map((tool) => <Button key={tool.label} icon={tool.icon} label={tool.label} onMouseDown={(event) => event.preventDefault()} onClick={() => tool.run(view.current)} />)}
            <Button icon="plus" label="Add an image or a recording" onClick={() => picker.current?.click()} />
            <input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp,audio/*" multiple hidden onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = '';
              if (files.length > 0) void onFiles(files).then((written) => { const at = view.current; if (written && at) at.dispatch({ changes: { from: at.state.selection.main.head, insert: written }, userEvent: 'input.paste' }); });
            }} />
          </>}
          <span className="wa-spring" />
          <Tabs label="How the note shows" value={mode} onChange={setMode} tabs={MODES} />
          <ButtonLink to={href('chat', { about: note.id })} icon="chat" label="Ask about this note" />
          <Menu label="More" icon="more" align="right" items={[
            { label: 'Copy link', icon: 'link', run: () => { void navigator.clipboard.writeText(`[[${note.title ?? note.file_path}]]`).then(() => say('Link copied.')); } },
            { label: 'Move to a folder…', icon: 'folder', run: () => setDialog('move') },
            { label: 'Merge into…', icon: 'merge', run: () => onceSaved(() => onMerging(true)) },
            { label: 'Read again', icon: 'refresh', run: reload },
            { label: 'Delete…', icon: 'trash', danger: true, run: () => onceSaved(() => setDialog('delete')) },
          ]} />
          <Button icon="properties" label={rail === 'open' ? 'Hide what is beside the note' : 'Show outline, links and history'} pressed={rail === 'open'} onClick={() => setRail(rail === 'open' ? 'shut' : 'open')} />
        </div>
        <div className="wa-note-scroll" ref={scroller}>
          <div className="wa-note-in">
            <div className="wa-note-path"><span className="wa-mono wa-dim">{note.file_path}</span><SaveState draft={draft} /></div>
            <Title note={note} draft={draft} />
            <div className="wa-note-kinds"><Kinds note={note} /><Button icon={fields === 'open' ? 'down' : 'right'} aria-expanded={fields === 'open'} onClick={() => setFields(fields === 'open' ? 'shut' : 'open')}>Fields</Button></div>
            {fields === 'open' && <><Properties note={note} reload={reload} onOpen={openNote} /><Validity note={note} /></>}
            <Conflict draft={draft} />
            {mode === 'read' ? <ReadNote text={text} path={note.file_path} onOpen={openNote} /> : (
              <MarkdownEditor text={text} onType={(typed) => draft.type(typed)} onSave={() => void draft.flush()} findTitles={findTitles} onFiles={onFiles} onOpenLink={(title) => openNote({ title })} plain={mode === 'markdown'} handle={view} />
            )}
          </div>
        </div>
        <div className="wa-bar is-foot wa-note-foot"><span>{counted(words, 'word')}</span><span>{counted(outgoing, 'link')} out, {count(incoming)} in</span><span className="wa-spring" /><span className="wa-foot-hint">Edits made in Obsidian or any editor show here as they are saved.</span></div>
      </div>
      {rail === 'open' && <NoteRail note={note} headings={headings} onShowHeading={(heading, index) => showHeading(heading.line, index)} onOpen={openNote} />}
      {dialog === 'delete' && <DeleteNote note={{ id: note.id, title: note.title }} onClose={() => setDialog(null)} onDeleted={() => gone(href('note'))} />}
      {dialog === 'move' && <MoveNote note={note} onClose={() => setDialog(null)} />}
      {merging && <MergeNote note={note} onClose={() => onMerging(false)} onMerged={(kept) => gone(noteHref({ nodeId: kept.id }))} />}
    </>
  );
}

/** A link names a note; this finds it, or offers to write it. */
function Named({ title }: { title: string }) {
  const found = useNote({ title });
  const [creating, setCreating] = useState(false);
  const id = found.data?.id;
  useEffect(() => { if (id) go(noteHref({ nodeId: id }), { replace: true }); }, [id]);
  if (id || found.loading) return <div className="is-body"><Loading /></div>;
  return (
    <div className="is-body wa-note-page">
      <Quiet>There is no note named “{title}” yet.</Quiet>
      <div className="wa-actions is-start"><Button look="primary" icon="plus" onClick={() => setCreating(true)}>Write it…</Button><Button onClick={found.reload}>Look again</Button></div>
      {creating && <NewNote title={title} onClose={() => setCreating(false)} onCreated={(made) => openNote({ nodeId: made })} />}
    </div>
  );
}

function Recent({ treeButton }: { treeButton: ReactNode }) {
  const read = useRead('recent-notes', () => engine.run<{ nodes: NodeRow[] }>('query-nodes', { select: ['id', 'title', 'file_path', 'types', 'file_mtime'], sort_by: 'file_mtime', sort_order: 'desc', limit: 30 }));
  return (
    <div className="is-body wa-note-page">
      <div className="wa-bar">{treeButton}<strong>Edited lately</strong></div>
      <div className="wa-note-scroll"><Shown read={read} empty={(data) => data.nodes.length === 0 && 'No notes yet. Write the first one.'}>{(data) => (
        <>{data.nodes.map((note) => <Row key={note.id} icon="file" title={<Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title ?? note.file_path}</Link>} note={`${note.types.join(', ') || 'no kind'} · ${note.file_path}`}><span className="wa-dim">{ago(Number(note.file_mtime))}</span></Row>)}</>
      )}</Shown></div>
    </div>
  );
}

export default function NotePage() {
  const place = usePlace();
  const id = place.parts[1] ?? null;
  const title = place.query.get('title');
  const [creating, setCreating] = useState(false);
  const [tree, setTree] = useKept<'open' | 'shut'>('remembrancer.note-tree', typeof innerWidth === 'number' && innerWidth < 900 ? 'shut' : 'open');
  const path = useNote(id ? { node_id: id } : null).data?.file_path ?? null;
  const treeButton = <Button icon="folder" label={tree === 'open' ? 'Hide folders' : 'Show folders'} pressed={tree === 'open'} onClick={() => setTree(tree === 'open' ? 'shut' : 'open')} />;
  return (
    <div className="wa-page is-full">
      <header className="wa-head"><h1>Notes</h1><OpenNotes current={id} /><span className="wa-spring" />
        <Button icon="plus" look="outline" onClick={() => setCreating(true)}>New note</Button></header>
      <div className="wa-split">
        {tree === 'open' && <div className="is-list"><FolderTree current={id} path={path} /></div>}
        {id ? <OpenedNote key={id} id={id} treeButton={treeButton} /> : title ? <Named key={title} title={title} /> : <Recent treeButton={treeButton} />}
      </div>
      {creating && <NewNote onClose={() => setCreating(false)} onCreated={(made) => openNote({ nodeId: made })} />}
    </div>
  );
}
