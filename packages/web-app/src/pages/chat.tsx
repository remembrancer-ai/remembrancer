import { useCallback, useEffect, useMemo, useState } from 'react';
import type { UIMessage } from 'ai';
import { makeConversationClient } from '@vault/conversation-core';
import { ChatPane, openChatSession, withPermissions, type ChatPermissions, type ChatSession, type ConversationSwitcherProps, type Permission } from '@vault/client-core/chat';
import type { PreviewRef } from '@vault/viz-ui';
import { askOwner, callInWords, currentPermissions, setPermission, usePermissions, useWaitingCalls, type WaitingCall } from '../lib/chat.js';
import { conversationText } from '../lib/conversation-text.js';
import { currentNoteScope, setCurrentNote } from '../lib/current-note.js';
import { dataChanged, useAction, useRead, useTool } from '../lib/data.js';
import { ago, counted, money } from '../lib/format.js';
import { keysOf, KEYS_ARE_SET, makeModel } from '../lib/models.js';
import { go, href, usePlace } from '../lib/router.js';
import { curator, engine } from '../lib/server.js';
import { say, sayTrouble, wrote } from '../lib/toasts.js';
import type { NodeRow } from '../lib/types.js';
import { noteHref, openNote, useVault } from '../lib/vault.js';
import { createNamed } from '../note/create.js';
import { NotePreview } from '../note/preview.js';
import { Link } from '../ui/link.js';
import { NotePicker } from '../ui/note-picker.js';
import { Button, Dialog, Loading, Menu, Quiet, Row, Section, Trouble } from '../ui/parts.js';
import { boardSync } from './boards.js';

const conversations = makeConversationClient(engine.call);

type Listed = ConversationSwitcherProps['list'][number] & { updated_at?: string };

/** The conversations, the way the plugin's switcher is given them, as a list. */
function Conversations({ list, currentId, showArchived, archived, onSelect, onNew, onArchive, onUnarchive, onDelete, onToggleArchived }: ConversationSwitcherProps) {
  const [find, setFind] = useState('');
  const [deleting, setDeleting] = useState(false);
  const wanted = find.trim().toLowerCase();
  const rows = (list as Listed[]).filter((row) => (row.title || 'New chat').toLowerCase().includes(wanted));
  const saved = list.some((row) => row.id === currentId);
  const days = (row: Listed): number => (Date.now() - Date.parse(row.updated_at ?? '')) / 86_400_000;
  const groups = [
    { name: 'Today', rows: rows.filter((row) => days(row) < 1) }, { name: 'This week', rows: rows.filter((row) => days(row) >= 1 && days(row) < 7) },
    { name: 'Earlier', rows: rows.filter((row) => !(days(row) < 7)) },
  ];
  return (
    <nav className="wa-chats" aria-label="Conversations">
      <div className="wa-bar"><Button icon="plus" look="outline" onClick={onNew}>New chat</Button><span className="wa-spring" />
        <Menu label="This conversation and the list" icon="more" align="right" items={[
          ...(saved ? [
            archived ? { label: 'Unarchive', icon: 'undo' as const, run: () => onUnarchive?.() } : { label: 'Archive', icon: 'archive' as const, run: onArchive },
            { label: 'Delete this conversation', icon: 'trash' as const, danger: true, run: () => setDeleting(true) },
          ] : []),
          { label: 'Show archived', icon: 'eye', checked: showArchived, run: onToggleArchived },
        ]} /></div>
      {list.length > 8 && <div className="wa-bar"><input className="wa-input wa-spring" type="search" aria-label="Find a conversation" placeholder="Find a conversation" value={find} onChange={(event) => setFind(event.target.value)} /></div>}
      <div className="wa-chats-list">
        {!saved && <button type="button" className="wa-leaf is-on" aria-current="page">New chat</button>}
        {groups.map((group) => group.rows.length > 0 && (
          <div key={group.name} role="group" aria-label={group.name}><span className="wa-group">{group.name}</span>
            {group.rows.map((row) => <button key={row.id} type="button" className={`wa-leaf${row.id === currentId ? ' is-on' : ''}`} aria-current={row.id === currentId ? 'page' : undefined} onClick={() => onSelect(row.id)}>{row.title || 'New chat'}{row.archived ? <span className="wa-faint"> archived</span> : null}</button>)}</div>
        ))}
        {list.length > 0 && rows.length === 0 && <Quiet>No conversation’s title has that in it.</Quiet>}
      </div>
      {deleting && (
        <Dialog title="Delete this conversation?" onClose={() => setDeleting(false)}><div className="wa-form"><p>Its questions and answers are removed for good. Notes and memories made in it stay.</p>
          <div className="wa-actions"><Button onClick={() => setDeleting(false)}>Cancel</Button><Button look="danger" icon="trash" onClick={() => { setDeleting(false); onDelete(); }}>Delete</Button></div></div></Dialog>
      )}
    </nav>
  );
}

