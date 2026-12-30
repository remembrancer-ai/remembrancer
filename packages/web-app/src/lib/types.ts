/** The parts of tool answers the pages read. Fields the app does not show are left out. */

export interface VaultStats {
  node_count: number;
  type_counts: Array<{ type: string; count: number }>;
  field_count: number;
  relationship_count: number;
  orphan_count: number;
  db_bytes: number;
  watcher: { last_event_at: string | null; state: string };
  retained_transcripts: number;
  extractors?: { active: Array<{ id: string; mediaType: string; extensions?: string[] }>; unavailable: Array<{ id: string; mediaType?: string; extensions?: string[]; missingKey?: string; reason?: string }>; /** Turned off by a setting, whatever keys there are. */ disabled?: Array<{ id: string; mediaType?: string; extensions?: string[] }> };
  search_index?: { status: string; nodes_total: number; nodes_indexed: number; nodes_unindexed: number; pending: number };
}

export interface Fallback { kind?: string; line?: string; message?: string; count?: number; attention?: boolean; last_at?: string }

export interface CuratorRun {
  id: number; ts: string; project: string; trigger: string; dry_run: number; outcome: string;
  cost_usd: number | null; duration_ms: number; error: string | null;
  home_written: number; spine_written: number; themed_created: number; themed_retired: number;
}

export interface CuratorStatus {
  daily_budget: { cap_usd: number | null; spent_usd: number | null; remaining_usd: number | null };
  recent_runs: CuratorRun[];
  queue: { running: boolean; depth: number };
  fallbacks: { needs_attention: number; groups: Fallback[] };
  control: {
    paused: Array<{ project: string; paused_at: string }>;
    corrections: Array<{ project: string; id: number; note: string; created_at: string }>;
  };
  project_wikis: Array<{ project: string; root_node_id: string | null; last_curated_at: string | null }>;
  requests?: { pending: number; fulfilled: number; failed: number };
  topics: Array<{ topic: string; root_node_id: string | null; source: string; cadence: string | null; brief: string | null; last_curated_at: string | null }>;
  on_demand_run: Record<string, unknown> | null;
  server: { started_at: string; next_sweep_at: string | null; last_sweep_at: string | null; wiki_reconciliation_mode: string };
}

export interface NodeRow {
  id: string; title: string | null; file_path: string; types: string[]; version?: number;
  fields?: Record<string, unknown>; file_mtime?: number | string; score?: number;
  match_sources?: string[]; snippet?: string;
}

export interface UndoOperation {
  operation_id: string; timestamp: string; source_tool: string; description: string;
  node_count: number; schema_count: number; global_field_count: number; status: string;
  /** The caller in the Engine's words; null where it was not kept. `whoMade` reads it. */
  made_by?: string | null;
}

export interface CleanupRow {
  id: string; title: string; notes: number; out_of?: number; why?: string;
  /** A value with the notes that hold it, or a note. */
  examples?: Array<{ value: string; notes: number; mostly_on?: string; title?: undefined } | { id: string; title: string; path: string; value?: undefined }>;
  next?: Array<{ tool: string; arguments: Record<string, unknown>; why?: string }>;
}
export interface CleanupReport { notes: number; rows: CleanupRow[]; clear?: Array<{ id: string; title: string }>; not_checked?: Array<{ id: string; title: string; reason: string }> }

export interface DoctorReport {
  integrity: { ok: boolean; messages: string[] };
  size: { db_bytes: number; wal_bytes: number };
  backup: { last_backup_at: string | null; last_backup_ok: boolean; backup_count: number };
  invariants: Array<{ name: string; ok: boolean; count: number; detail: string }>;
}
