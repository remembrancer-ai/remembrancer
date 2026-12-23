import { unwrapEnvelope } from '@vault/client-core';
import type { CallFn, Envelope, QueryArgs, QueryNodesData, VaultStats } from './types.js';

export { unwrapEnvelope };

export interface EngineClient {
  vaultStats(): Promise<Envelope<VaultStats>>;
  queryNodes(args: QueryArgs): Promise<Envelope<QueryNodesData>>;
}

/** Typed read-only wrappers over a CallFn. No mutation tools in the skeleton. */
export function makeEngineClient(call: CallFn): EngineClient {
  return {
    vaultStats: async () => unwrapEnvelope<VaultStats>(await call({ name: 'vault-stats', arguments: {} })),
    queryNodes: async (args) => unwrapEnvelope<QueryNodesData>(await call({ name: 'query-nodes', arguments: args })),
  };
}
