export type { CallFn, Envelope } from '@vault/client-core';

/** Subset of vault-stats data the skeleton renders. */
export interface VaultStats {
  node_count: number;
  type_counts?: Array<{ type: string; count: number }>;
  field_count?: number;
  relationship_count?: number;
  schema_count?: number;
  [k: string]: unknown;
}

/** A query-nodes result row (subset of the engine's NodeRow). */
export interface NodeRow {
  id: string;
  file_path: string;
  title: string | null;
  types: string[];
  version: number;
  field_count: number;
  fields?: Record<string, unknown>;
}

export interface QueryNodesData {
  nodes: NodeRow[];
  total: number;
}

export type QueryArgs = Record<string, unknown>;
