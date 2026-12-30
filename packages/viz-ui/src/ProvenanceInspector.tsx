import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { DossierApi, ProvenanceInputMetadata, WikiControlApi } from '@vault/query-core';
import { useProvenanceInspector, type DossierKind, type FindWiki, type NoteKind } from './use-provenance-inspector.js';
import { useWikiChanges, useWikiStatus, wikiState, WikiSection, type RowState } from './WikiSection.js';
import { DossierSection, dossierPageState, dossierState, useDossierNews, useDossierStatus } from './DossierSection.js';
import { shortDay } from './wiki-build-text.js';
import { FailureDetails } from './FailureDetails.js';
import { PagesBuiltFrom } from './PagesBuiltFrom.js';
import type { ImpactCandidate } from './use-source-impact-review.js';
import { Icon, type IconName } from './icon.js';
import {
  currentProvenanceLabels,
  dependencyCoverageLabels,
  type InspectorTarget,
  type ReadState,
} from './provenance-inspector.js';
import {
  diffBuilds,
  friendlyTime,
  groupSources,
  inBuildOrder,
  internalInputLabel,
  linesMentioning,
  memoryText,
  plural,
  readsSource,
  sourceStatusLabels,
  sourceUse,
  sourceUseLabels,
  sourceUseOrigins,
  type BuildDiff,
  type SourceRow,
} from './provenance-sources.js';

export type ProvenanceInspectorProps = {
  onRefreshHome?: (outputRevisionId: string, namespace: string) => void;
  /** Rebuild the whole wiki this page belongs to. */
  onRebuildWiki?: (project: string) => void;
  /** Which registered wiki has a root note, so the panel can show the wiki a note belongs to (#545),
   *  whether or not the page has build records (#425, #544). */
  findWiki?: FindWiki;
  /** The wiki's status, and pausing or resuming it (#545). Without it, the panel shows no wiki controls. */
  wikiApi?: WikiControlApi;
  /** Open the setting that turns nightly builds on or off for every wiki (#1081). */
  onOpenNightlySetting?: () => void;
  /** Changed by the host to read the page, its wiki and its dossier again, as after a rebuild dialog closes. */
  statusKey?: number;
  /** Offered on a note that isn't part of a wiki, when the host can start one from it. */
  onCreateProjectWiki?: () => void;
  onCreateTopicWiki?: () => void;
  /** Which notes can have a dossier (#554), by their kinds: the host reads its vault map. */
  dossierKind?: DossierKind;
  /** A dossier's builds and today's budget (#554). Without it, the panel names a dossier but can't show its status. */
  dossierApi?: DossierApi;
  /** Build or rebuild a person's or company's dossier: the host shows build-dossier's free check, then the paid build. */
  onBuildDossier?: (subject: { nodeId: string; title: string }) => void;
  target: InspectorTarget | null;
  targetError: string | null;
  connectionKey: number;
  hasInspectionTool: boolean;
  /** Engine has find-affected-outputs: the panel offers "Pages built from this note". */
  hasImpactTool?: boolean;
  /** Changed by the host to open "Pages built from this note" and bring it into view. */
  focusImpact?: number;
  /** Show the build a page was built from, from "Pages built from this note". */
  onReviewBuild?: (candidate: ImpactCandidate, namespace: string | null) => void;
  /** The note to go back to, after following a page from "Pages built from this note". */
  backTo?: string | null;
  onBack?: () => void;
  /** The host follows the active note unless the panel is pinned. */
  pinned?: boolean;
  onTogglePin?: () => void;
  expectedNamespace?: string;
  preferredOutputId?: string;
  highlightInputIds?: readonly string[];
  onOpenNode: (
    nodeId: string,
    isCurrent?: () => boolean,
  ) => Promise<void>;
};

type Inspector = ReturnType<typeof useProvenanceInspector>;

const omissionLabels: Record<string, string> = {
  note_read_count_cap:
    'A build reads a limited number of nodes. The others were only listed, or left out.',
  task_bucket_count_cap: 'Long task lists were shortened.',
  node_field_count_cap: 'Some fields of nodes with many fields were left out.',
  memory_limit: 'A dossier reads a limited number of memories: rules and preferences first, then the newest. Older ones were left out.',
  source_body_unavailable: 'One node couldn’t be read, so only its title was used.',
};

/** The kicker's icon for a dossier's subject, by its kind. */
const kindIcon = (kind: NoteKind): IconName => (kind.kind === 'person' ? 'b-user' : kind.kind === 'company' ? 'b-building' : 'b-file');

function ReadNotice({
  page,
  loadingText = 'Loading…',
}: {
  page: ReadState<unknown>;
  loadingText?: string;
}) {
  return (
    <>
      {page.loading && <p role="status" className="vp-hint">{loadingText}</p>}
      {page.error && (
        <p role="alert" className="vp-hint">
          {page.error}
          {page.stale ? ' These are the details from before.' : ''}
        </p>
      )}
      {page.warnings.map((w, i) => (
        <p key={i} role="status" className="vp-hint">
          {w.message}
        </p>
      ))}
    </>
  );
}

