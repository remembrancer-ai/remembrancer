import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { openSearchPanel } from '@codemirror/search';
import type { Command, EditorView } from '@codemirror/view';
import { headingIn } from '@vault/chat-ui/markdown';
import type { TypedLine } from '@vault/client-core/lines';
import { useCommands, type Offer } from '../lib/commands.js';
import { writeNext } from '../lib/cursor.js';
import { useAction, useRead, useTool } from '../lib/data.js';
import { setCurrentNote } from '../lib/current-note.js';
import { ago, count, counted, dayText, timeText } from '../lib/format.js';
import { usePhone } from '../lib/phone.js';
import { go, href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { say, sayTrouble, wrote } from '../lib/toasts.js';
import type { NodeRow } from '../lib/types.js';
import { noteHref, openNote, useVault } from '../lib/vault.js';
import { attach } from '../note/attachment.js';
import { apply, lines, link, wikilink, wrap } from '../note/commands.js';
import { createNamed } from '../note/create.js';
import { DeleteNote, MoveNote, NewNote } from '../note/dialogs.js';
import { bodyOf, draftOf, dropDraft, showDraft, unsavedText, type NoteDraft } from '../note/draft.js';
import { MarkdownEditor, showLine } from '../note/editor.js';
import { findLinks } from '../note/find.js';
import { foldAll, unfoldAll } from '../note/folds.js';
import { GiveType } from '../note/give-type.js';
import { indentItems, itemsDown, itemsUp, outdentItems } from '../note/lists.js';
import { MergeNote } from '../note/merge.js';
import { useNote, type FullNote } from '../note/note.js';
import { headingNamed, outlineOf, wordCount } from '../note/outline.js';
import { Kinds, Properties } from '../note/panels.js';
import { Validity } from '../note/preview.js';
import { NoteRail } from '../note/rail.js';
import { ReadNote } from '../note/read.js';
import { arrived, chose, closeTab, emptied, lost, newTab, tabHref, togglePin, useTabs } from '../note/tabs.js';
import { sameNode, takeHeading, useWanted, wantHeading } from '../note/to-heading.js';
import { FolderTree } from '../note/tree.js';
import { openTypes } from '../note/type-line.js';
import { useTypes } from '../note/types.js';
import { Icon, type Glyph } from '../ui/icon.js';
import { Link } from '../ui/link.js';
import { Head } from '../ui/head.js';
import { Button, ButtonLink, Loading, Menu, Quiet, Row, Shown, Tabs, Trouble } from '../ui/parts.js';

type Mode = 'edit' | 'read' | 'markdown';
const MODES = [{ id: 'edit', label: 'Edit' }, { id: 'read', label: 'Read' }, { id: 'markdown', label: 'Markdown' }] as const;

/** A choice of the owner's kept in this browser. */
function useKept<T extends string>(key: string, first: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => { try { return (localStorage.getItem(key) as T | null) ?? first; } catch { return first; } });
  return [value, (next) => { setValue(next); try { localStorage.setItem(key, next); } catch { /* For this visit. */ } }];
}

function OpenTabs({ current }: { current: string | null }) {
  const { tabs } = useTabs();
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => { strip.current?.querySelector('.is-on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [current, tabs.length]);
  if (tabs.length === 0) return null;
  return (
    <div className="wa-open" role="group" aria-label="Open nodes" ref={strip}>
      {tabs.map((tab) => {
        const shown = tab.id === current;
        const middle = (event: MouseEvent): void => { if (event.button === 1) { event.preventDefault(); if (!tab.pinned) closeTab(tab.key, shown); } };
        return (
          <span key={tab.key} className={`wa-open-note${shown ? ' is-on' : ''}`} onAuxClickCapture={middle}>
            <Link to={tabHref(tab)} aria-current={shown ? 'page' : undefined} title={tab.title} onClick={() => chose(tab.key)}>{tab.title}</Link>
            {(tab.pinned || (shown && tab.id !== null)) && <Button icon="pin" label={tab.pinned ? `Unpin ${tab.title}` : `Pin ${tab.title}`} pressed={tab.pinned ?? false} onClick={() => togglePin(tab.key)} />}
            {!tab.pinned && <Button icon="close" label={`Close ${tab.title}`} onClick={() => closeTab(tab.key, shown)} />}
          </span>
        );
      })}
      <Button icon="plus" label="New tab" onClick={() => newTab()} />
    </div>
  );
}

/** Links in the text, the fields and the panels are buttons, which the middle button doesn't click. Here it does, as Ctrl does. */
// A chip in the editor's own text opens itself.
const NOTE_BUTTON = 'button.wl-ref, button.viz-ref, .wa-rail button.wa-link, :not(.cm-chip) > .vz-chip > button.vz-chip-title';
const onNoteButton = (event: MouseEvent): Element | null => (event.button === 1 ? (event.target as Element).closest(NOTE_BUTTON) : null);
const middleClicks = {
  // Pressed, it would start scrolling on Windows; released, it would paste into the text on Linux.
  onMouseDown: (event: MouseEvent): void => { if (onNoteButton(event)) event.preventDefault(); },
  onMouseUp: (event: MouseEvent): void => { if (onNoteButton(event)) event.preventDefault(); },
  onAuxClick: (event: MouseEvent): void => { onNoteButton(event)?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })); },
};