function WaitingCallRow({ call }: { call: WaitingCall }) {
  const id = call.args['node_id'];
  const note = useTool<{ nodes: NodeRow[] }>(engine, 'query-nodes', typeof id === 'string' ? { node_ids: [id], select: ['id', 'title'], limit: 1 } : null);
  return (
    <div className="wa-waiting-call">
      <div className="wa-row"><div className="wa-row-text"><div>{callInWords(call.tool, call.args, note.data?.nodes[0]?.title ?? undefined)}</div>
        <details><summary>{call.tool}</summary><pre className="wa-extracted">{JSON.stringify(call.args, null, 2)}</pre></details></div>
        <div className="wa-row-actions"><Button onClick={() => call.answer(false)}>Not now</Button><Button look="primary" onClick={() => call.answer(true)}>Allow</Button></div></div>
    </div>
  );
}

/** Calls the model wants to make that need a yes. */
function Waiting() {
  const calls = useWaitingCalls();
  if (calls.length === 0) return null;
  return (
    <div className="wa-waiting" role="alertdialog" aria-label="Waiting for you">
      <div className="wa-bar"><strong>Waiting for you</strong><span className="wa-spring" />{calls.length > 1 && <><Button onClick={() => { for (const call of calls) call.answer(false); }}>None of them</Button><Button look="outline" onClick={() => { for (const call of calls) call.answer(true); }}>Allow all {calls.length}</Button></>}</div>
      {calls.map((call) => <WaitingCallRow key={call.id} call={call} />)}
    </div>
  );
}

const GROUPS: ReadonlyArray<{ group: keyof ChatPermissions; label: string; note: string; needsCurator?: boolean }> = [
  { group: 'changes', label: 'Changing the vault', note: 'Notes, fields, memories, boards, types' },
  { group: 'curator', label: 'Starting Curator work', note: 'Builds and sweeps that cost money', needsCurator: true },
  { group: 'web', label: 'The web', note: 'Searching, and pages you or a search named' },
];
const CHOICES: ReadonlyArray<{ id: Permission; label: string }> = [{ id: 'ask', label: 'Ask first' }, { id: 'on', label: 'Allowed' }, { id: 'off', label: 'Off' }];

function LinkedNotes({ ids }: { ids: string[] }) {
  const read = useTool<{ nodes: NodeRow[] }>(engine, 'query-nodes', ids.length > 0 ? { node_ids: ids, select: ['id', 'title', 'file_path'], limit: Math.min(200, ids.length) } : null);
  return <>{(read.data?.nodes ?? []).map((note) => <Row key={note.id} icon="file" title={<Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title ?? note.file_path}</Link>} />)}</>;
}

