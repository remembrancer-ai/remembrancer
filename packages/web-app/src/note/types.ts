import { useMemo } from 'react';
import { useTool } from '../lib/data.js';
import { engine } from '../lib/server.js';

export interface TypeRow { name: string; display_name: string | null; node_count: number; has_schema: boolean; claim_count: number | null; default_directory: string | null }

/** Every kind the vault knows, most used first. */
export function useTypes(): TypeRow[] {
  const { data } = useTool<TypeRow[]>(engine, 'list-schemas');
  return useMemo(() => [...(data ?? [])].sort((a, b) => b.node_count - a.node_count || a.name.localeCompare(b.name)), [data]);
}

export function useVizTypeNames(): string[] {
  const types = useTypes();
  return useMemo(() => types.map((type) => type.name), [types]);
}
