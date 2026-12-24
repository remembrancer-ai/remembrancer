import type {
  ProvenanceComparison,
  ProvenanceInspectData,
  Issue,
} from '@vault/query-core';
export type InspectorTarget = {
  nodeId: string;
  title: string | null;
  path: string | null;
};
export type InspectionPage<S extends ProvenanceInspectData['select']> = Extract<
  ProvenanceInspectData,
  { select: S }
>;
export type ReadState<T> = {
  data: T | null;
  loading: boolean;
  error: string | null;
  stale: boolean;
  readAt: string | null;
  warnings: Issue[];
};
export const emptyRead = <T>(): ReadState<T> => ({
  data: null,
  loading: false,
  error: null,
  stale: false,
  readAt: null,
  warnings: [],
});
export const comparisonLabels: Record<ProvenanceComparison, string> = {
  unchanged: 'Source unchanged since this build',
  changed: 'Source changed since this build',
  missing: 'Source deleted',
  unavailable: 'Source could not be checked',
  comparison_unknown: 'Source cannot be compared',
  expected_self_transition: 'Changed by this build itself',
};
export const currentProvenanceLabels = {
  captured: 'There is a record of how this was built.',
  unknown_legacy: 'This was written before build records were kept.',
  not_recorded: 'There is no build record.',
  unavailable: 'Build records can\'t be read right now.',
  unknown: 'It is not known whether there is a build record.',
} as const;
export const dependencyCoverageLabels = {
  complete_direct: 'All of its sources were checked.',
  direct_with_opaque_components: 'Some of its sources can\'t be checked one by one.',
  unknown: 'It is not known whether every source was checked.',
} as const;
export const inputRoleLabels = {
  source_material: 'Source',
  generated_context: 'Wiki page',
  human_correction: 'Your correction',
  engine_projection: 'Vault data',
} as const;
