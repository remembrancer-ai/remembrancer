import { useCallback, useEffect, useRef, useState } from 'react';
import { MergeUnsure, NotesChanged, type MergeApi, type MergeDone, type MergePreview } from './merge-client.js';

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** A list in words: "a, b and c". */
const words = (items: readonly string[]): string =>
  (items.length <= 1 ? items[0] ?? '' : `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A field's value, to read. */
function shown(value: unknown): string {
  if (Array.isArray(value)) return value.map(shown).join(', ');
  return value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** What the merge does besides the fields that differ and the wikis, a line each. */
function changes(p: MergePreview, gone: string, kept: string): string[] {
  const { memories, board_links: boards, conversation_links: chats, transcripts } = p.moved;
  const moved = [...(memories > 0 ? [plural(memories, 'memory', 'memories')] : []), ...(boards > 0 ? [plural(boards, 'board link')] : []),
    ...(chats > 0 ? [plural(chats, 'chat link')] : []), ...(transcripts > 0 ? [plural(transcripts, 'transcript')] : [])];
  return [
    { added: p.newLines === undefined ? `Its text is added to “${kept}”.` : `${plural(p.newLines, 'line')} of its text ${p.newLines === 1 ? 'is' : 'are'} new, and ${p.newLines === 1 ? 'is' : 'are'} added to “${kept}”. The rest is there already.`,
      same: `“${kept}” has all of its text already, so nothing is added.`, none: 'It has no text to add.' }[p.text],
    ...(p.gains.length > 0 ? [`“${kept}” also gets its ${words(p.gains)}.`] : []),
    ...(p.types.length > 0 ? [`“${kept}” also gets the ${p.types.length === 1 ? 'type' : 'types'} ${words(p.types)}.`] : []),
    ...(p.alias ? [`“${kept}” gets the alias “${gone}”, so the old name still finds it.`] : []),
    ...(moved.length > 0 ? [`${words(moved)} ${memories + boards + chats + transcripts === 1 ? 'moves' : 'move'} to “${kept}”.`] : []),
  ];
}

type Phase =
  | { at: 'checking' }
  | { at: 'blocked'; why: string }
  | { at: 'ready' | 'merging'; preview: MergePreview; note?: string }
  | { at: 'unsure' }
  | { at: 'done' | 'undoing'; done: MergeDone; preview: MergePreview; changed: string[]; error?: string }
  | { at: 'undone'; preview: MergePreview; changed: string[] };

export interface MergeNotesProps {
  api: MergeApi;
  /** The title of the note that goes away, and of the one that stays. */
  gone: string;
  kept: string;
  /** The leaving note is a project: a wiki it passes on has to be set up again for the kept one. */
  project: boolean;
  onClose(): void;
  onOpenKept(): void;
  /** How the merge can still be undone once this is closed, as a sentence. */
  undoLater: string;
  /** A merge or an undo is on its way: closing now would lose its answer, and the undo with it. */
  onBusy(busy: boolean): void;
}

/**
 * "Merge this note into…" (#883): what Engine's merge would do, a choice for each field that
 * differs, the merge on confirm, and its undo.
 */
export function MergeNotes({ api, gone, kept, project, undoLater, onClose, onOpenKept, onBusy }: MergeNotesProps) {
  const [phase, setPhase] = useState<Phase>({ at: 'checking' });
  /** Fields that take the leaving note's value. */
  const [take, setTake] = useState<readonly string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);
  const show = useCallback((next: Phase) => { if (alive.current) setPhase(next); }, []);

  const check = useCallback(async (note?: string) => {
    show({ at: 'checking' });
    try {
      const preview = await api.preview();
      show({ at: 'ready', preview, ...(note === undefined ? {} : { note }) });
    } catch (error) { show({ at: 'blocked', why: messageOf(error) }); }
  }, [api, show]);

  useEffect(() => {
    alive.current = true;
    heading.current?.focus();
    void check();
    return () => { alive.current = false; };
  }, [check]);

  const merge = async (preview: MergePreview) => {
    show({ at: 'merging', preview });
    onBusy(true);
    try {
      const done = await api.merge(take);
      show({ at: 'done', done, preview, changed: [] });
    } catch (error) {
      if (error instanceof MergeUnsure) show({ at: 'unsure' });
      else if (error instanceof NotesChanged) await check(error.message);
      else show({ at: 'ready', preview, note: messageOf(error) });
    } finally { onBusy(false); }
  };

  const undo = async (from: { done: MergeDone; preview: MergePreview; changed: string[] }) => {
    show({ at: 'undoing', ...from });
    onBusy(true);
    try {
      const { undone, changed } = await api.undo(from.done.operationId, from.changed.length > 0);
      show(undone ? { at: 'undone', preview: from.preview, changed } : { at: 'done', ...from, changed });
    } catch (error) { show({ at: 'done', ...from, error: messageOf(error) }); } finally { onBusy(false); }
  };

  const title = {
    checking: `Merge “${gone}” into “${kept}”?`, ready: `Merge “${gone}” into “${kept}”?`, merging: `Merge “${gone}” into “${kept}”?`,
    blocked: `Can't merge “${gone}” into “${kept}”`, unsure: 'Did the merge go through?',
    done: `“${gone}” is now part of “${kept}”`, undoing: `“${gone}” is now part of “${kept}”`, undone: 'The merge is undone',
  }[phase.at];
  const open = phase.at === 'ready' || phase.at === 'merging' ? phase : null;
  const after = phase.at === 'done' || phase.at === 'undoing' ? phase : null;

  return <section className="vp-dialog vm-merge" aria-label="Merge nodes">
    <h2 ref={heading} tabIndex={-1}>{title}</h2>
    {phase.at === 'checking' && <p role="status" className="vp-hint">Checking…</p>}
    {phase.at === 'blocked' && <p role="alert">{phase.why}</p>}
    {phase.at === 'unsure' && <p role="alert">
      Engine didn't answer, so the merge may or may not have happened. If “{gone}” is gone from your vault, it did.
    </p>}

    {open && <>
      {open.note && <p role="alert">{open.note}</p>}
      <p className="vp-lede">“{gone}” is removed, and “{kept}” stays.</p>
      <ul className="vm-changes">
        <li>{open.preview.links.notes === 0 ? 'No other node links to it.'
          : `${plural(open.preview.links.notes, 'node')} that ${open.preview.links.notes === 1 ? 'links' : 'link'} to it will link to “${kept}”.`}</li>
        {changes(open.preview, gone, kept).map(line => <li key={line}>{line}</li>)}
      </ul>
      {open.preview.links.examples.length > 0 && <details>
        <summary>Show them</summary>
        <ul className="vm-notes">{open.preview.links.examples.map(note => <li key={note.id}>{note.title}</li>)}
          {open.preview.links.notes > open.preview.links.examples.length
            && <li>and {(open.preview.links.notes - open.preview.links.examples.length).toLocaleString()} more</li>}</ul>
      </details>}
      {open.preview.links.left.length > 0 && <p role="alert">
        {plural(open.preview.links.left.length, 'link')} can't be changed, because Engine doesn't accept a value in the node:{' '}
        {words(open.preview.links.left.map(({ path, field }) => `${field} in ${path}`))}.
      </p>}

      {open.preview.conflicts.length > 0 && <div className="vm-differ">
        <h3>Which value should “{kept}” have?</h3>
        {open.preview.conflicts.map(({ field, kept: mine, gone: theirs }) => <fieldset key={field} disabled={phase.at === 'merging'}>
          <legend>{field}</legend>
          <label><input type="radio" name={`merge-${field}`} checked={!take.includes(field)}
            onChange={() => setTake(take.filter(other => other !== field))} />{shown(mine)}</label>
          <label><input type="radio" name={`merge-${field}`} checked={take.includes(field)}
            onChange={() => setTake([...take, field])} />{shown(theirs)} <span className="vp-hint">from “{gone}”</span></label>
        </fieldset>)}
      </div>}

      {open.preview.wiki.removed.length > 0 && <div className="vm-wiki">
        <h3>Wiki pages that are deleted</h3>
        <p className="vp-hint">“{kept}” has its own wiki or dossier. Rebuild it afterwards to include what “{gone}” had.</p>
        <ul>{open.preview.wiki.removed.map(page => <li key={page.id}>{page.title}
          {(page.pinned || page.own_text) && <strong>
            {' '}({words([...(page.pinned ? ['pinned'] : []), ...(page.own_text ? ['has text outside the generated sections'] : [])])})
          </strong>}</li>)}</ul>
        {open.preview.wiki.links_left > 0 && <p className="vp-hint">
          {plural(open.preview.wiki.links_left, 'node')} {open.preview.wiki.links_left === 1 ? 'links' : 'link'} to one of these pages. Those links will stop working.
        </p>}
      </div>}
      {open.preview.wiki.moved.length > 0 && <p>
        Its wiki ({plural(open.preview.wiki.moved.length, 'page')}) becomes the wiki of “{kept}”.
        {project && ` It isn't updated again until you run “Create project wiki” on “${kept}”.`}
      </p>}
      {phase.at === 'merging' ? <p role="status" className="vp-hint">Merging…</p>
        : <p className="vp-hint">Nothing has changed yet. You can undo the merge afterwards.</p>}
    </>}

    {after && <>
      <p role="status" className="vp-lede">{after.done.notes === 0 ? 'No other node had to change.' : `${plural(after.done.notes, 'node')} now ${after.done.notes === 1 ? 'links' : 'link'} to “${kept}”.`}</p>
      {after.done.warnings.map(warning => <p key={warning} role="alert">{warning}</p>)}
      {after.error && <p role="alert">{after.error}</p>}
      {after.changed.length > 0 && <p role="alert">
        Changed since the merge: {words(after.changed)}. Undoing now leaves {after.changed.length === 1 ? 'that node as it is' : 'those nodes as they are'} and
        puts everything else back. It can only be undone once.
      </p>}
      <p className="vp-hint">{phase.at === 'undoing' ? 'Undoing…' : undoLater}</p>
    </>}
    {phase.at === 'undone' && <p role="status" className="vp-lede">
      “{gone}” is back, and so are the links to it.
      {phase.changed.length > 0 && ` Left as ${phase.changed.length === 1 ? 'it was' : 'they were'}: ${words(phase.changed)}.`}
      {Object.values(phase.preview.moved).some(n => n > 0) && ` What Engine had moved to “${kept}” (memories, boards, chats, transcripts) stays there.`}
    </p>}

    <div className="vp-dialog-buttons">
      {phase.at === 'blocked' && <button onClick={() => void check()}>Check again</button>}
      {after && <button disabled={phase.at === 'undoing'} onClick={() => void undo(after)}>{after.changed.length > 0 ? 'Undo the rest' : 'Undo'}</button>}
      <button disabled={phase.at === 'merging' || phase.at === 'undoing'} onClick={onClose}>{open || phase.at === 'checking' ? 'Cancel' : 'Close'}</button>
      {open && <button className="mod-cta" disabled={phase.at === 'merging'} onClick={() => void merge(open.preview)}>Merge nodes</button>}
      {after && <button className="mod-cta" disabled={phase.at === 'undoing'} onClick={onOpenKept}>Open “{kept}”</button>}
    </div>
  </section>;
}