const TOOLS: ReadonlyArray<{ label: string; show: ReactNode; run: (view: EditorView | null) => void }> = [
  { label: 'Bold', show: <b>B</b>, run: (view) => apply(view, wrap('**')) },
  { label: 'Italic', show: <i>I</i>, run: (view) => apply(view, wrap('*')) },
  { label: 'Heading 1', show: 'H1', run: (view) => apply(view, lines('heading1')) },
  { label: 'Heading 2', show: 'H2', run: (view) => apply(view, lines('heading2')) },
];
const LINE_TOOLS: ReadonlyArray<{ label: string; icon: Glyph; run: (view: EditorView | null) => void }> = [
  { label: 'Bulleted list', icon: 'list', run: (view) => apply(view, lines('bullets')) },
  { label: 'Checklist', icon: 'check', run: (view) => apply(view, lines('tasks')) },
  { label: 'Link a node', icon: 'file', run: (view) => apply(view, wikilink) },
  { label: 'Link a page', icon: 'link', run: (view) => apply(view, link) },
];

/** What a keyboard does with Tab, Shift+Tab and Alt with an arrow. A phone's has none of them. */
const ITEM_TOOLS: ReadonlyArray<{ label: string; icon: Glyph; run: Command }> = [
  { label: 'Move out a level', icon: 'outdent', run: outdentItems },
  { label: 'Move in a level', icon: 'indent', run: indentItems },
  { label: 'Move up', icon: 'arrow-up', run: itemsUp },
  { label: 'Move down', icon: 'arrow-down', run: itemsDown },
];

/** Where the text stands: in the file, on its way, or stuck. */
function SaveState({ draft }: { draft: NoteDraft }) {
  const { status, savedAt, error } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const [, tick] = useState(0);
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), 20_000); return () => clearInterval(timer); }, []);
  const said = {
    saved: savedAt === null ? 'Saved' : `Saved ${ago(savedAt)}`, unsaved: 'Unsaved', saving: 'Saving…',
    waiting: 'The file changed. Waiting for the Engine to read it', conflict: 'Not saved: changed elsewhere', failed: 'Not saved',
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
          <div className="wa-strip"><Icon name="alert" /><span className="wa-spring">This node’s text was changed somewhere else while you were writing. Nothing is saved until you choose.</span>
            <Button look="outline" onClick={() => draft.takeTheirs()}>Use the other version</Button><Button look="primary" onClick={() => void draft.keepMine()}>Keep mine</Button></div>
          <details><summary>The other version</summary><pre className="wa-extracted">{theirs}</pre></details>
        </div>
      )}
      {setAside !== null && (
        <div className="wa-conflict"><div className="wa-strip"><span className="wa-spring">Your unsaved text</span>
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
      wrote(`Renamed to “${wanted}”. Links to it are updated.`, data.operation_id);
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
      <Button onClick={() => { void navigator.clipboard.writeText(text).then(() => say('Copied.')); }}>Copy</Button><Button look="outline" disabled={busy} onClick={write}>Write it as a new node</Button></div>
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
    arrived(note.id, note.title ?? note.file_path);
  }, [note?.id, note?.title, note?.file_path]);
  // A merge takes the note away while its dialog, which holds the undo, is still open.
  const [merging, setMerging] = useState(false);
  const deleted = live.data !== undefined && live.data.nodes.length === 0 && !merging;
  const left = deleted ? unsavedText(id) : null;
  useEffect(() => { if (deleted) { lost(id); if (left === null) dropDraft(id); } }, [deleted, left, id]);
  if (deleted) return <div className="is-body wa-note-page"><div className="wa-bar">{treeButton}</div><Quiet>This node is no longer in the vault.</Quiet>{left !== null && <LeftText title={note?.title ?? 'Untitled'} text={left} onKept={() => dropDraft(id)} />}<div className="wa-actions is-start"><ButtonLink look="outline" to={href('note')}>Recently edited nodes</ButtonLink></div></div>;
  if (!note) return <div className="is-body wa-note-page"><div className="wa-bar">{treeButton}</div>{read.error ? <Trouble retry={read.reload}>{read.error}</Trouble> : <Loading />}</div>;
  return <Editing note={note} reload={read.reload} treeButton={treeButton} merging={merging} onMerging={setMerging} />;
}

