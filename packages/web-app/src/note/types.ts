import { useMemo } from 'react';
import { useTool } from '../lib/data.js';
import { engine, ToolError } from '../lib/server.js';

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

/** The vault map names a type for daily notes and one for tasks whether or not the vault has it: said so, and where to change it. */
export const withoutType = (error: unknown, type: string, what: string): unknown =>
  error instanceof ToolError && error.code === 'UNKNOWN_TYPE' ? new Error(`Your vault has no “${type}” type, which its vault map names for ${what}. Add the type on the Schema page, or choose another in Settings, under Vault map.`) : error;
