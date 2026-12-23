import { makePageRefreshClient } from '@vault/client-core/curator';
import { connectEngine } from '../engine/transport.js';

export function normalizedCuratorEndpoint(raw: string): string {
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash || url.search)
    throw Error('Invalid Curator endpoint');
  return url.href.replace(/\/$/, '');
}

/** The shared page-rebuild client over the Curator the plugin's settings name. */
export function makeHomeRefreshClient(input: { endpoint: string; token: string; connect?: typeof connectEngine }): ReturnType<typeof makePageRefreshClient> {
  return makePageRefreshClient({
    connect: async () => {
      if (!input.token?.trim()) throw Error('Configure a Curator token with curate:read and curate:trigger.');
      return (input.connect ?? connectEngine)(normalizedCuratorEndpoint(input.endpoint), input.token);
    },
  });
}