function Editing({ note, reload, treeButton, merging, onMerging }: { note: FullNote; reload: () => void; treeButton: ReactNode; merging: boolean; onMerging: (merging: boolean) => void }) {
  const first = useRef(note);
  const draft = useMemo(() => draftOf(note.id, bodyOf(first.current)), [note.id]);
  const { text } = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const view = useRef<EditorView | null>(null);
  const phone = usePhone();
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
  const findHeadings = useCallback(async (link: string) => outlineOf((await engine.run<FullNote>('get-node', { title: link, include_embeds: false })).data.body ?? ''), []);
  const [typed, setTyped] = useState<TypedLine | null>(null);
  const rows = useTypes(), { map: { vault: { wikiType } } } = useVault();
  const offered = useMemo(() => rows.filter((row) => row.has_schema && row.name !== wikiType).map(({ name, display_name }) => ({ name, label: display_name ?? name })), [rows, wikiType]);
  const onFiles = useCallback(async (files: File[]) => attach(files).catch((error: unknown) => { sayTrouble(error); return null; }), []);
  /** For what takes the note away: its undo brings back what is in the file, so everything has to be there first. */
  const onceSaved = (next: () => void): void => void draft.flush().then(() => {
    if (draft.unsaved) sayTrouble('This node’s text isn’t in the file yet. Save it or resolve the conflict first.'); else next();
  });
  const gone = (to: string): void => { dropDraft(note.id); lost(note.id); go(to, { replace: true }); };
  const showHeading = (line: number, index: number, write = true): void => {
    if (mode === 'read') scroller.current?.querySelectorAll('.wa-read :is(h1, h2, h3, h4, h5, h6)')[index]?.scrollIntoView({ block: 'start' });
    else showLine(view.current, line, write);
  };
  // A link that was followed named a heading, of this text or of the one it was in before.
  const wanted = useWanted();
  useEffect(() => {
    if (!wanted) return;
    // After React's own work, in which no table can be drawn: one that is drawn later moves the text under it.
    const timer = setTimeout(() => {
      const named = takeHeading();
      if (named === null) return;
      const index = headingNamed(headings, named);
      if (index === -1) say(`There is no heading “${named}” in this node.`); else showHeading(headings[index]!.line, index, false);
    });
    return () => clearTimeout(timer);
  }, [wanted]);
  const openLink = (link: string, inNewTab?: boolean): void => {
    const hash = link.indexOf('#'), heading = headingIn(link), title = (hash === -1 ? link : link.slice(0, hash)).trim();
    if (title === '') { if (heading !== null) wantHeading(heading); return; }
    openNote({ title, ...(heading === null ? {} : { heading }) }, inNewTab === undefined ? {} : { newTab: inNewTab });
  };
  const { incoming, outgoing } = note.link_counts ?? { incoming: 0, outgoing: 0 };
  /** The way of editing to come back to from reading. */
  const editing = useRef<Mode>('edit');
  useEffect(() => { if (mode !== 'read') editing.current = mode; }, [mode]);
  const turnRail = (): void => setRail(rail === 'open' ? 'shut' : 'open');
  const menu = [
    ...(mode === 'edit' ? [{ label: 'Fold all', icon: 'right' as const, run: () => { if (view.current) foldAll(view.current); } }, { label: 'Unfold all', icon: 'down' as const, run: () => { if (view.current) unfoldAll(view.current); } }] : []),
    { label: 'Copy link', icon: 'link' as const, run: () => { void navigator.clipboard.writeText(`[[${note.title ?? note.file_path}]]`).then(() => say('Link copied.')); } },
    { label: 'Move to a folder…', icon: 'folder' as const, run: () => setDialog('move') },
    { label: 'Merge into…', icon: 'merge' as const, run: () => onceSaved(() => onMerging(true)) },
    { label: 'Reload', icon: 'refresh' as const, run: reload },
    { label: 'Delete…', icon: 'trash' as const, danger: true, run: () => onceSaved(() => setDialog('delete')) },
  ];
  useCommands('This node', [
    { id: 'reading', icon: mode === 'read' ? 'pencil' : 'eye', run: () => setMode(mode === 'read' ? editing.current : 'read') },
    ...(mode === 'read' ? [] : [{ id: 'findHere', icon: 'search', run: () => { if (view.current) openSearchPanel(view.current); } } satisfies Offer]),
    { id: 'rename', icon: 'pencil', run: () => { const title = scroller.current?.querySelector<HTMLInputElement>('.wa-title'); title?.focus(); title?.select(); } },
    { id: 'save', icon: 'check', run: () => void draft.flush() },
    { id: 'details', icon: 'properties', run: turnRail },
    { label: 'Show or hide the fields', icon: 'list', run: () => setFields(fields === 'open' ? 'shut' : 'open') },
    { label: 'Ask about this node', icon: 'chat', run: () => go(href('chat', { about: note.id })) },
    ...menu.map(({ label, icon, run }): Offer => ({ label, icon, run })),
    ...(mode === 'read' ? [] : [
      ...TOOLS.map((tool): Offer => ({ label: tool.label, icon: 'pencil', run: () => tool.run(view.current) })),
      { label: 'Turn this line into a node…', icon: 'tag' as const, run: () => openTypes(view.current) },
      ...LINE_TOOLS.map((tool): Offer => ({ label: tool.label, icon: tool.icon, run: () => tool.run(view.current) })),
      { label: 'Add an image or a recording', icon: 'plus' as const, run: () => picker.current?.click() },
    ]),
  ]);
  return (
    <>
      <div className="is-body wa-note-page">
        <div className="wa-bar wa-note-bar">
          {treeButton}
          {mode !== 'read' && <div className="wa-tools" role="group" aria-label="Formatting">
            {TOOLS.map((tool) => <Button key={tool.label} label={tool.label} aria-label={tool.label} onMouseDown={(event) => event.preventDefault()} onClick={() => tool.run(view.current)}>{tool.show}</Button>)}
            {LINE_TOOLS.map((tool) => <Button key={tool.label} icon={tool.icon} label={tool.label} onMouseDown={(event) => event.preventDefault()} onClick={() => tool.run(view.current)} />)}
            {phone && ITEM_TOOLS.map((tool) => <Button key={tool.label} icon={tool.icon} label={tool.label} onMouseDown={(event) => event.preventDefault()} onClick={() => { if (view.current) { tool.run(view.current); view.current.focus(); } }} />)}
            <Button icon="plus" label="Add an image or a recording" onClick={() => picker.current?.click()} />
            <input ref={picker} type="file" accept="image/png,image/jpeg,image/gif,image/webp,audio/*" multiple hidden onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = '';
              if (files.length > 0) void onFiles(files).then((written) => { const at = view.current; if (written && at) at.dispatch({ changes: { from: at.state.selection.main.head, insert: written }, userEvent: 'input.paste' }); });
            }} />
          </div>}
          <span className="wa-spring" />
          <Tabs label="View" value={mode} onChange={setMode} tabs={MODES} />
          <ButtonLink to={href('chat', { about: note.id })} icon="chat" label="Ask about this node" />
          <Menu label="More" icon="more" align="right" items={menu} />
          <Button icon="properties" label={rail === 'open' ? 'Hide outline, links and history' : 'Show outline, links and history'} pressed={rail === 'open'} onClick={turnRail} />
        </div>
        <div className="wa-note-scroll" ref={scroller}>
          <div className="wa-note-in">
            <div className="wa-note-path"><span className="wa-mono wa-dim">{note.file_path}</span><SaveState draft={draft} /></div>
            <Title note={note} draft={draft} />
            <div className="wa-note-kinds"><Kinds note={note} /><Button icon={fields === 'open' ? 'down' : 'right'} aria-expanded={fields === 'open'} onClick={() => setFields(fields === 'open' ? 'shut' : 'open')}>Fields</Button></div>
            {fields === 'open' && <><Properties note={note} reload={reload} onOpen={openNote} /><Validity note={note} /></>}
            <Conflict draft={draft} />
            {mode === 'read' ? <ReadNote text={text} path={note.file_path} onOpen={openNote} onHeading={wantHeading} /> : (
              <MarkdownEditor id={note.id} path={note.file_path} text={text} onType={(typed) => draft.type(typed)} onSave={() => void draft.flush()} findLinks={findLinks} findHeadings={findHeadings} types={{ offered, onPick: setTyped }} onFiles={onFiles} onOpenLink={openLink} plain={mode === 'markdown'} handle={view} />
            )}
          </div>
        </div>
        <div className="wa-bar is-foot wa-note-foot"><span>{counted(words, 'word')}</span><span>{counted(outgoing, 'link')} out, {count(incoming)} in</span><span className="wa-spring" /><span className="wa-foot-hint">Edits saved in Obsidian or another editor show up here.</span></div>
      </div>
      {rail === 'open' && <NoteRail note={note} headings={headings} onShowHeading={(heading, index) => showHeading(heading.line, index)} onOpen={openNote} />}
      {typed && <GiveType line={typed} source={{ id: note.id, title: note.title ?? note.file_path, path: note.file_path }} onClose={() => setTyped(null)} />}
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
  useEffect(() => { if (id) sameNode(() => go(noteHref({ nodeId: id }), { replace: true })); }, [id]);
  if (id || found.loading) return <div className="is-body"><Loading /></div>;
  return (
    <div className="is-body wa-note-page">
      <Quiet>There is no node named “{title}” yet.</Quiet>
      <div className="wa-actions is-start"><Button look="primary" icon="plus" onClick={() => setCreating(true)}>Create it…</Button><Button onClick={found.reload}>Check again</Button></div>
      {creating && <NewNote title={title} onClose={() => setCreating(false)} onCreated={(made) => openNote({ nodeId: made })} />}
    </div>
  );
}

