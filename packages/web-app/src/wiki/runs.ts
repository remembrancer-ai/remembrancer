import { counted } from '../lib/format.js';
import type { CuratorRun, CuratorStatus } from '../lib/types.js';

/** The runs of one wiki, newest first. */
export const runsOf = (status: CuratorStatus | undefined, name: string): CuratorRun[] => (status?.recent_runs ?? []).filter((run) => run.project === name && run.dry_run === 0);
/** Whether a run wrote pages, which one that found nothing new or failed did not. */
export const built = (run: CuratorRun): boolean => run.home_written + run.spine_written + run.themed_created > 0;

const OUTCOMES: Record<string, string> = { error: 'Failed', skipped_budget: 'Not run: daily cap reached', skipped_paused: 'Not run: paused', skipped_unchanged: 'Nothing had changed', skipped_mode_disabled: 'Nightly builds are off' };

/** What a run came to, in words. */
export const runText = (run: CuratorRun): string => (built(run) ? `${counted(run.home_written + run.spine_written + run.themed_created, 'page')} written` : OUTCOMES[run.outcome] ?? run.outcome.replaceAll('_', ' '));

/** The state a wiki shows. Its page can still say "current" from before a build that then failed, or that never wrote it. */
export const shownStatus = (status: string | null, latest: CuratorRun | undefined): string | null => (status === 'current' && latest?.outcome === 'error' ? 'failed' : status);
