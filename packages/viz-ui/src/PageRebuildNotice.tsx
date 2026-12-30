import { useEffect, useRef, useState } from 'react';
import { HomeRefreshError, isHomeRefreshTerminal, type HomeRefreshStatus } from '@vault/query-core';
import type { HomeRefreshResume } from './use-home-refresh.js';
import { friendlyTime } from './provenance-sources.js';
import { Icon } from './icon.js';

/** How often a rebuild in flight is read again, until it ends. */
export const PAGE_REBUILD_POLL_MS = 5000;

export type PageRebuildNoticeProps = {
  /** The rebuild the host saved when it was sent. Give the notice a new key for another one. */
  resume: HomeRefreshResume;
  /** Reads how that request stands; throws when it can't be read. */
  readStatus: (requestId: string) => Promise<HomeRefreshStatus>;
  /** Show the whole status, in the host's rebuild dialog. */
  onShow: () => void;
  onOpenPage: (nodeId: string) => Promise<void>;
  /** The reader knows how it ended, or doesn't want to be told: the host forgets this request, and no newer one. */
  onForget: (requestId: string) => void;
  /** A rebuild this notice saw running has ended, so what the host shows may be out of date. */
  onEnded?: () => void;
};

/** How a saved rebuild stands. `lost`: the Curator has no such request. `unread`: it couldn't be asked. */
type Standing = HomeRefreshStatus | 'lost' | 'unread';

/**
 * What became of a page rebuild whose dialog was closed, or that was started before a reload (#85).
 * It says nothing until it has read the request's status, so a rebuild that ended is never called
 * running. One that ended is told once: closing the notice or opening the page forgets it, as seeing
 * the result in the dialog does. One that may have been paid for with nothing to show stays until it
 * is dismissed. Nothing here sends, repeats or cancels a rebuild.
 */
export function PageRebuildNotice({ resume, readStatus, onShow, onOpenPage, onForget, onEnded }: PageRebuildNoticeProps) {
  const [standing, setStanding] = useState<Standing | null>(null);
  const [openError, setOpenError] = useState(false);
  const host = useRef({ readStatus, onEnded });
  host.current = { readStatus, onEnded };
  const id = resume.request_id;

  useEffect(() => {
    let gone = false, running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (ms: number): void => { timer = setTimeout(read, ms); };
    const read = (): void => {
      host.current.readStatus(id).then(next => {
        if (gone) return;
        setStanding(next);
        if (!isHomeRefreshTerminal(next.phase)) { running = true; later(PAGE_REBUILD_POLL_MS); return; }
        if (running) host.current.onEnded?.();
      }, (cause: unknown) => {
        if (gone) return;
        // One seen running still is, as far as anyone knows: it is asked about again.
        if (running) { later(PAGE_REBUILD_POLL_MS * 3); return; }
        const lost = cause instanceof HomeRefreshError && cause.code === 'REQUEST_NOT_FOUND';
        setStanding(lost ? 'lost' : 'unread');
        // It may only be on its way: the dialog can be closed before the Curator has answered.
        if (lost) later(PAGE_REBUILD_POLL_MS * 3);
      });
    };
    read();
    return () => { gone = true; clearTimeout(timer); };
  }, [id]);

  if (standing === null) return null;
  const status = typeof standing === 'string' ? null : standing;
  const ended = status !== null && isHomeRefreshTerminal(status.phase);
  const told = ended && status.phase !== 'uncertain';
  const nodeId = resume.node_id ?? status?.output?.output_node_id ?? null;
  const open = async (): Promise<void> => {
    setOpenError(false);
    try { await onOpenPage(nodeId!); } catch { setOpenError(true); return; }
    if (told) onForget(id);
  };
  const name = resume.title ? `“${resume.title}”` : null;
  const page = (start: boolean) => {
    const words = name ?? (start ? 'A page' : 'a page');
    // Not a button: one can't wrap with the sentence around it.
    return nodeId ? <span role="link" tabIndex={0} className="vp-link" title="Open this page" onClick={() => void open()}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void open(); } }}>{words}</span> : words;
  };
  return <div className="vp-banner" role="status">
    <span>
      {standing === 'unread' ? <>Couldn’t check on the rebuild of {page(false)}.</>
        : standing === 'lost' ? <>The Curator hasn’t received the request to rebuild {page(false)}.</>
        : standing.phase === 'queued' ? <>{page(true)} is waiting to be rebuilt.</>
        : !ended ? <>{page(true)} is being rebuilt.</>
        : standing.phase === 'committed' ? <>{page(true)} was rebuilt {friendlyTime(standing.updated_at)}.</>
        : standing.phase === 'uncertain' ? <>It isn’t clear whether {page(false)} was rebuilt. The model call may have been paid for.</>
        : <>{page(true)} wasn’t rebuilt.</>}
      {openError && <> This page couldn’t be opened.</>}
    </span>
    {standing !== 'lost' && status?.phase !== 'committed' && <button type="button" onClick={onShow}>{ended ? 'Show why' : 'Show status'}</button>}
    {(status === null || ended) && <button type="button" className="vp-banner-close" aria-label="Dismiss" title="Dismiss" onClick={() => onForget(id)}><Icon name="b-x" /></button>}
  </div>;
}
