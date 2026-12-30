import { useCallback, useEffect, useRef, useState } from 'react';
import type { DossierApi, DossierCost, DossierPreview, WikiRebuildRun, WikiRebuildStatus } from '@vault/query-core';
import { baselineRun, POLL_MS } from './use-wiki-rebuild.js';

export type DossierBuildProps = {
  api: DossierApi;
  /** The note's Engine node, from `noteRef` (its path), so a namesake in another folder can't be taken for it. */
  note: (ref: string) => Promise<{ id: string; title: string }>;
  /** The note's file name, shown until Engine names it. */
  noteTitle: string;
  noteRef: string;
  onClose: () => void;
  /** Open the dossier's page by its title. */
  onOpenPage?: (title: string) => void;
};

export type DossierBuildPhase =
  | 'checking'
  /** The free dry run passed: the preview is shown. */
  | 'ready'
  /** The Curator refused, or the check failed. */
  | 'blocked'
  | 'starting'
  /** Queued or running. */
  | 'running'
  /** The build request got no clear reply: it may or may not have started. */
  | 'unconfirmed'
  | 'finished';

/** How it ended: the build's run (null when none is on record), or the Curator's answer when it built at once. */
export type DossierBuildEnd =
  | { kind: 'run'; run: WikiRebuildRun | null }
  | { kind: 'answered'; outcome: string; detail: string };

/** The cost the build would have with its web box as given (#745): the dry run's own, or its figures
 *  for the search turned the other way when the box differs from what the dry run counted (ticked: with
 *  the pages; cleared: without them, Codex on #765). */
export function costWith(preview: DossierPreview, web: boolean | undefined): DossierCost {
  const w = preview.web;
  // A note that asks for the web but lacks the detail a search needs is priced without one (#991).
  const other = w === null || web === undefined || web === (w.on && w.can_search) ? null : web ? w.with_web : w.without_web;
  return other ?? { estimated_usd: preview.estimated_usd, worst_case_usd: preview.worst_case_usd, fits: preview.fits, refusal: preview.refusal };
}

const fitsWith = (preview: DossierPreview, web: boolean | undefined): boolean => costWith(preview, web).fits;

const NO_SIGN_YET = 'It hasn\'t shown up yet. Check again in a moment, or close this and start over.';

/**
 * "Build dossier" (#715): the free dry run of build-dossier, the paid build on confirm, then the
 * build followed by curator-status under the page's title, where the Curator records its runs. A
 * paid start is never repeated automatically, and a lost reply is settled by reading status.
 */
export function useDossierBuild(props: DossierBuildProps) {
  const { api, note, noteRef } = props;
  const [phase, setPhase] = useState<DossierBuildPhase>('checking');
  const [title, setTitle] = useState(props.noteTitle);
  const [preview, setPreview] = useState<DossierPreview | null>(null);
  const [status, setStatus] = useState<WikiRebuildStatus | null>(null);
  const [ended, setEnded] = useState<DossierBuildEnd | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nodeId = useRef<string | null>(null);
  const epoch = useRef(0);
  const baseline = useRef(0);

  const follow = useCallback((next: WikiRebuildStatus, turn: number): void => {
    if (turn !== epoch.current) return;
    setStatus(next);
    if (next.in_progress) { setPhase('running'); return; }
    const latest = next.latest_run;
    setEnded({ kind: 'run', run: latest && latest.id > baseline.current ? latest : null });
    setPhase('finished');
  }, []);

  useEffect(() => {
    const turn = ++epoch.current;
    setPhase('checking'); setPreview(null); setStatus(null); setEnded(null); setBlocked(null); setError(null);
    void (async () => {
      try {
        const found = await note(noteRef);
        if (turn !== epoch.current) return;
        nodeId.current = found.id;
        setTitle(found.title);
        const checked = await api.check(found.id);
        if (turn !== epoch.current) return;
        if (checked.status === 'refused') { setBlocked(checked.message || `Curator couldn't do it (${checked.code}).`); setPhase('blocked'); return; }
        setPreview(checked);
        const current = await api.status(checked.page_title);
        if (turn !== epoch.current) return;
        setStatus(current);
        baseline.current = baselineRun(current);
        setPhase(current.in_progress ? 'running' : 'ready');
      } catch {
        if (turn !== epoch.current) return;
        setBlocked('This couldn\'t be checked. Check the Engine and Curator connections.');
        setPhase('blocked');
      }
    })();
    return () => { epoch.current++; };
  }, [api, note, noteRef]);

  const pageTitle = preview?.page_title ?? null;
  useEffect(() => {
    if (phase !== 'running' || error || pageTitle === null) return;
    const turn = epoch.current;
    const timer = setTimeout(() => {
      void api.status(pageTitle).then(next => follow(next, turn)).catch(() => {
        if (turn === epoch.current) setError('Its status couldn\'t be read. It may still be running.');
      });
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [api, pageTitle, phase, status, error, follow]);

  /** The paid build. `nightly` sets how the dossier is kept when it differs from the note's mode now: the
   *  Curator writes the note's `dossier` field before the build reads the note (#714). `web` does the
   *  same with `dossier_web` (#745), and `detail` with what else identifies the person (#991). */
  const confirm = async (nightly?: boolean, web?: boolean, detail?: string): Promise<void> => {
    if (phase !== 'ready' || !nodeId.current || !preview || !fitsWith(preview, web)) return;
    const turn = epoch.current;
    const mode = nightly === undefined ? undefined : nightly ? 'on-change' as const : 'manual' as const;
    const rebuild = mode !== undefined && mode !== preview.rebuild ? mode : undefined;
    const search = web !== undefined && preview.web !== null && web !== preview.web.on ? web : undefined;
    const about = detail !== undefined && preview.web?.needs_detail && detail !== (preview.web.detail ?? '') ? detail : undefined;
    setPhase('starting'); setError(null);
    try {
      const started = about !== undefined ? await api.start(nodeId.current, rebuild, search, about)
        : search !== undefined ? await api.start(nodeId.current, rebuild, search)
        : rebuild !== undefined ? await api.start(nodeId.current, rebuild) : await api.start(nodeId.current);
      if (turn !== epoch.current) return;
      switch (started.status) {
        case 'refused': setBlocked(started.message || `Curator couldn't do it (${started.code}).`); setPhase('blocked'); return;
        case 'answered': setEnded({ kind: 'answered', outcome: started.outcome, detail: started.detail }); setPhase('finished'); return;
        case 'queued': case 'in_progress': setPhase('running'); return;
      }
    } catch {
      if (turn !== epoch.current) return;
      setError('No answer came back, so it may have started. Check its status before you try again.');
      setPhase('unconfirmed');
    }
  };

  /** Read status by hand: after a failed poll, or to settle a start with no clear reply. */
  const retryStatus = async (): Promise<void> => {
    if (pageTitle === null) return;
    const turn = epoch.current;
    setError(null);
    try {
      const next = await api.status(pageTitle);
      if (turn !== epoch.current) return;
      setStatus(next);
      if (next.in_progress) { setPhase('running'); return; }
      if ((next.latest_run?.id ?? 0) > baseline.current) { follow(next, turn); return; }
      // No sign of it doesn't prove it never started, so a paid start isn't offered again from here.
      if (phase === 'unconfirmed') { setError(NO_SIGN_YET); return; }
      follow(next, turn);
    } catch {
      if (turn === epoch.current) setError('Its status couldn\'t be read. It may still be running.');
    }
  };

  return { phase, title, preview, status, ended, blocked, error, confirm, retryStatus };
}