/** Beside a chat: what its model may do, what it cost, and what it hangs on. */
function About({ id, session }: { id: string | null; session: { curator: boolean } }) {
  const chosen = usePermissions();
  const saved = useRead(id === null ? null : `conversation:${id}`, async () => ({ data: await conversations.get(id!), warnings: [] }));
  const spend = useTool<{ totals: { cost_usd: number; events?: number } }>(engine, 'usage-report', id === null ? null : { conversation_id: id });
  const [linking, setLinking] = useState(false);
  const { busy, error, run } = useAction();
  const conversation = saved.data;
  const save = (): void => void run(async () => {
    const title = conversation!.conversation.title || 'Chat';
    const made = await createNamed(`${title} (chat ${new Date().toLocaleDateString('en-CA')})`, conversationText(conversation!.messages as UIMessage[]));
    wrote('Saved the conversation as a note.', made.operation_id);
    openNote({ nodeId: made.node_id });
  });
  return (
    <aside className="is-side wa-rail" aria-label="This conversation">
      <Section title="What the model may do">
        <Row title="Reading your vault" note="Always on"><span className="wa-dim">On</span></Row>
        {GROUPS.filter((row) => !row.needsCurator || session.curator).map(({ group, label, note }) => (
          <Row key={group} title={<label htmlFor={`may-${group}`}>{label}</label>} note={note}>
            <select id={`may-${group}`} className="wa-select" value={chosen[group]} onChange={(event) => setPermission(group, event.target.value as Permission)}>{CHOICES.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}</select></Row>
        ))}
      </Section>
      <Section title="Spend"><Row title={spend.data ? money(spend.data.totals.cost_usd) : '…'} note={conversation ? `${counted((conversation.messages as UIMessage[]).filter((message) => message.role === 'user').length, 'question')} · last used ${ago(conversation.conversation.updated_at)}` : 'Not saved yet'} /></Section>
      {conversation && (
        <Section title="Linked notes" actions={<Button icon="link" onClick={() => setLinking(true)}>Link a note…</Button>}>
          {conversation.linked_docs.length === 0 ? <Quiet>None. A linked note opens this conversation when you chat from it.</Quiet> : <LinkedNotes ids={conversation.linked_docs} />}
        </Section>
      )}
      {conversation && <Section title="Keep it"><Row title="Save as a note" note="The questions and answers, without the tool calls"><Button look="outline" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</Button></Row>{error && <Trouble>{error}</Trouble>}</Section>}
      {linking && <NotePicker title="Link a note to this conversation" placeholder="Part of its name" onClose={() => setLinking(false)} onPick={(note) => {
        setLinking(false);
        void conversations.linkToDoc(id!, note.id).then((done) => { if (!done) throw new Error('The Engine did not link it.'); say(`Linked to “${note.title}”.`); dataChanged(); }).catch(sayTrouble);
      }} />}
    </aside>
  );
}

export default function ChatPage() {
  const place = usePlace();
  const { session, map, settings } = useVault();
  const asked = place.parts[1];
  const about = place.query.get('about');
  const [chat, setChat] = useState<ChatSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewRef | null>(null);
  const [aboutReady, setAboutReady] = useState(about === null);
  const keys = useMemo(() => keysOf(session), [session]);
  const able = Object.keys(keys).length > 0;
  const settled = settings.data !== undefined || settings.error !== null;

  // "Ask about this note": it becomes the note the chat is about before the pane reads which one that is.
  useEffect(() => {
    if (!about) return;
    engine.run<{ id: string; title: string | null; file_path: string }>('get-node', { node_id: about, include_embeds: false })
      .then(({ data }) => setCurrentNote({ id: data.id, title: data.title ?? data.file_path, path: data.file_path }), sayTrouble)
      .finally(() => setAboutReady(true));
  }, [about]);

  const open = useCallback(async () => {
    setError(null);
    try {
      const curators = new Set(session.curator ? (await curator.listTools().catch(() => [])).map((tool) => tool.name) : []);
      setChat(await openChatSession({
        engine, ...(curators.size > 0 ? { curator } : {}), vault: map.vault, keys, makeModel: (entry) => makeModel(entry, session), service: 'chat-web', modelName: 'web app chat',
        guardTools: (tools, abortSignal) => withPermissions(tools, { permissions: currentPermissions, isCurators: (tool) => curators.has(tool), ask: askOwner }, abortSignal),
      }));
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }, [session, keys, map.vault]);
  useEffect(() => { if (able && settled && !chat) void open(); }, [able, settled, chat, open]);

  const onShown = useCallback((id: string) => { setShown(id); go(href('chat', id), { replace: true }); }, []);
  return (
    <div className="wa-page is-full">
      <header className="wa-head"><h1>Chat</h1><span className="wa-dim">With your notes, on the models set in Settings</span></header>
      <div className="wa-split">
        <div className="is-body wa-chat">
          {!able ? <Quiet>Chat needs a model. Put a provider’s key (Fireworks, Anthropic, OpenRouter or OpenAI) in {KEYS_ARE_SET} and restart the Engine.</Quiet>
            : error ? <Trouble retry={() => void open()}>{error}</Trouble>
              : !chat || !aboutReady ? <Loading>Opening chat…</Loading>
                : <ChatPane {...chat} docScope={currentNoteScope} boardSync={boardSync} newBoardName={() => 'Chat board'} onOpenPreview={setPreview} notify={say} {...(asked && !about ? { openId: asked } : {})} onShown={onShown} onSaved={dataChanged} Switcher={Conversations} beforeComposer={<Waiting />} />}
        </div>
        {preview ? <NotePreview key={JSON.stringify(preview)} target={preview} onOpen={setPreview} onClose={() => setPreview(null)} /> : able && <About id={shown} session={session} />}
      </div>
    </div>
  );
}
