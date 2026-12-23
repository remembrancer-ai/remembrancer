import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { factDay, timeText } from '../lib/format.js';
import { href } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import type { NodeRow } from '../lib/types.js';
import { noteHref } from '../lib/vault.js';
import { Link } from '../ui/link.js';
import { Button, Menu, Pair, Pill, Row, Section, Shown, type MenuItem } from '../ui/parts.js';
import { EditMemory, EndFact, PutAway } from './dialogs.js';
import { expire, reasonText, sourceText, standing, subjectArgs, update, wordText, type FullMemory, type Memory, type MemoryChange, type MemorySource } from './memory.js';
import { EditSubjects } from './subjects.js';

/** Where a memory was drawn from. */
function CameFrom({ memory }: { memory: Memory }) {
  const id = memory.evidence_kind === 'note' ? memory.evidence_node_id : null;
  const read = useTool<{ nodes: NodeRow[] }>(engine, 'query-nodes', id ? { node_ids: [id], limit: 1 } : null);
  const said = memory.source === 'owner' ? 'written by you' : `noted by ${sourceText(memory.source)}`;
  if (id) return <>{read.data?.nodes[0] ? <Link className="wa-link" to={noteHref({ nodeId: id })}>{read.data.nodes[0].title ?? read.data.nodes[0].file_path}</Link> : read.data ? 'A note that is gone' : 'A note'}<span className="wa-dim"> · {said}</span></>;
  const conversation = memory.evidence_kind === 'conversation' ? memory.evidence_ref?.split('#')[0] : undefined;
  if (conversation && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(conversation)) return <><Link className="wa-link" to={href('chat', conversation)}>A conversation</Link><span className="wa-dim"> · {said}</span></>;
  return <>{said.charAt(0).toUpperCase() + said.slice(1)}</>;
}

/** What a source says, in its own words, and who said it there. */
function InItsWords({ source }: { source: MemorySource | undefined }) {
  if (!source?.quote) return null;
  const by = source.said_by && source.said_by !== 'the note' ? source.said_by === 'the owner' ? 'you' : source.said_by : null;
  return <div className="wa-dim">“{source.quote}”{by && ` (${by})`}</div>;
}

/** What the nightly check did with it, and what that rests on. */
function checkedWords({ previous, reason }: MemoryChange): string {
  const did: Record<string, string> = {
    ended: 'Ended', repeat: 'Found a repeat', removed: 'Retired', asked: 'Left for you to answer', stands: 'Found right', reworded: 'Reworded', corrected: 'Corrected', changed: 'Brought up to date', undone: 'Left as it is',
  };
  return `${did[String(previous['outcome'])] ?? 'Checked'} by the nightly check${reason ? `: ${reason}` : ''}`;
}

function changeWords(change: MemoryChange): string {
  if (change.change === 'ended') return `Ended${change.reason ? `: ${reasonText(change.reason)}` : ''}`;
  if (change.change === 'reactivated') return 'Brought back';
  if (change.change === 'owner') return 'You ruled on it';
  if (change.change === 'checked') return checkedWords(change);
  const what = Object.keys(change.previous).map((name) => (name === 'category' ? 'kind' : name === 'subjects' ? 'who it is about' : name === 'always_show' ? 'whether chats always see it' : name));
  return `Changed ${what.join(' and ') || 'details'}`;
}

/** What only the owner can settle: the question as the check worded it, and what it rests on. */
function questionWords({ open_question: question, owner_word: word }: FullMemory): string {
  if (!question) return '';
  const found = question.says === '' ? '' : `${word ? 'Something newer says otherwise' : 'What was found'}: “${question.says}”`;
  return [question.ask ?? (word ? '' : 'Is this right?'), found].filter((text) => text !== '').join(' ');
}

