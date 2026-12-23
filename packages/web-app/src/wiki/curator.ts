import { HomeRefreshNotSentError, makeClient, type HomeRefreshApi } from '@vault/query-core';
import { makePageRefreshClient, makeWikiClient } from '@vault/client-core/curator';
import type { HomeRefreshResume } from '@vault/viz-ui';
import { curator, engine } from '../lib/server.js';

/** The app's one connection to the Curator, which its wiki clients neither open nor close. */
const connect = async () => ({ call: curator.call, listTools: () => curator.listTools(), close: async () => {} });

export const wikiClient = makeWikiClient({ connect });
const pages = makePageRefreshClient({ connect });

/** Rebuilding one page, only while the Engine still serves the vault whose build was looked at. */
export function pageRefresh(namespace: string): HomeRefreshApi {
  const check = async (): Promise<void> => {
    const status = await makeClient(engine.call).inspectProvenance({ select: 'status' });
    if (!status.ok || status.data.select !== 'status' || status.data.vault_namespace !== namespace) throw new Error('This is another vault now.');
  };
  return {
    preview: async (id) => { await check(); return pages.api.preview(id); },
    execute: async (request) => {
      try { await check(); } catch { throw new HomeRefreshNotSentError(); }
      return pages.api.execute(request);
    },
    status: async (id) => { await check(); return pages.api.status(id); },
  };
}

const KEY = 'remembrancer.page-rebuild';

/** A page rebuild that was started here, to show how it went after the dialog or the tab was closed. */
export function pageRebuild(): HomeRefreshResume | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as HomeRefreshResume | null;
    return typeof value?.request_id === 'string' && typeof value.vault_namespace === 'string' ? value : null;
  } catch { return null; }
}

export function keepPageRebuild(next: HomeRefreshResume | null, expectedRequestId?: string): void {
  // A dialog left behind may clear only its own request, never one started since.
  if (next === null && (!expectedRequestId || pageRebuild()?.request_id !== expectedRequestId)) return;
  if (next === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(next));
}
