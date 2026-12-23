import { makeWikiClient } from '@vault/client-core/curator';
import { connectEngine } from '../engine/transport.js';

/** The shared wiki client over the Curator the plugin's settings name. */
export function makeWikiRebuildClient(input: { endpoint: string; token: string; connect?: typeof connectEngine }): ReturnType<typeof makeWikiClient> {
  return makeWikiClient({
    connect: async () => {
      if (!input.token?.trim()) throw Error('Configure a Curator token with curate:read and curate:trigger.');
      return (input.connect ?? connectEngine)(input.endpoint, input.token);
    },
  });
}