/** One memory in full, with what can be done to it. */
export function MemoryDetails({ id, onShow, onClose }: { id: number; onShow: (id: number) => void; onClose: () => void }) {
  const read = useTool<FullMemory>(engine, 'get-memory', { id, include_lineage: true, include_history: true });
  const [dialog, setDialog] = useState<'edit' | 'end' | 'retire' | 'purge' | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <Shown read={read}>{(memory) => {
      const state = standing(memory);
      const live = memory.expired_at === null;
      const bringBack = (): void => { expire(memory.id, { reason: 'reactivated', reactivate: true }).then(() => wrote('It holds again.'), sayTrouble); };
      const stillRight = (): void => { setSaving(true); update(memory.id, {}).then(() => wrote(memory.owner_word ? 'Kept as you said it.' : 'Kept. It is your word now.'), sayTrouble).finally(() => setSaving(false)); };
      const always = (on: boolean): void => { update(memory.id, { always_show: on }).then(() => wrote(on ? 'Every chat sees it now.' : 'Chats see it when a question needs it.'), sayTrouble); };
      const question = memory.open_question;
      const items: MenuItem[] = [
        ...(live && memory.invalid_at === null ? [{ label: 'No longer true…', icon: 'clock' as const, run: () => setDialog('end') }] : []),
        ...(memory.always_show ? [{ label: 'Stop always showing it', icon: 'chat' as const, run: () => always(false) }] : live && memory.invalid_at === null ? [{ label: 'Always show it to chats', icon: 'chat' as const, run: () => always(true) }] : []),
        ...(!live || memory.invalid_at !== null ? [{ label: live ? 'It is still true' : 'Bring it back', icon: 'undo' as const, run: bringBack }] : []),
        ...(live ? [{ label: 'Retire…', icon: 'archive' as const, run: () => setDialog('retire') }] : []),
        { label: 'Erase for good…', icon: 'trash', danger: true, run: () => setDialog('purge') },
      ];
      const versions = memory.lineage.filter((version) => version.id !== memory.id);
      return (
        <>
          <div className="wa-bar"><Pill tone={state.tone}>{state.text}</Pill><span className="wa-spring" />
            {live && <Button icon="pencil" onClick={() => setDialog('edit')}>Edit</Button>}<Menu icon="more" label="More" align="right" items={items} /><Button icon="close" label="Close" onClick={onClose} /></div>
          <p className="wa-memory-text">{memory.content}</p>
          {question && <div className="wa-card" role="note"><p>{questionWords(memory)}{question.memory_id !== undefined && <> <button type="button" className="wa-link" onClick={() => onShow(question.memory_id!)}>Look at it</button></>}</p>
            <div className="wa-actions is-start">{memory.invalid_at === null
              ? <><Button disabled={saving} onClick={stillRight}>Still right</Button><Button disabled={saving} onClick={() => setDialog('end')}>No longer true…</Button></>
              : <><Button disabled={saving} onClick={stillRight}>It is over</Button><Button disabled={saving} onClick={bringBack}>It is still true</Button></>}</div></div>}
          <dl className="wa-pairs">
            <Pair name="About"><EditSubjects value={memory.subjects ?? []} disabled={!live || saving} onChange={(next) => { setSaving(true); update(memory.id, { subjects: subjectArgs(next) }).then(() => wrote('Who it is about changed.'), sayTrouble).finally(() => setSaving(false)); }} /></Pair>
            <Pair name="True from">{factDay(memory.valid_at ?? memory.created_at)}{typeof memory.metadata?.['true_since'] === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(memory.metadata['true_since']) && <span className="wa-dim"> · “{memory.metadata['true_since']}”</span>}</Pair>
            <Pair name="True until">{memory.invalid_at ? factDay(memory.invalid_at) : live ? 'Still true' : '—'}</Pair>
            {memory.owner_word && <Pair name="Your word">{wordText(memory.owner_word)}</Pair>}
            <Pair name="Kind">{memory.category ?? '—'}</Pair>
            {memory.always_show && live && memory.invalid_at === null && <Pair name="Shown to">Every chat, whatever is asked</Pair>}
            <Pair name="Recorded">{timeText(memory.created_at)}</Pair>
            <Pair name="Came from"><CameFrom memory={memory} /><InItsWords source={memory.sources?.[0]} /></Pair>
            {memory.sources && memory.sources.length > 1 && <Pair name="Also said in">{memory.sources.slice(1).map((source, i) => <div key={i}>
              {source.node_id && source.title ? <Link className="wa-link" to={noteHref({ nodeId: source.node_id })}>{source.title}</Link> : source.kind === 'conversation' ? 'A conversation' : 'A note that is gone'}<InItsWords source={source} />
            </div>)}</Pair>}
            {memory.expired_at && <Pair name="Put away">{timeText(memory.expired_at)}{memory.expire_reason && <span className="wa-dim"> · {reasonText(memory.expire_reason)}</span>}</Pair>}
            {memory.superseded_by !== null && <Pair name="Replaced by"><button type="button" className="wa-link" onClick={() => onShow(memory.superseded_by!)}>Memory {memory.superseded_by}</button></Pair>}
            {memory.changed_by && <Pair name="Changed by">{memory.changed_by}</Pair>}
          </dl>
          {versions.length > 0 && <Section title="Other versions">{versions.map((version) => <Row key={version.id} title={<button type="button" className="wa-link" onClick={() => onShow(version.id)}>{version.content}</button>} note={`${factDay(version.valid_at ?? version.created_at)} · ${standing(version).text}`} />)}</Section>}
          {memory.history.length > 0 && <Section title="Changes">{memory.history.map((change, i) => <Row key={i} title={changeWords(change)} note={timeText(change.changed_at)} />)}</Section>}
          {dialog === 'edit' && <EditMemory memory={memory} onClose={() => setDialog(null)} onSaved={onShow} />}
          {dialog === 'end' && <EndFact memory={memory} onClose={() => setDialog(null)} />}
          {(dialog === 'retire' || dialog === 'purge') && <PutAway memory={memory} how={dialog} onClose={() => setDialog(null)} onDone={dialog === 'purge' ? onClose : () => {}} />}
        </>
      );
    }}</Shown>
  );
}