/** "Today", "Yesterday" or "Earlier", where the reader is. */
export function editedDay(at: number, now = new Date()): 'Today' | 'Yesterday' | 'Earlier' {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return at >= start ? 'Today' : at >= new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime() ? 'Yesterday' : 'Earlier';
}

function Recent({ treeButton }: { treeButton: ReactNode }) {
  useEffect(emptied, []);
  const { map: { settingsDir, vault: { wikiType } }, settings } = useVault();
  // The suite writes settings, wiki pages and the notes it marks (its journal), and a night's work would fill the list.
  const [all, setAll] = useKept<'yes' | 'no'>('remembrancer.recent-all', 'no');
  const query = { ...(all === 'yes' ? {} : { without_path_prefix: `${settingsDir}/`, without_fields: ['vault_engine_projection'], ...(wikiType ? { without_types: [wikiType] } : {}) }), select: ['id', 'title', 'file_path', 'types', 'file_mtime'], sort_by: 'file_mtime', sort_order: 'desc', limit: 30 };
  const read = useRead(settings.loading ? null : `recent-notes:${JSON.stringify(query)}`, () => engine.run<{ nodes: NodeRow[] }>('query-nodes', query));
  const when = (at: number, day: string): string => (day === 'Yesterday' ? new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : day === 'Today' ? ago(at) : dayText(at));
  return (
    <div className="is-body wa-note-page">
      <div className="wa-bar">{treeButton}<strong>Recently edited</strong><span className="wa-spring" /><Button pressed={all === 'yes'} onClick={() => setAll(all === 'yes' ? 'no' : 'yes')}>Include settings and wiki pages</Button></div>
      <div className="wa-note-scroll"><Shown read={read} empty={(data) => data.nodes.length === 0 && 'No nodes yet. Create the first one.'}>{(data) => (
        <>{(['Today', 'Yesterday', 'Earlier'] as const).map((day) => {
          const notes = data.nodes.filter((note) => editedDay(Number(note.file_mtime)) === day);
          return notes.length > 0 && <section key={day} className="wa-day"><h2>{day}</h2>{notes.map((note) => (
            <Row key={note.id} icon="file" title={<Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title ?? note.file_path}</Link>} note={[note.types.join(', ') || 'no type', note.file_path.split('/').slice(0, -1).join('/')].filter(Boolean).join(' · ')}>
              <span className="wa-dim" title={timeText(Number(note.file_mtime))}>{when(Number(note.file_mtime), day)}</span></Row>
          ))}</section>;
        })}</>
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
  const turnTree = (): void => setTree(tree === 'open' ? 'shut' : 'open');
  const treeButton = <Button icon="folder" label={tree === 'open' ? 'Hide folders' : 'Show folders'} pressed={tree === 'open'} onClick={turnTree} />;
  useCommands('Nodes', [{ id: 'folders', icon: 'folder', run: turnTree }]);
  return (
    <div className="wa-page is-full" {...middleClicks}>
      <Head title="Nodes" row={<OpenTabs current={id} />} rowFirst actions={[{ label: 'New node', icon: 'plus', look: 'outline', run: () => setCreating(true), keep: true }]} />
      <div className="wa-split">
        {tree === 'open' && <div className="is-list"><FolderTree current={id} path={path} /></div>}
        {id ? <OpenedNote key={id} id={id} treeButton={treeButton} /> : title ? <Named key={title} title={title} /> : <Recent treeButton={treeButton} />}
      </div>
      {creating && <NewNote onClose={() => setCreating(false)} onCreated={(made) => { writeNext(); openNote({ nodeId: made }); }} />}
    </div>
  );
}