function Group({
  title,
  count,
  hint,
  defaultOpen = false,
  onOpen,
  children,
}: {
  title: string;
  count: number;
  hint?: string;
  defaultOpen?: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const opened = useRef(false);
  const notifyOpen = (open: boolean) => {
    if (open && !opened.current) {
      opened.current = true;
      onOpen?.();
    }
  };
  useEffect(() => {
    if (defaultOpen) notifyOpen(true);
    // Only the initial default matters; later toggles go through onToggle.
  }, []);
  if (count === 0) return null;
  return (
    <details
      className="vp-group"
      open={defaultOpen || undefined}
      onToggle={(event) => notifyOpen(event.currentTarget.open)}
    >
      <summary>
        <Icon name="b-chevron-down" className="vp-chev" />
        <span>{title}</span> <span className="vp-count">{count}</span>
      </summary>
      {hint && <p className="vp-hint">{hint}</p>}
      {children}
    </details>
  );
}

/** Paged retained text for one input, read through the inspector's text reader. */
function FullText({ state, inputId }: { state: Inspector; inputId: string }) {
  if (state.selectedInputId !== inputId) return null;
  return (
    <div className="vp-excerpt">
      <ReadNotice page={state.text} loadingText="Loading the text…" />
      {state.text.data?.segments.map((s, i) => (
        <pre key={i} className="vp-input-text">
          {s.text}
        </pre>
      ))}
      {state.text.data && state.text.data.availability !== 'retained' && (
        <p className="vp-hint">The saved text is {state.text.data.availability}.</p>
      )}
      <div className="vp-actions">
        {state.canPreviousText && (
          <button disabled={state.text.loading} onClick={state.previousText}>
            Previous part
          </button>
        )}
        {state.text.data?.next_cursor && (
          <button disabled={state.text.loading} onClick={state.nextText}>
            Show more
          </button>
        )}
        {state.text.error && (
          <button onClick={() => state.selectInput(inputId)}>Try again</button>
        )}
      </div>
    </div>
  );
}

/** For a source that was only listed: the line(s) of each list that mention it. */
function ListedExcerpts({ state, row }: { state: Inspector; row: SourceRow }) {
  return (
    <div className="vp-excerpt">
      {row.inputs.map((input) => {
        const snippet = state.snippets[input.id];
        const origin = sourceUseOrigins[sourceUse(input.selection)];
        const lines = snippet?.text ? linesMentioning(snippet.text, row.title) : [];
        return (
          <div key={input.id}>
            <p className="vp-hint">{origin ? `In ${origin}:` : 'Saved text:'}</p>
            {snippet?.loading && <p role="status" className="vp-hint">Loading…</p>}
            {snippet?.error && <p role="alert" className="vp-hint">{snippet.error}</p>}
            {snippet?.text != null && (
              <pre className="vp-input-text">
                {lines.length > 0 ? lines.join('\n') : snippet.text}
                {lines.length === 0 && snippet.more ? '\n…' : ''}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SourceRowView({
  row,
  state,
  isNew,
  matched,
  open,
  expanded,
  onToggle,
}: {
  row: SourceRow;
  state: Inspector;
  isNew: boolean;
  matched: boolean;
  open: ((nodeId: string) => void) | null;
  expanded: boolean;
  /** Absent for summary rows that repeat a row listed below. */
  onToggle: (() => void) | null;
}) {
  const snippet = row.kind === 'memory' ? state.snippets[row.primary.id] : undefined;
  const memory = snippet?.text ? memoryText(snippet.text) : null;
  const title =
    row.kind === 'memory'
      ? (memory?.text ??
        (snippet?.error ? `Memory #${row.source?.native_id} (text unavailable)` : `Memory #${row.source?.native_id}`))
      : (row.title ?? row.path ?? 'Untitled source');
  const memoryUse = row.uses.includes('past')
    ? sourceUseLabels.past
    : row.uses.includes('rule') ? sourceUseLabels.rule : memory?.kind ?? 'memory';
  const uses =
    row.kind === 'memory'
      ? [memoryUse, ...(row.fromOwner ? ['from you'] : [])]
      : [
          ...row.uses.map((use) => sourceUseLabels[use]),
          ...(row.truncated ? ['partly'] : []),
        ];
  const readsText = row.uses.some(readsSource);
  const openable =
    open &&
    row.kind === 'note' &&
    row.source &&
    row.status !== 'missing';
  return (
    <li
      className={`vp-row${matched ? ' vp-row--matched' : ''}${row.status === 'changed' || row.status === 'missing' ? ' vp-row--attention' : ''}`}
    >
      <div className="vp-row-head">
        {openable ? (
          <button
            className="vp-link"
            title="Open this node"
            onClick={() => open(row.source!.native_id)}
          >
            {title}
          </button>
        ) : (
          <span className={row.kind === 'memory' ? 'vp-memory' : 'vp-row-title'}>
            {title}
          </span>
        )}
        {isNew && <span className="vp-chip vp-chip--new">New</span>}
        {row.status !== 'unchanged' && (
          <span className={`vp-chip vp-chip--${row.status}`}>
            {sourceStatusLabels[row.status]}
          </span>
        )}
      </div>
      <div className="vp-row-meta">
        {uses.join(' · ')}
        {onToggle && row.kind !== 'memory' && state.outputPages[0]?.data?.output.availability === 'retained' && (
          <>
            {' · '}
            <button className="vp-text-toggle" aria-expanded={expanded} onClick={onToggle}>
              {expanded ? 'Hide text' : 'Show text'}
            </button>
          </>
        )}
      </div>
      {matched && <p className="vp-hint">The node you came from.</p>}
      {onToggle && expanded &&
        (readsText ? (
          <FullText state={state} inputId={row.primary.id} />
        ) : (
          <ListedExcerpts state={state} row={row} />
        ))}
    </li>
  );
}

function WhatsNew({
  diff,
  since,
}: {
  diff: BuildDiff;
  since: string | null;
}) {
  const [showAll, setShowAll] = useState(false);
  const nothing =
    diff.addedNotes.length === 0 &&
    diff.removedNotes.length === 0 &&
    diff.addedMemories === 0 &&
    diff.removedMemories === 0;
  const cap = 8;
  const added = showAll ? diff.addedNotes : diff.addedNotes.slice(0, cap);
  return (
    <section aria-label="Changes from the previous build">
      <ul className="vp-diff">
        <li>Since the previous build{since ? ` (${since})` : ''}:</li>
        {nothing && <li>the same nodes and memories</li>}
        {diff.addedNotes.length > 0 && (
          <li className="vp-chip vp-chip--new">+{plural(diff.addedNotes.length, 'node')}</li>
        )}
        {diff.removedNotes.length > 0 && (
          <li className="vp-chip">−{plural(diff.removedNotes.length, 'node')}</li>
        )}
        {diff.addedMemories > 0 && (
          <li className="vp-chip vp-chip--new">+{plural(diff.addedMemories, 'memory', 'memories')}</li>
        )}
        {diff.removedMemories > 0 && (
          <li className="vp-chip">−{plural(diff.removedMemories, 'memory', 'memories')}</li>
        )}
      </ul>
      {diff.addedNotes.length > 0 && (
        <p className="vp-hint">
          Newly used: {added.map((n) => n.title).join(' · ')}
          {!showAll && diff.addedNotes.length > cap && (
            <>
              {' '}
              <button className="vp-text-toggle" onClick={() => setShowAll(true)}>
                and {diff.addedNotes.length - cap} more
              </button>
            </>
          )}
        </p>
      )}
      {diff.removedNotes.length > 0 && (
        <p className="vp-hint">No longer used: {diff.removedNotes.map((n) => n.title).join(' · ')}</p>
      )}
    </section>
  );
}

/** A collapsible section, like Backlinks' "Linked mentions": a chevron, a title and a count. */
function Section({
  id,
  title,
  count,
  open,
  onToggle,
  hidden = false,
  children,
}: {
  id: string;
  title: string;
  count?: string | number | null;
  open: boolean;
  onToggle: (id: string, open: boolean) => void;
  /** Keep it out of sight while its body finds out whether there is anything to show. */
  hidden?: boolean;
  children: ReactNode;
}) {
  return (
    <details
      className="vp-section"
      id={`vp-section-${id}`}
      aria-label={title}
      open={open}
      hidden={hidden}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next !== open) onToggle(id, next);
      }}
    >
      <summary className="vp-section-head">
        <Icon name="b-chevron-down" className="vp-chev" />
        <span>{title}</span>
        {count != null && count !== '' && <span className="vp-flair">{count}</span>}
      </summary>
      <div className="vp-section-body">{children}</div>
    </details>
  );
}

function StatusRow({
  label,
  state,
  action,
  alert = false,
}: {
  label: string;
  state: RowState;
  action?: ReactNode;
  alert?: boolean;
}) {
  return (
    <div className="vp-status-row" role="group" aria-label={`${label} status`}>
      <div className="vp-status-label">{label}</div>
      <div className="vp-state">
        <span className={`vp-dot is-${state.dot}`} aria-hidden="true" />
        <span>{state.label}</span>
      </div>
      {action}
      {state.detail && (
        <div className="vp-state-detail" role={alert ? 'alert' : undefined}>
          {state.detail}
        </div>
      )}
      {state.raw && <div className="vp-state-detail"><FailureDetails raw={state.raw} /></div>}
    </div>
  );
}

function PaidButton({
  label,
  text = 'Rebuild…',
  cta,
  onClick,
}: {
  label: string;
  /** What the button shows; `label` says which page or wiki it is for. */
  text?: string;
  cta?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={`vp-row-action${cta ? ' mod-cta' : ''}`}
      aria-label={`${label} (paid)`}
      title="Uses the Curator’s budget. You confirm first."
      onClick={onClick}
    >
      <Icon name="b-coins" />
      {text}
    </button>
  );
}

/** This page's state in a word and a sentence. */
function pageState({
  state,
  isLatest,
  committed,
  currentness,
  availability,
  inputsComplete,
  checkedCount,
  attentionCount,
  unknownCount,
  replacedAt,
}: {
  state: Inspector;
  isLatest: boolean;
  committed: string | undefined;
  currentness: 'matches' | 'changed' | 'missing' | 'unknown';
  availability: 'retained' | 'expired' | 'purged';
  inputsComplete: boolean;
  checkedCount: number;
  attentionCount: number;
  unknownCount: number;
  replacedAt: string | null;
}): RowState & { needsYou: boolean } {
  const built = `Built ${friendlyTime(committed)}.`;
  const erased =
    availability !== 'retained'
      ? ' The text of its sources is no longer kept, only their names.'
      : '';
  if (!isLatest)
    return {
      dot: 'paused',
      label: 'Older build',
      detail: `${built}${replacedAt ? ` Replaced ${friendlyTime(replacedAt)}.` : ''}${erased}`,
      needsYou: false,
    };
  if (currentness === 'missing')
    return { dot: 'error', label: 'Deleted', detail: 'This page has been deleted.', needsYou: false };
  const unknown =
    inputsComplete && unknownCount > 0 ? ` ${plural(unknownCount, 'source')} couldn't be checked.` : '';
  if (currentness === 'changed')
    return {
      dot: 'warn',
      label: 'Edited after this build',
      detail: `The Curator's sections were edited. A rebuild writes them again.${
        inputsComplete && attentionCount > 0
          ? ` ${plural(attentionCount, 'source has', 'sources have')} also changed.`
          : ''
      }${unknown}${erased}`,
      needsYou: true,
    };
  if (!inputsComplete) {
    if (state.outputPages.some((p) => p.loading))
      return { dot: 'muted', label: 'Checking its sources…', detail: `${built}${erased}`, needsYou: false };
    return {
      dot: 'muted',
      label: checkedCount > 0 ? `Checked ${plural(checkedCount, 'source')} so far` : 'Not checked yet',
      detail: `${built} Load the other sources below to check them all.${erased}`,
      needsYou: false,
    };
  }
  if (attentionCount === 0)
    return {
      dot: 'ok',
      label: 'Up to date',
      detail: `${built} None of its ${plural(checkedCount, 'source')} have changed.${unknown}${erased}`,
      needsYou: false,
    };
  return {
    dot: 'warn',
    label: `${plural(attentionCount, 'source')} changed`,
    detail: `${built} The next build picks up the ${attentionCount === 1 ? 'change' : 'changes'}.${unknown}${erased}`,
    needsYou: true,
  };
}

const roleKicker: Record<'home' | 'page', { icon: IconName; text: string }> = {
  home: { icon: 'b-house', text: 'Wiki home' },
  page: { icon: 'b-book-open', text: 'Wiki page' },
};

export function ProvenanceInspector(props: ProvenanceInspectorProps) {
  const state = useProvenanceInspector({
    ...props,
    checkRebuild: !!props.onRefreshHome || !!props.onRebuildWiki,
    findWiki: props.onRebuildWiki ? props.findWiki : undefined,
    dossierKind: props.dossierKind,
  });
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  /** Read the wiki's Curator status again on Check again. */
  const [wikiKey, setWikiKey] = useState(0);
  /** Which sections are open. It outlives a change of note, as Obsidian's own panes do. */
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const navigationEpoch = useRef(0);
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navigationEpoch.current++;
    setNavigationError(null);
    return () => {
      navigationEpoch.current++;
    };
  }, [props.target?.nodeId, props.connectionKey]);
  const open = async (id: string) => {
    const epoch = ++navigationEpoch.current;
    setNavigationError(null);
    try {
      await props.onOpenNode(id, () => epoch === navigationEpoch.current);
    } catch (error) {
      if (epoch === navigationEpoch.current)
        setNavigationError(
          error instanceof Error ? error.message : 'Cannot open note',
        );
    }
  };
  const isOpen = (id: string, fallback: boolean) => opened[id] ?? fallback;
  const toggle = (id: string, next: boolean) => setOpened((all) => ({ ...all, [id]: next }));
  // "Pages built from this node" shows once there are some, or when it is asked for (#951).
  const [impactAsked, setImpactAsked] = useState(false);
  const [impactKnown, setImpactKnown] = useState<string | null>(null);
  const targetId = props.target?.nodeId ?? null;
  const onImpactKnown = useCallback((something: boolean) => setImpactKnown(something ? targetId : null), [targetId]);
  // Another node starts without it. A host can ask before it knows the node (Obsidian's command clears the
  // target while it looks the note up), and that request is for the node that then arrives.
  const lastTarget = useRef(targetId);
  useEffect(() => {
    if (lastTarget.current !== null) setImpactAsked(false);
    lastTarget.current = targetId;
  }, [targetId]);
  useEffect(() => {
    if (!props.focusImpact) return;
    setImpactAsked(true);
    setOpened((all) => ({ ...all, impact: true }));
    // Wait for the section to open before bringing it into view.
    const timer = setTimeout(() => {
      rootRef.current?.querySelector('#vp-section-impact')?.scrollIntoView?.({ block: 'start' });
    }, 0);
    return () => clearTimeout(timer);
  }, [props.focusImpact]);

  const wiki = state.wiki;
  const live = useWikiStatus(
    props.wikiApi,
    wiki,
    wikiKey + (props.statusKey ?? 0),
    state.reloadWiki,
    // A build the panel saw running has ended: read the page again, for its new build and the home's status.
    () => state.refresh(),
  );
  // Read only when the home says behind: what moved since the last build (#781).
  const wikiChanges = useWikiChanges(props.wikiApi ? wiki : null, wikiKey + (props.statusKey ?? 0));
  const dossier = state.dossier;
  // A build the panel saw running has ended: read the note again, so a first build's new page shows.
  const dossierLive = useDossierStatus(props.dossierApi, dossier, wikiKey + (props.statusKey ?? 0), () => state.refresh());
  // A dialog closing, or a page rebuild ending (the host changes statusKey), may have left a new build: read
  // it all again. The key a panel opens with asks for nothing, since it reads everything then anyway.
  const readKey = useRef(props.statusKey);
  useEffect(() => {
    if (readKey.current === props.statusKey) return;
    readKey.current = props.statusKey;
    state.refresh();
    // Only a change of key matters; the hook object is new on every render.
  }, [props.statusKey]);

  const outputs = state.history.flatMap((p) => p.data?.outputs ?? []);
  const latest = state.history[0]?.data?.outputs[0]?.receipt.output_revision_id;
  const selected = state.outputPages[0]?.data;
  const selectedId = selected?.output.receipt.output_revision_id ?? null;
  const isLatest = !!selectedId && selectedId === latest;
  const inputs: ProvenanceInputMetadata[] = state.outputPages.flatMap(
    (p) => p.data?.inputs ?? [],
  );
  const lastHistory = state.history.at(-1);
  const lastOutput = state.outputPages.at(-1);
  const moreHistory = (
    lastHistory?.loading ? state.history.at(-2) : lastHistory
  )?.data?.next_cursor;
  const moreInputs = (
    lastOutput?.loading ? state.outputPages.at(-2) : lastOutput
  )?.data?.next_cursor;
  const inputsLoading = state.outputPages.some((p) => p.loading);
  const inputsComplete =
    !!selected && !moreInputs && !inputsLoading && !state.outputPages.some((p) => p.error);
  const loading = state.history.some((p) => p.loading) || inputsLoading;

  const groups = groupSources(inputs, props.target?.nodeId ?? null);
  const traceable = [
    ...groups.read,
    ...groups.mentioned,
    ...groups.memories,
    ...groups.past,
    ...groups.corrections,
    ...groups.pages,
  ];
  // The page's own row is never a changed source (#787): a build reads its own earlier text as
  // context, and what changed the page since (a refreshed live section, an edit) is nothing a
  // rebuild would take from itself. An edit to its own sections shows as "Edited after this build".
  const attention = traceable.filter(
    (row) => !row.isTarget && (row.status === 'changed' || row.status === 'missing'),
  );
  const unknown = traceable.filter((row) => row.status === 'unknown');
  const previous = state.previous.data;
  const diff =
    previous && previous.complete && inputsComplete && selectedId
      ? diffBuilds(inputs, previous.inputs)
      : null;
  const previousOutput = previous
    ? outputs.find((o) => o.receipt.output_revision_id === previous.outputId)
    : undefined;
  const replacedBy = selectedId
    ? outputs.find((o) => o.receipt.replaces_output_revision_id === selectedId)
    : undefined;
  const highlighted = new Set(props.highlightInputIds ?? []);
  const isMatched = (row: SourceRow) => row.inputs.some((i) => highlighted.has(i.id));
  const hasMatch = (rows: SourceRow[]) => rows.some(isMatched);

  // Changed memories are listed up top, so fetch their text without a click.
  const attentionMemoryIds = attention
    .filter((row) => row.kind === 'memory')
    .map((row) => row.primary.id)
    .join('\n');
  useEffect(() => {
    if (attentionMemoryIds) state.loadSnippets(attentionMemoryIds.split('\n'));
    // The ids (per selected build) drive this effect, not the hook object.
  }, [attentionMemoryIds, selectedId]);
  useEffect(() => setExpandedRow(null), [selectedId, props.target?.nodeId]);

  const toggleRow = (row: SourceRow) => {
    if (expandedRow === row.key) {
      setExpandedRow(null);
      if (state.selectedInputId) state.selectInput(null);
      return;
    }
    setExpandedRow(row.key);
    const readsText = row.uses.some(readsSource);
    if (readsText) state.selectInput(row.primary.id);
    else {
      if (state.selectedInputId) state.selectInput(null);
      state.loadSnippets(row.inputs.map((i) => i.id));
    }
  };
  const renderRows = (rows: SourceRow[], expandable = true) => (
    <ul className="vp-rows">
      {rows.map((row) => (
        <SourceRowView
          key={row.key}
          row={row}
          state={state}
          isNew={!!diff?.newKeys.has(row.key) && !row.isTarget}
          matched={isMatched(row)}
          open={
            row.source?.namespace === state.namespace
              ? (id) => void open(id)
              : null
          }
          expanded={expandedRow === row.key}
          onToggle={expandable ? () => toggleRow(row) : null}
        />
      ))}
    </ul>
  );

  const committed = selected?.output.receipt.committed_at;
  // Memories recorded about the subject since the latest build, which it didn't read (#714).
  const readMemories =
    dossier?.role === 'page' && isLatest && inputsComplete
      ? new Set(inputs.flatMap((i) => (i.source?.kind === 'memory' ? [i.source.native_id] : [])))
      : null;
  const news = useDossierNews(dossier, isLatest ? committed ?? null : null, readMemories, wikiKey + (props.statusKey ?? 0));
  const omissionCodes = [...new Set(selected?.omissions.map((o) => o.code) ?? [])];
  const historyLoaded = !!state.history[0]?.data;
  const noBuilds = historyLoaded && outputs.length === 0;
  /** A page of a registered wiki with no build to trace, or the wiki's own root note. */
  const untraced = noBuilds && wiki ? wiki : null;
  /** Not part of a wiki: get-node found no `wiki_for`, and no wiki is registered with this note as root. */
  const plainNote = noBuilds && state.wikiChecked && !wiki && state.wikiPage === false && !state.wikiLookupFailed;
  /** No build record, and no wiki the panel can name. */
  const unknownNote = noBuilds && !wiki && !plainNote && state.wikiChecked;
  const refresh = () => {
    setWikiKey((key) => key + 1);
    state.refresh();
  };
  const impactByDefault = plainNote || unknownNote || wiki?.role === 'root' || dossier?.role === 'subject';
  const ready = !!props.target && state.capability === 'ready';
  const impactAvailable = ready && !!props.hasImpactTool;
  const sectionIds = ['wiki', 'dossier', 'changed', 'sources', 'impact', 'history'];
  const collapseAll = () =>
    setOpened(Object.fromEntries(sectionIds.map((id) => [id, false])));

  // ---- identity ----
  const title =
    props.target?.title ?? props.target?.path ?? props.target?.nodeId ?? 'Wiki panel';
  let kicker: { icon: IconName; text: string } | null = null;
  let crumb: ReactNode = null;
  const kindFlair = wiki && (
    <span className="vp-flair">{wiki.kind === 'project' ? 'Project' : 'Topic'}</span>
  );
  const webFlair = live.status?.kind === 'topic' && live.status.source === 'vault+web' && (
    <span className="vp-flair"><Icon name="b-globe" />Web</span>
  );
  if (dossier?.role === 'page') {
    kicker = { icon: 'b-contact', text: 'Dossier' };
    crumb = (
      <>
        Dossier for{' '}
        <button
          className="vp-crumb-link"
          title={`Open ${dossier.subjectTitle}`}
          onClick={() => void open(dossier.subjectId)}
        >
          {dossier.subjectTitle}
        </button>{' '}
        <span className="vp-flair">{dossier.kind.label}</span>
      </>
    );
  } else if (dossier?.role === 'subject') {
    kicker = { icon: kindIcon(dossier.kind), text: dossier.kind.label };
    crumb = dossier.pageId ? (
      <>
        Has a dossier:{' '}
        <button className="vp-crumb-link" title="Open its dossier" onClick={() => void open(dossier.pageId!)}>
          {dossier.pageTitle ?? 'Open it'}
        </button>
      </>
    ) : (
      <>No dossier yet</>
    );
  } else if (wiki?.role === 'page' || wiki?.role === 'home') {
    kicker = roleKicker[wiki.role];
    const linkTo = wiki.role === 'page' ? wiki.homeId : wiki.rootId;
    const name = linkTo ? (
      <button
        className="vp-crumb-link"
        title={wiki.role === 'page' ? 'Open the wiki’s home page' : 'Open what this wiki is about'}
        onClick={() => void open(linkTo)}
      >
        {wiki.name}
      </button>
    ) : (
      <span>{wiki.name}</span>
    );
    crumb =
      wiki.role === 'page' ? (
        <>Page in {name} wiki {kindFlair} {webFlair}</>
      ) : (
        <>Home of the wiki for {name} {kindFlair} {webFlair}</>
      );
  } else if (wiki?.role === 'root') {
    kicker = { icon: 'b-file', text: wiki.kind === 'project' ? 'Project' : 'Topic' };
    crumb = (
      <>
        Has a wiki {kindFlair} {webFlair}
        {wiki.homeId && (
          <button className="vp-crumb-link" onClick={() => void open(wiki.homeId!)}>
            Open it
          </button>
        )}
      </>
    );
  } else if (selected || outputs.length > 0) {
    kicker = roleKicker.page;
    if (state.rebuildProject) crumb = <>Page in the {state.rebuildProject} wiki</>;
  } else if (plainNote) {
    kicker = { icon: 'b-file', text: 'Node' };
    crumb = <>Not part of a wiki</>;
  } else if (unknownNote) {
    kicker = { icon: 'b-file', text: 'Node' };
  }

  // ---- status board ----
  const rows: ReactNode[] = [];
  const onRebuildPage =
    isLatest && state.rebuildEligible && props.onRefreshHome && state.namespace
      ? () => props.onRefreshHome!(selectedId!, state.namespace!)
      : null;
  const pageRow = selected
    ? pageState({
        state,
        isLatest,
        committed,
        currentness: selected.output.currentness,
        availability: selected.output.availability,
        inputsComplete,
        checkedCount: traceable.length,
        attentionCount: attention.length,
        unknownCount: unknown.length,
        replacedAt: replacedBy?.receipt.committed_at ?? null,
      })
    : null;
  // A note with no dossier yet whose first build is in flight or failed: its row, not the offer to build.
  const firstBuildState = dossier?.role === 'subject' && !dossier.pageId && props.dossierApi ? dossierState(dossier, dossierLive) : null;
  const firstBuild = firstBuildState && (firstBuildState.dot === 'busy' || firstBuildState.dot === 'error') ? firstBuildState : null;
  if (dossier) {
    // A dossier (#554) has one page, so one row says how it stands: its build, and what Curator knows.
    const onBuild = props.onBuildDossier && props.dossierApi
      ? () => props.onBuildDossier!({ nodeId: dossier.subjectId, title: dossier.subjectTitle })
      : null;
    const unavailable: RowState = {
      dot: 'muted',
      label: 'Status unavailable',
      detail: 'Connect the Curator in the plugin settings to rebuild this dossier.',
    };
    if (dossier.role === 'page') {
      const counted = isLatest && inputsComplete && !news.loading && !news.error
        ? { sources: attention.length, memories: news.memories.length, allMemories: news.complete }
        : null;
      const known = dossierState(dossier, dossierLive, counted);
      let row: RowState;
      if (pageRow && !isLatest) row = pageRow;
      else if (!props.dossierApi) row = dossierPageState(dossier) ?? pageRow ?? unavailable;
      else if (known.dot === 'busy' || known.dot === 'error') row = known;
      else if (pageRow && (pageRow.label === 'Deleted' || pageRow.label === 'Edited after this build')) row = pageRow;
      else if (known.dot === 'warn') row = known;
      else if (pageRow?.dot === 'ok' && counted && news.complete)
        row = { ...pageRow, detail: `${pageRow.detail} There is nothing new about ${dossier.subjectTitle}.` };
      else row = pageRow ?? known;
      rows.push(
        <StatusRow
          key="dossier"
          label="This dossier"
          state={row}
          alert={row.dot === 'error'}
          action={
            pageRow && !isLatest && latest ? (
              <button className="vp-row-action" onClick={state.selectLatest} aria-label="Show the latest build">
                <Icon name="b-undo" />
                Latest
              </button>
            ) : onBuild && row.dot !== 'busy' ? (
              <PaidButton
                label={row.dot === 'error' ? 'Try again: build this dossier' : 'Rebuild this dossier…'}
                {...(row.dot === 'error' ? { text: 'Try again…' } : {})}
                cta={row.dot === 'warn'}
                onClick={onBuild}
              />
            ) : null
          }
        />,
      );
    } else if (firstBuild) {
      // No page yet: a first build in flight, or one that failed, shows here in place of the offer to build.
      rows.push(
        <StatusRow
          key="dossier"
          label="Dossier"
          state={firstBuild}
          alert={firstBuild.dot === 'error'}
          action={onBuild && firstBuild.dot === 'error' ? <PaidButton label="Try again: build this dossier" text="Try again…" onClick={onBuild} /> : null}
        />,
      );
    } else if (dossier.pageId) {
      const row = props.dossierApi ? dossierState(dossier, dossierLive) : dossierPageState(dossier) ?? unavailable;
      rows.push(
        <StatusRow
          key="dossier"
          label="Dossier"
          state={row}
          alert={row.dot === 'error'}
          action={
            onBuild && row.dot !== 'busy' ? (
              <PaidButton
                label={row.dot === 'error' ? 'Try again: build this dossier' : 'Rebuild this dossier…'}
                {...(row.dot === 'error' ? { text: 'Try again…' } : {})}
                onClick={onBuild}
              />
            ) : null
          }
        />,
      );
    }
  } else {
    if (selected && pageRow) {
      const page = pageRow;
      rows.push(
        <StatusRow
          key="page"
          label="This page"
          state={page}
          action={
            !isLatest && latest ? (
              <button className="vp-row-action" onClick={state.selectLatest} aria-label="Show the latest build">
                <Icon name="b-undo" />
                Latest
              </button>
            ) : onRebuildPage ? (
              <PaidButton label="Rebuild this page…" cta={page.needsYou} onClick={onRebuildPage} />
            ) : null
          }
        />,
      );
    } else if (untraced && untraced.role !== 'root') {
      rows.push(
        <StatusRow
          key="page"
          label="This page"
          state={
            untraced.kind === 'topic'
              ? {
                  dot: 'paused',
                  label: 'Built with its wiki',
                  detail: 'The pages of a topic wiki are always built together.',
                }
              : {
                  dot: 'muted',
                  label: 'No build record',
                  detail:
                    'The wiki isn’t built yet, or this page was written before build records were kept.',
                }
          }
        />,
      );
    } else if (unknownNote) {
      rows.push(
        <StatusRow
          key="page"
          label="This node"
          state={{
            dot: 'muted',
            label: 'No build record',
            detail:
              state.history[0]?.data?.current_provenance === 'unknown_legacy'
                ? 'Either it isn’t a wiki page, or it was written before build records were kept.'
                : currentProvenanceLabels[state.history[0]!.data!.current_provenance],
          }}
        />,
      );
    }
    const onRebuildWiki = props.onRebuildWiki;
    if (wiki && props.wikiApi) {
      const w = wikiState(wiki, live, wikiChanges);
      rows.push(
        <StatusRow
          key="wiki"
          label="Wiki"
          state={w}
          alert={w.dot === 'error'}
          action={
            onRebuildWiki && w.dot !== 'busy' ? (
              <PaidButton
                label={w.dot === 'error' ? 'Try again: build the whole wiki' : 'Rebuild the whole wiki…'}
                {...(w.dot === 'error' ? { text: 'Try again…' } : {})}
                onClick={() => onRebuildWiki(wiki.name)}
              />
            ) : null
          }
        />,
      );
    } else if (!props.wikiApi && (wiki || state.wikiPage)) {
      rows.push(
        <StatusRow
          key="wiki"
          label="Wiki"
          state={{
            dot: 'muted',
            label: 'Status unavailable',
            detail: 'Connect the Curator in the plugin settings to rebuild this wiki.',
          }}
        />,
      );
    } else if (isLatest && state.rebuildProject && onRebuildWiki && !state.wikiLookupFailed) {
      rows.push(
        <StatusRow
          key="wiki"
          label="Wiki"
          state={{ dot: 'muted', label: state.rebuildProject, detail: 'Its status can’t be read here.' }}
          action={
            <PaidButton
              label="Rebuild the whole wiki…"
              onClick={() => onRebuildWiki(state.rebuildProject!)}
            />
          }
        />,
      );
    }
  }
  const comparedAt = isLatest ? selected?.compared_at ?? null : null;

  return (
    <section className="vp-inspector" aria-label="Wiki panel" ref={rootRef}>
      <div className="vp-nav" role="toolbar" aria-label="Wiki panel actions">
        <h3 className="vp-name">Wiki</h3>
        {props.onTogglePin && (
          <button
            className="vp-icon-button"
            aria-pressed={!!props.pinned}
            aria-label={props.pinned ? 'Pinned to this note' : 'Pin to this note'}
            title={props.pinned ? 'Pinned to this note. Click to follow the active note again.' : 'Pin to this note'}
            onClick={props.onTogglePin}
          >
            <Icon name="b-pin" />
          </button>
        )}
        <button
          className="vp-icon-button"
          aria-label="Check again"
          title="Check again"
          onClick={refresh}
          disabled={state.capability === 'loading' || !props.target}
        >
          <Icon name="b-rotate-cw" />
        </button>
        {impactAvailable && (
          <button
            className="vp-icon-button"
            aria-label="Pages built from this node"
            title="Pages built from this node"
            onClick={() => {
              setImpactAsked(true);
              toggle('impact', true);
              setTimeout(() => rootRef.current?.querySelector('#vp-section-impact')?.scrollIntoView?.({ block: 'start' }), 0);
            }}
          >
            <Icon name="b-layers" />
          </button>
        )}
        <button
          className="vp-icon-button"
          aria-label="Collapse all"
          title="Collapse all"
          onClick={collapseAll}
          disabled={!ready}
        >
          <Icon name="b-collapse-all" />
        </button>
      </div>
      {props.backTo && props.onBack && (
        <button className="vp-back" onClick={props.onBack}>
          <Icon name="b-chevron-left" />
          Back to {props.backTo}
        </button>
      )}
      {props.targetError && <p role="alert">{props.targetError}</p>}
      {navigationError && <p role="alert">{navigationError}</p>}
      {!props.target && !props.targetError && (
        <div className="vp-empty">
          <Icon name="b-book-open" />
          <h3>Nothing is open</h3>
          <p>
            For a wiki page, this panel shows whether it is up to date and what
            it was built from, and can rebuild it.
          </p>
        </div>
      )}
      {props.target && (
        <div className="vp-identity">
          {kicker && (
            <div className="vp-kicker">
              <Icon name={kicker.icon} />
              {kicker.text}
            </div>
          )}
          <h2>
            <button className="vp-title" title="Open this node" onClick={() => void open(props.target!.nodeId)}>
              {title}
            </button>
          </h2>
          {crumb && <div className="vp-crumb">{crumb}</div>}
        </div>
      )}
      {state.capability === 'loading' && props.target && (
        <p role="status" className="vp-hint">Checking…</p>
      )}
      {state.capability === 'unsupported' && (
        <div className="vp-empty">
          <h3>Update the Engine to use this panel</h3>
          <p>This version keeps no build records.</p>
        </div>
      )}
      {state.capability === 'error' && (
        <p role="alert">{state.capabilityError}</p>
      )}
      {ready && (
        <>
          {state.history[0] && (
            <ReadNotice page={state.history[0]} loadingText="Loading build history…" />
          )}
          {state.wikiLookupFailed && (
            <p role="alert" className="vp-hint">
              The Curator didn’t answer. Check its connection, then choose Check again.
            </p>
          )}
          {rows.length > 0 && (
            <div className="vp-status" role="group" aria-label="Status">
              {rows}
              {comparedAt && (
                <div className="vp-status-foot">
                  <Icon name="b-clock" />
                  Checked {friendlyTime(comparedAt)}
                </div>
              )}
            </div>
          )}

          {dossier?.role === 'subject' && !dossier.pageId && !firstBuild && props.onBuildDossier && (
            <div className="vp-card">
              <p className="vp-hint">
                A dossier is one page about {dossier.subjectTitle}, written from your notes and memories.
              </p>
              <div className="vp-actions">
                <button onClick={() => props.onBuildDossier!({ nodeId: dossier.subjectId, title: dossier.subjectTitle })}>
                  Build a dossier…
                </button>
              </div>
            </div>
          )}

          {plainNote && !dossier && (props.onCreateProjectWiki || props.onCreateTopicWiki) && (
            <div className="vp-actions">
              <button onClick={props.onCreateProjectWiki ?? props.onCreateTopicWiki}>
                <Icon name="b-library" />
                Start a wiki…
              </button>
            </div>
          )}

          {wiki && props.wikiApi && (
            <Section id="wiki" title="Wiki" open={isOpen('wiki', true)} onToggle={toggle}>
              <WikiSection wiki={wiki} live={live} changes={wikiChanges} onOpenNightlySetting={props.onOpenNightlySetting} onOpenHome={(id) => void open(id)} onOpenNode={(id) => void open(id)} />
            </Section>
          )}

          {dossier && dossier.pageId && props.dossierApi && (
            <Section id="dossier" title="Dossier" open={isOpen('dossier', true)} onToggle={toggle}>
              <DossierSection
                dossier={dossier}
                live={dossierLive}
                onSetRebuild={state.setDossierRebuild}
                busy={state.dossierRebuildBusy}
                error={state.dossierRebuildError}
                onOpen={(id) => void open(id)}
              />
            </Section>
          )}

          {selected && isLatest && (attention.length > 0 || news.memories.length > 0) && (
            <Section
              id="changed"
              title="Changed since this build"
              count={attention.length + news.memories.length}
              open={isOpen('changed', true)}
              onToggle={toggle}
            >
              {news.memories.length > 0 && (
                <ul className="vp-rows" aria-label="New memories">
                  {news.memories.map((memory) => (
                    <li key={memory.id} className="vp-row vp-row--attention">
                      <div className="vp-row-head">
                        <span className="vp-memory">{memory.content}</span>
                        <span className="vp-chip vp-chip--new">New</span>
                      </div>
                      <div className="vp-row-meta">
                        {[memory.category ?? 'memory', `recorded ${shortDay(memory.created_at)}`].join(' · ')}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {attention.length > 0 && renderRows(attention, false)}
              <p className="vp-hint">
                The next build picks these up.
              </p>
            </Section>
          )}
          {news.error && selected && isLatest && <p className="vp-hint">{news.error}</p>}

          {selected && (
            <Section
              id="sources"
              title={isLatest ? 'Sources' : 'Sources in this build'}
              count={`${traceable.length}${moreInputs ? '+' : ''}`}
              open={isOpen('sources', true)}
              onToggle={toggle}
            >
              {state.outputPages.map((p, i) => (
                <ReadNotice key={i} page={p} loadingText="Loading sources…" />
              ))}
              {diff && (
                <WhatsNew
                  diff={diff}
                  since={previousOutput ? friendlyTime(previousOutput.receipt.committed_at) : null}
                />
              )}
              {state.previous.loading && (
                <p className="vp-hint" role="status">Comparing with the previous build…</p>
              )}
              {state.previous.error && (
                <p className="vp-hint">The previous build couldn’t be read: {state.previous.error}</p>
              )}
              {previous && !previous.complete && (
                <p className="vp-hint">
                  The previous build has too many sources to compare.
                </p>
              )}
              <Group
                title="Read"
                count={groups.read.length}
                hint="Read in full, or the beginning of long ones."
                defaultOpen
              >
                {renderRows(groups.read)}
              </Group>
              <Group
                title="Listed"
                count={groups.mentioned.length}
                hint={
                  dossier
                    ? 'Only their titles were used.'
                    : 'Only their titles and a few fields were used.'
                }
                defaultOpen={hasMatch(groups.mentioned)}
              >
                {renderRows(groups.mentioned)}
              </Group>
              <Group
                title="Memoranda"
                count={groups.memories.length}
                hint={
                  inBuildOrder(groups.memories)
                    ? 'Facts and preferences, in the order they were used.'
                    : 'Facts and preferences, newest first.'
                }
                defaultOpen={hasMatch(groups.memories)}
                onOpen={() => state.loadSnippets(groups.memories.map((row) => row.primary.id))}
              >
                {renderRows(groups.memories)}
              </Group>
              <Group
                title="Past facts"
                count={groups.past.length}
                hint="Facts that used to be true, for the dossier’s History."
                defaultOpen={hasMatch(groups.past)}
                onOpen={() => state.loadSnippets(groups.past.map((row) => row.primary.id))}
              >
                {renderRows(groups.past)}
              </Group>
              <Group
                title="Your corrections"
                count={groups.corrections.length}
                hint="The corrections you added to this wiki."
                defaultOpen
              >
                {renderRows(groups.corrections)}
              </Group>
              <Group
                title="This wiki"
                count={groups.pages.length}
                hint="The page’s earlier text and the titles of the wiki’s other pages."
                defaultOpen={hasMatch(groups.pages)}
              >
                {renderRows(groups.pages)}
              </Group>
              <Group
                title="Instructions"
                count={groups.internal.length}
                hint="The Curator’s instructions, and the headings of the lists."
              >
                <ul className="vp-rows">
                  {groups.internal.map((input) => (
                    <li key={input.id} className="vp-row">
                      <div className="vp-row-head">
                        <span className="vp-row-title">{internalInputLabel(input.selection)}</span>
                      </div>
                      {selected.output.availability === 'retained' && (
                        <div className="vp-row-meta">
                          <button
                            className="vp-text-toggle"
                            aria-expanded={state.selectedInputId === input.id}
                            onClick={() =>
                              state.selectInput(state.selectedInputId === input.id ? null : input.id)
                            }
                          >
                            {state.selectedInputId === input.id
                              ? 'Hide text'
                              : 'Show text'}
                          </button>
                        </div>
                      )}
                      <FullText state={state} inputId={input.id} />
                    </li>
                  ))}
                </ul>
              </Group>
              {moreInputs && !inputsLoading && (
                <div className="vp-actions">
                  <button disabled={loading} onClick={state.loadMoreInputs}>
                    {state.outputPages.at(-1)?.error ? 'Try again' : 'Load more sources'}
                  </button>
                </div>
              )}
              {omissionCodes.map((code) => (
                <p key={code} className="vp-hint">
                  {omissionLabels[code] ?? `Some sources were left out (${code}).`}
                </p>
              ))}
            </Section>
          )}

          {impactAvailable && props.target && (impactAsked || impactByDefault) && (
            <Section
              id="impact"
              title="Pages built from this node"
              open={isOpen('impact', impactByDefault)}
              onToggle={toggle}
              hidden={!impactAsked && impactKnown !== props.target.nodeId}
            >
              <PagesBuiltFrom
                target={props.target}
                connectionKey={props.connectionKey}
                hasInspectionTool={props.hasInspectionTool}
                hasImpactTool={!!props.hasImpactTool}
                onOpen={(id) => void open(id)}
                onKnown={onImpactKnown}
                onReview={props.onReviewBuild}
              />
            </Section>
          )}

          {outputs.length > 0 && (
            <Section
              id="history"
              title="History"
              count={`${plural(outputs.length, 'build')}${moreHistory ? '+' : ''}`}
              open={isOpen('history', !isLatest && !!selected)}
              onToggle={toggle}
            >
              <ol className="vp-history" aria-label="Build history">
                {outputs.map((o) => (
                  <li
                    key={o.receipt.output_revision_id}
                    className={o.receipt.output_revision_id === latest ? 'is-latest' : undefined}
                  >
                    <button
                      className="vp-generation"
                      aria-pressed={o.receipt.output_revision_id === state.selectedOutputId}
                      onClick={() => state.selectOutput(o.receipt.output_revision_id)}
                    >
                      <span>{friendlyTime(o.receipt.committed_at)}</span>
                      {o.receipt.output_revision_id === latest && <span className="vp-flair">Latest</span>}
                    </button>
                  </li>
                ))}
              </ol>
              {state.history.slice(1).map((page, i) => (
                <ReadNotice key={i} page={page} loadingText="Loading older builds…" />
              ))}
              {moreHistory && (
                <div className="vp-actions">
                  <button disabled={loading} onClick={state.loadOlder}>
                    {state.history.at(-1)?.error ? 'Try again' : 'Show older builds'}
                  </button>
                </div>
              )}
            </Section>
          )}

          {selected && (
            <div className="vp-section-body">
              <details className="vp-technical">
                <summary>Technical details</summary>
                <p>Version ID: <code>{selected.output.receipt.output_revision_id}</code></p>
                <p>Created {selected.output.receipt.committed_at}</p>
                {selected.compared_at && <p>Sources compared {selected.compared_at}</p>}
                <p>Saved source text: {selected.output.availability}</p>
                <p>Recorded inputs loaded: {inputs.length}</p>
                <p>{dependencyCoverageLabels[selected.dependency_coverage]}</p>
                {omissionCodes.length > 0 && <p>Omissions: {omissionCodes.join(', ')}</p>}
              </details>
            </div>
          )}
        </>
      )}
    </section>
  );
}
