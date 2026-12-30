import { useCallback, useEffect, useMemo, useState } from 'react';
import { dossierKindOf } from '@vault/client-core/curator';
import { HomeRefresh, PageRebuildNotice, ProvenanceInspector, WikiRebuild, type HomeRefreshResume, type ImpactCandidate, type InspectorTarget, type PreviewRef } from '@vault/viz-ui';
import { dataChanged } from '../lib/data.js';
import { go, href } from '../lib/router.js';
import { useVault } from '../lib/vault.js';
import { Dialog } from '../ui/parts.js';
import { keepPageRebuild, pageRebuild, pageRefresh, wikiClient } from './curator.js';
import { BuildDossier, CreateProjectWiki, CreateTopicWikiFrom, type Subject } from './dialogs.js';

type Flow =
  /** `resume` is the saved rebuild it was opened on: shown to the end, though it is forgotten once it has ended. */
  | { is: 'page'; outputId?: string; namespace: string; resume?: HomeRefreshResume }
  | { is: 'wiki'; project: string }
  | { is: 'dossier' | 'project-wiki' | 'topic-wiki'; note: Subject };

interface Shown { target: InspectorTarget; outputId?: string; inputs?: readonly string[]; namespace?: string }

/**
 * A note's place in the wikis, as the plugin's wiki panel shows it: the wiki or dossier it belongs to and
 * how that stands, what a page was built from, which pages were built from the note, and every build.
 */
export function WikiPanel({ note, onOpen }: { note: { id: string; title: string | null; file_path: string; types: readonly string[] }; onOpen: (ref: PreviewRef) => void }) {
  const { session, map: { vault } } = useVault();
  const own = useMemo<Shown>(() => ({ target: { nodeId: note.id, title: note.title, path: note.file_path } }), [note.id, note.title, note.file_path]);
  const [review, setReview] = useState<Shown | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [resume, setResume] = useState(pageRebuild);
  const [statusKey, setStatusKey] = useState(0);
  const [epoch, setEpoch] = useState(0);
  const [focusImpact, setFocusImpact] = useState(0);
  useEffect(() => { setReview(null); }, [note.id]);
  const shown = review ?? own;
  const has = session.curator;
  const refreshApi = useMemo(() => (flow?.is === 'page' ? pageRefresh(flow.namespace) : null), [flow]);

  const close = useCallback((): void => { setFlow(null); setStatusKey((key) => key + 1); setResume(pageRebuild()); dataChanged(); }, []);
  const findWiki = useCallback(async (root: { title: string; nodeId: string }) => {
    if (!has) return null;
    const status = await wikiClient.api.status(root.title);
    return (status.kind === 'topic' || status.kind === 'project') && status.root_node_id === root.nodeId ? { name: status.project, kind: status.kind } : null;
  }, [has]);
  const dossierKind = useCallback((types: readonly string[]) => dossierKindOf(types, vault), [vault]);
  const onOpenNode = useCallback(async (id: string, isCurrent: () => boolean = () => true): Promise<void> => { if (isCurrent()) onOpen({ nodeId: id }); }, [onOpen]);
  const self: Subject = { id: note.id, title: note.title ?? note.file_path };
  const isWikiPage = vault.wikiType !== null && note.types.includes(vault.wikiType);
  const isProject = vault.projectType !== null && note.types.includes(vault.projectType);
  return (
    <div className="wa-wiki-panel">
      {has && resume && !flow && <PageRebuildNotice key={resume.request_id} resume={resume} readStatus={(id) => pageRefresh(resume.vault_namespace).status(id)}
        onShow={() => setFlow({ is: 'page', namespace: resume.vault_namespace, resume })} onOpenPage={(id) => onOpenNode(id)}
        onForget={(id) => { keepPageRebuild(null, id); setResume(pageRebuild()); }} onEnded={() => { setStatusKey((key) => key + 1); dataChanged(); }} />}
      <ProvenanceInspector
        key={`${shown.target.nodeId}:${epoch}`} target={shown.target} targetError={null} connectionKey={0} hasInspectionTool hasImpactTool focusImpact={focusImpact} onOpenNode={onOpenNode} statusKey={statusKey} dossierKind={dossierKind}
        {...(shown.outputId ? { preferredOutputId: shown.outputId } : {})} {...(shown.inputs ? { highlightInputIds: shown.inputs } : {})} {...(shown.namespace ? { expectedNamespace: shown.namespace } : {})}
        onReviewBuild={(candidate: ImpactCandidate, namespace) => { setReview({ target: candidate.target, outputId: candidate.impact.receipt.output_revision_id, inputs: candidate.impact.inputs.map((input) => input.input_id), ...(namespace ? { namespace } : {}) }); setEpoch((n) => n + 1); }}
        backTo={review ? note.title ?? 'the node' : null} onBack={() => { setReview(null); setFocusImpact((n) => n + 1); setEpoch((n) => n + 1); }}
        {...(has ? {
          findWiki, wikiApi: wikiClient.control, onOpenNightlySetting: () => go(href('settings', 'curator')), dossierApi: wikiClient.dossier,
          onRefreshHome: (outputId: string, namespace: string) => setFlow({ is: 'page', outputId, namespace }),
          onRebuildWiki: (project: string) => setFlow({ is: 'wiki', project }),
          onBuildDossier: (subject: { nodeId: string; title: string }) => setFlow({ is: 'dossier', note: { id: subject.nodeId, title: subject.title } }),
          ...(isProject ? { onCreateProjectWiki: () => setFlow({ is: 'project-wiki', note: self }) } : {}),
          ...(!isProject && !isWikiPage ? { onCreateTopicWiki: () => setFlow({ is: 'topic-wiki', note: self }) } : {}),
        } : {})}
      />
      {flow?.is === 'page' && refreshApi && (
        <Dialog title="Rebuild one page" onClose={close}><div className="wa-form">
          <HomeRefresh api={refreshApi} expectedNamespace={flow.namespace} {...(flow.outputId ? { outputRevisionId: flow.outputId } : {})} {...(flow.resume ? { resume: flow.resume } : {})} onPersist={async (next, expected) => { keepPageRebuild(next, expected); }}
            onClose={close} onInspect={(outputId, nodeId) => { close(); setReview({ target: { nodeId, title: null, path: null }, outputId }); setEpoch((n) => n + 1); }} />
        </div></Dialog>
      )}
      {flow?.is === 'wiki' && <Dialog title="Rebuild the wiki" onClose={close}><div className="wa-form"><WikiRebuild api={wikiClient.api} project={flow.project} onClose={close} onShowLatest={() => { close(); setReview(null); setEpoch((n) => n + 1); }} /></div></Dialog>}
      {flow?.is === 'dossier' && <BuildDossier note={flow.note} onClose={close} />}
      {flow?.is === 'project-wiki' && <CreateProjectWiki note={flow.note} onClose={close} />}
      {flow?.is === 'topic-wiki' && <CreateTopicWikiFrom note={flow.note} onClose={close} />}
    </div>
  );
}
