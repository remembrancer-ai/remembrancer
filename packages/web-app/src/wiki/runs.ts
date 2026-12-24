import { failedBuild } from '@vault/viz-ui';
import { ago, counted } from '../lib/format.js';
import type { CuratorRun, CuratorStatus, NodeRow } from '../lib/types.js';

export const one = (value: unknown): string => String(Array.isArray(value) ? value[0] ?? '' : value ?? '');
/** A `wiki_for` value as the name of the note it points to: a path or a [[link]]. */
export const rootName = (value: unknown): string => one(value).replace(/^\[\[|\]\]$/g, '').split('|')[0]!.split('/').pop()!.replace(/\.md$/, '');

/** The runs of one wiki, newest first. */
export const runsOf = (status: CuratorStatus | undefined, name: string): CuratorRun[] => (status?.recent_runs ?? []).filter((run) => run.project === name && run.dry_run === 0);
/** Whether a run wrote pages, which one that found nothing new or failed did not. */
export const built = (run: CuratorRun): boolean => run.home_written + run.spine_written + run.themed_created > 0;

const OUTCOMES: Record<string, string> = { error: 'Failed', skipped_budget: 'Not built: daily limit reached', skipped_paused: 'Not built: paused', skipped_unchanged: 'Nothing had changed', skipped_mode_disabled: 'Not built: nightly builds are off' };

/** What a run came to, in words. */
export const runText = (run: CuratorRun): string => (built(run) ? `${counted(run.home_written + run.spine_written + run.themed_created, 'page')} written` : OUTCOMES[run.outcome] ?? run.outcome.replaceAll('_', ' '));

/** Why a run failed, in words, with the Curator's own message behind them. Its cost has a column of its own. */
export const runFailure = (run: CuratorRun) => (run.outcome === 'error' ? failedBuild({ error: run.error, cost_usd: null }) : run.error ? { text: run.error, raw: null } : null);

/** What a wiki with no build that wrote shows for its last one: a run that was only skipped didn't fail. */
export const lastTry = (run: CuratorRun | undefined): string => (!run ? '—' : run.outcome === 'error' ? `failed ${ago(run.ts)}` : runText(run));

/** The state a wiki shows. Its page can still say "current" or "behind" after a build that failed. */
export const shownStatus = (status: string | null, latest: CuratorRun | undefined): string | null => ((status === 'current' || status === 'behind') && latest?.outcome === 'error' ? 'failed' : status);

/** The wiki homes that failed their last build, or that are behind without having failed. A dossier's builds are recorded under its page's title. */
export const homesThatAre = (state: 'failed' | 'behind', homes: readonly NodeRow[], status: CuratorStatus | undefined): NodeRow[] => homes.filter((home) => {
  const latest = runsOf(status, rootName(home.fields?.['wiki_for']))[0] ?? runsOf(status, home.title ?? '')[0];
  return shownStatus(one(home.fields?.['wiki_status']), latest) === state;
});
