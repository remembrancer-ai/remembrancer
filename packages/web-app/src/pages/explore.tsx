import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addCard, makeBoardClient } from '@vault/board-core';
import { BoardComposer, queryViewPresets } from '@vault/client-core/boards';
import { namedFields, parseBoardCardSpec, VIZ_KINDS, vizQueryArgs, VizCard, type BoardCardSpec, type PreviewRef, type ViewVocabulary, type VizKind, type VizSpec } from '@vault/viz-ui';
import { NewNote } from '../note/dialogs.js';
import { NotePreview } from '../note/preview.js';
import { useAction } from '../lib/data.js';
import { useInterpret } from '../lib/interpret.js';
import { go, href, usePlace } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { say } from '../lib/toasts.js';
import { useVault } from '../lib/vault.js';
import { Icon, type Glyph } from '../ui/icon.js';
import { useBoardPicker } from '../ui/board-picker.js';
import { Button, Trouble } from '../ui/parts.js';

const KINDS: ReadonlyArray<{ kind: VizKind; label: string; icon: Glyph }> = [
  { kind: 'table', label: 'Table', icon: 'table' }, { kind: 'kanban', label: 'Kanban', icon: 'kanban' },
  { kind: 'list', label: 'List', icon: 'list' }, { kind: 'calendar', label: 'Calendar', icon: 'calendar' },
];

/** A view of a query, unlike a note, overview or spend card. */
const isView = (spec: BoardCardSpec): spec is VizSpec => (VIZ_KINDS as readonly string[]).includes(spec.kind);

/** A view as an address holds it, so a view can be linked to and Back returns to it. */
export function viewFromAddress(text: string | null): VizSpec | null {
  if (!text) return null;
  try {
    const spec = parseBoardCardSpec(JSON.parse(text));
    return spec && isView(spec) ? spec : null;
  } catch { return null; }
}

/** The tool call behind a view, as an AI caller would write it. */
export function queryText(spec: VizSpec, vocabulary: ViewVocabulary): string {
  return `query-nodes ${JSON.stringify(vizQueryArgs(spec, vocabulary), null, 1).replace(/\n\s*/g, ' ')}`;
}

export default function Explore() {
  const place = usePlace();
  const { map: { vault } } = useVault();
  const type = place.query.get('type');
  const address = place.query.get('view');
  const spec = useMemo<VizSpec>(() => {
    const given = viewFromAddress(address);
    if (given) return given;
    const kind = type ?? vault.taskType;
    const fields = kind !== null && kind === vault.taskType ? namedFields(vault.taskStatusField, vault.priorityField, vault.dueField) : [];
    return { kind: 'table', title: '', query: kind ? { types: [kind], limit: 50 } : { limit: 50, sort_by: 'file_mtime', sort_order: 'desc' }, display_fields: fields };
  }, [address, type, vault]);
  const show = useCallback((next: VizSpec, replace = true) => go(href('explore', { view: JSON.stringify(next) }), { replace }), []);

  const kindShown = (spec.query.types as string[] | undefined)?.[0];
  const [preview, setPreview] = useState<PreviewRef | null>(null);
  const [describing, setDescribing] = useState(false);
  const [creating, setCreating] = useState(false);
  const interpret = useInterpret();
  const { choose, dialog } = useBoardPicker();
  const { error, run } = useAction();
  const boards = useMemo(() => makeBoardClient(engine.call), []);
  const latest = useRef(spec);
  latest.current = spec;

  // A new list of kinds may need fields the last one had no use for: a kanban groups by the task status.
  const presets = useMemo(() => queryViewPresets(vault), [vault]);
  const layout = (kind: VizKind): void => {
    const preset = presets.find((candidate) => candidate.key === kind)?.spec();
    const grouped = kind === 'kanban' && !spec.group_by && preset && 'group_by' in preset ? { group_by: preset.group_by } : {};
    show({ ...spec, ...grouped, kind }, false);
  };
  const saveToBoard = (): void => void run(async () => {
    const list = await boards.list();
    const choice = await choose(list);
    if (!choice) return;
    const board = choice.kind === 'existing' ? await boards.get(choice.id) : null;
    if (choice.kind === 'existing' && !board) throw new Error('That board was deleted. Choose another.');
    const cards = addCard(board?.cards ?? [], latest.current, () => crypto.randomUUID());
    await boards.save({ ...(board ? { id: board.id } : {}), name: choice.name, cards });
    say(`Added to the board “${choice.name}”.`);
  });
  // `?new=1` asks once: it is taken out of the address, so closing the dialog leaves it closed.
  const asked = place.query.get('new') === '1';
  useEffect(() => {
    if (!asked) return;
    setCreating(true);
    go(href('explore', { type: type ?? undefined, view: address ?? undefined }), { replace: true });
  }, [asked, type, address]);

  return (
    <div className="wa-page is-full">
      <header className="wa-head">
        <h1>Explore</h1><span className="wa-spring" />
        {KINDS.map(({ kind, label, icon }) => <Button key={kind} icon={icon} pressed={spec.kind === kind} onClick={() => layout(kind)}>{label}</Button>)}
        {interpret && <Button icon="sparkles" look="outline" onClick={() => setDescribing(!describing)} aria-expanded={describing}>Describe a view…</Button>}
        <Button icon="plus" look="outline" onClick={() => setCreating(true)}>New note</Button>
      </header>
      {describing && interpret && (
        <BoardComposer interpret={interpret} scope={{ cardId: 'explore', title: spec.title || 'this view', spec }} onClearScope={() => setDescribing(false)} onClose={() => setDescribing(false)}
          onCreate={(next) => { if (isView(next)) show(next, false); }} onTweak={(_id, next) => { if (isView(next)) show(next, false); }} stayScopedAfterTweak
          onBoardOps={() => null} onBoardPlan={async () => { throw new Error('Describe one view here. Boards make several at once.'); }} onRevert={() => history.back()} revert={null} boardCards={[]} boardKey={null} />
      )}
      {error && <Trouble>{error}</Trouble>}
      <div className="wa-split">
        <div className="is-body wa-explore">
          <VizCard spec={spec} presentation="pane" onSpecChange={(next) => show(next)} onOpenPreview={setPreview} />
          <details className="wa-query"><summary><Icon name="right" size={14} />Query behind this view<span className="wa-spring" />
            <Button icon="boards" onClick={(event) => { event.preventDefault(); saveToBoard(); }}>Save to board…</Button>
            <Button icon="link" onClick={(event) => { event.preventDefault(); void navigator.clipboard.writeText(queryText(spec, vault)).then(() => say('Query copied.')); }}>Copy</Button></summary>
            <pre className="wa-mono">{queryText(spec, vault)}</pre></details>
        </div>
        {preview && <NotePreview key={JSON.stringify(preview)} target={preview} onOpen={setPreview} onClose={() => setPreview(null)} />}
      </div>
      {dialog}
      {creating && <NewNote {...(kindShown ? { type: kindShown } : {})} onClose={() => setCreating(false)} onCreated={(id) => { setPreview({ nodeId: id }); }} />}
    </div>
  );
}
