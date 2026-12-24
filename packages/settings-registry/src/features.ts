// Settings as features (#756). A setting key often says little alone: `memorySweepEnabled: true`
// does nothing while `memorySweepTypes` and `memorySweepPaths` are both empty, and the link
// sweep's four keys together mean one of several things. This module is the one table that
// reads the keys together: each feature a person would name ("Memories from notes", "Adding
// links"), the keys it reads, its state, a sentence saying what it does with today's values,
// and notices for combinations that switch something on that does nothing.
//
// Owner's choices (2026-12-13, on #756): hand-written here beside `MODEL_JOBS`, computed and
// read-only (the keys stay the only stored truth), returned by `get-settings` whatever else is
// set, and a notice is never a settings issue: each value is valid alone.

import { defaultsFor, descriptorsFor } from './registry.js';
import type { JobModel, ModelJobRow } from './model-jobs.js';

export type FeatureDomain = 'curator' | 'engine';
export const FEATURE_DOMAINS: readonly FeatureDomain[] = ['curator', 'engine'];

/** Where a feature sits: what the nightly run does, what a build reads, defaults, or the Engine. */
export type FeatureSection = 'general' | 'nightly' | 'on-build' | 'defaults' | 'engine';

type Settings = Record<string, unknown>;

export interface FeatureInput {
  /** Effective settings of the curator, engine and vault domains. */
  readonly effective: { readonly curator: Settings; readonly engine: Settings; readonly vault: Settings };
  /** Stored deviations from the defaults, for notices about a value someone set. */
  readonly stored: { readonly curator: Settings; readonly engine: Settings };
  /** The model jobs table (`modelJobs`), which names each feature's models. */
  readonly jobs: readonly ModelJobRow[];
  /** Whether nobody knows what a model costs; asked of the caller, which has the prices. */
  readonly unpriced?: (model: JobModel) => boolean;
}

/** What a feature's reader sees: the inputs, plus helpers over the model jobs. */
interface Ctx {
  readonly s: Settings;
  readonly input: FeatureInput;
  job(id: string): ModelJobRow | undefined;
}

interface FeatureState { readonly id: string; readonly label: string }

/** One feature, as the table lists it. */
export interface Feature {
  readonly feature: string;
  readonly domain: FeatureDomain;
  readonly label: string;
  readonly section: FeatureSection;
  /** The keys this feature owns. Every key of the curator and engine domains is owned by one
   *  feature, or listed in `ADVANCED_SETTING_KEYS` (a test checks it). */
  readonly keys: readonly string[];
  /** Keys owned elsewhere that change what this feature does (`vault.` or `curator.` before one of another domain). */
  readonly alsoReads?: readonly string[];
  /** The model jobs (`MODEL_JOBS`) this feature runs. */
  readonly jobs?: readonly string[];
  /** The states a feature has, when it has some; `state` picks the current one. */
  readonly states?: readonly FeatureState[];
  readonly state?: (ctx: Ctx) => string;
  /** The keys a state writes, by state id, for the states a caller may set (`featureStateChange`).
   *  A state with none (Inactive, On reading nothing) is only ever read. */
  readonly sets?: Readonly<Record<string, (ctx: Ctx) => Record<string, unknown>>>;
  /** What the feature does with the current values, in a sentence without its state's label. */
  readonly summary: (ctx: Ctx) => string;
  /** Combinations that switch something on that does nothing, or that contradict each other. */
  readonly notices?: (ctx: Ctx) => string[];
}

/** One feature's row, as `get-settings` returns it. */
export interface FeatureRow {
  readonly feature: string;
  readonly domain: FeatureDomain;
  readonly label: string;
  readonly section: FeatureSection;
  readonly state: FeatureState | null;
  /** Every state the feature has, each marked settable when `update-settings` can put it there. */
  readonly states?: ReadonlyArray<FeatureState & { readonly settable: boolean }>;
  readonly summary: string;
  readonly keys: readonly string[];
  readonly also_reads?: readonly string[];
  readonly models?: ReadonlyArray<{ job: string; label: string; model: string | null }>;
  readonly notices?: readonly string[];
}

/**
 * Keys no feature owns: limits only an expert would tune, and the prompt overrides, which the
 * Prompts row lists by name but which are no feature's switch.
 */
export const ADVANCED_SETTING_KEYS: Readonly<Record<FeatureDomain, readonly string[]>> = {
  curator: ['topicRequestMaxBytes', 'topicPageRequestMaxBytes', 'topicSourceExcerptMaxBytes'],
  engine: [
    'editsLogRetentionDays', 'extractionCacheRetentionDays', 'syncLogRetentionHours', 'undoRetentionHours',
    'provenanceRequestBytes', 'provenanceComponentBytes', 'provenanceItemCount', 'provenanceOutputBytes',
    'provenanceTotalBytes', 'provenanceCapacityBytes', 'provenanceLeaseHours', 'provenanceFailedRetentionDays',
  ],
};

/**
 * Models that reason the same at every level of `reasoning_effort` and honor only `none`
 * (measured for #429: Qwen 3.7 Plus on OpenRouter), by `provider:model id`.
 */
const IGNORES_REASONING_LEVELS = new Set(['openrouter:qwen/qwen3.7-plus']);
const REASONING_LEVELS = new Set(['low', 'medium', 'high']);

// --- Wording helpers ---

const num = (value: unknown): string => typeof value === 'number' ? value.toLocaleString('en-US') : String(value);
const usd = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/** "a", "a and b", "a, b and c" (or "a, b or c" for a list of exceptions). */
function inWords(items: readonly string[], conjunction: 'and' | 'or' = 'and'): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`;
}

const plural = (count: number, one: string, many = `${one}s`): string => `${num(count)} ${count === 1 ? one : many}`;

/** A model and its output-token cap: "Qwen3.7 Plus, 4,000 tokens a call". */
function modelAndCap(ctx: Ctx, job: string): string {
  const row = ctx.job(job);
  const model = row?.model?.title ?? 'no model';
  // A wiki stage's cap of 0 means the legacy homeMaxTokens (wikiOutputPolicy).
  const set = row?.max_tokens?.[0]?.value;
  const cap = set === 0 ? ctx.input.effective.curator.homeMaxTokens : set;
  return typeof cap === 'number' ? `${model}, ${num(cap)} tokens a call` : model;
}

/** A folder list as people say it: "/" is the vault root. */
/** "7d" → "7 days"; any other length of time as it is written. */
const cadence = (value: string): string => { const days = /^(\d+)d$/.exec(value); return days ? plural(Number(days[1]), 'day') : value; };
const folders = (dirs: readonly string[]): string => inWords(dirs.map(d => d === '/' || d === '' ? 'the vault root' : d));

/** "0 3 * * *" → "every day at 03:00"; anything else is shown as written. */
function cronInWords(cron: string): string {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron);
  if (!m) return `on the schedule "${cron}"`;
  return `every day at ${m[2]!.padStart(2, '0')}:${m[1]!.padStart(2, '0')}`;
}

/** The notices every job of a feature can raise: a model ref that names no model, a refused value. */
function jobNotices(ctx: Ctx, jobs: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of jobs) {
    const row = ctx.job(id);
    if (row?.unresolved) out.push(`${row.label}: ${row.unresolved}`);
    if (row?.issue) out.push(`${row.label}: ${row.issue}`);
  }
  return out;
}

/** A model that reasons the same at every level of `reasoning_effort`. */
const ignoresLevels = (model: { provider: string; model: string } | null | undefined): boolean =>
  !!model && IGNORES_REASONING_LEVELS.has(`${model.provider}:${model.model}`);

/** A wiki stage's output cap: its own, or `homeMaxTokens` for 0 (wikiOutputPolicy). */
function stageCap(ctx: Ctx, stage: string): number {
  const own = ctx.s[`${stage}MaxTokens`];
  return Number(own === 0 ? ctx.s.homeMaxTokens : own);
}

/**
 * The reasoning level a wiki stage sends, as `resolveWikiStagePolicy` (Curator) builds it: its
 * own level, or for `inherit` the client's `reasoningEffort`; none with a budget, which replaces
 * the level, or for `provider-default`.
 */
function stageLevel(ctx: Ctx, stage: string): { level: string; inherited: boolean } | null {
  const effort = ctx.s[`${stage}ReasoningEffort`];
  if (Number(ctx.s[`${stage}ReasoningBudget`]) > 0 || effort === 'provider-default') return null;
  if (effort === 'inherit') {
    const client = text(ctx.s.reasoningEffort);
    return REASONING_LEVELS.has(client) ? { level: client, inherited: true } : null;
  }
  return typeof effort === 'string' && REASONING_LEVELS.has(effort) ? { level: effort, inherited: false } : null;
}

/**
 * A wiki stage's reasoning settings: the combinations `resolveWikiStagePolicy` refuses, which fail
 * every build of a wiki that runs the stage, and a level the stage's model ignores.
 */
function stageReasoningNotices(ctx: Ctx, stage: 'wikiPlanning' | 'wikiPage' | 'wikiHome', job: string, label: string): string[] {
  const effort = ctx.s[`${stage}ReasoningEffort`];
  const budget = Number(ctx.s[`${stage}ReasoningBudget`]);
  const model = ctx.job(job)?.model;
  const explicit = typeof effort === 'string' && effort !== 'inherit' && effort !== 'provider-default';
  const fails = `${label}: wiki builds fail`;
  const out: string[] = [];
  if (model?.provider === 'anthropic' && explicit) {
    out.push(`${fails}: ${model.title} is an Anthropic model, which takes no reasoning level here; set ${stage}ReasoningEffort to inherit or provider-default`);
  }
  if (budget > 0) {
    if (explicit) out.push(`${fails}: ${stage}ReasoningBudget is set and ${stage}ReasoningEffort is "${effort}"; a budget replaces the level, so set the level to inherit or provider-default`);
    if (model && model.provider !== 'openrouter') out.push(`${fails}: a reasoning budget works only on OpenRouter models, and this stage runs on ${model.title}`);
    const cap = stageCap(ctx, stage);
    if (budget >= cap) out.push(`${fails}: ${stage}ReasoningBudget (${num(budget)}) must be below the stage's output cap (${num(cap)})`);
  }
  const sent = stageLevel(ctx, stage);
  if (sent && ignoresLevels(model)) {
    out.push(`${label}: reasoning "${sent.level}"${sent.inherited ? ' (from reasoningEffort)' : ''} has no effect on ${model!.title}, which honors only "none"`);
  }
  return out;
}

/** The kinds the link sweep looks for, as the Curator's `linkTargetTypes` reads them. */
function linkKinds(ctx: Ctx): string[] {
  const own = strings(ctx.s.linkSweepTargetTypes);
  if (own.length > 0) return own;
  const v = ctx.input.effective.vault;
  return [v.projectType, v.personType, v.companyType].filter((t): t is string => typeof t === 'string');
}

const wikiUpkeepLive = (ctx: Ctx): boolean => ctx.s.wikiReconciliationMode === 'live';
const wikiUpkeepWords = (ctx: Ctx): string => ctx.s.wikiReconciliationMode === 'dry-run' ? 'in preview' : 'off';

// --- The table ---

const ON_OFF: readonly FeatureState[] = [{ id: 'off', label: 'Off' }, { id: 'on', label: 'On' }];
const ON_OFF_INACTIVE: readonly FeatureState[] = [...ON_OFF, { id: 'inactive', label: 'Inactive' }];

const CURATOR_FEATURES: readonly Feature[] = [
  {
    feature: 'spending', domain: 'curator', label: 'Spending limits', section: 'general',
    keys: ['dailyBudgetCents', 'runDailyBudgetCents'],
    summary: ({ s }) => {
      const daily = typeof s.dailyBudgetCents === 'number'
        ? `the Curator may spend up to ${usd(s.dailyBudgetCents)} a day on models` : 'the Curator has no daily limit on what it spends on models';
      const runs = s.runDailyBudgetCents === 0 ? 'runs you start yourself are off'
        : typeof s.runDailyBudgetCents === 'number' ? `runs you start yourself have ${usd(s.runDailyBudgetCents)} a day of their own`
          : 'runs you start yourself have no daily limit';
      return `${daily}; ${runs}`;
    },
  },
  {
    feature: 'nightly-run', domain: 'curator', label: 'Nightly run', section: 'general',
    keys: ['sweepAt', 'tz'],
    summary: ({ s }) => `every day at ${text(s.sweepAt) || '05:00'}, ${text(s.tz) ? `in ${text(s.tz)}` : 'in the time zone of the Curator\'s computer'}`,
  },
  {
    feature: 'journal', domain: 'curator', label: 'Journal', section: 'general',
    keys: ['journalEnabled', 'journalModel'], jobs: ['journal'], states: ON_OFF,
    state: ({ s }) => s.journalEnabled === false ? 'off' : 'on',
    sets: { off: () => ({ journalEnabled: false }), on: () => ({ journalEnabled: true }) },
    summary: ctx => ctx.s.journalEnabled === false
      ? 'nothing is written to a journal; the Curator still keeps its own record'
      : `writes an entry in the Curator Journal after every run; its opening lines are by ${modelAndCap(ctx, 'journal')}`,
    notices: ctx => jobNotices(ctx, ['journal']),
  },
  {
    feature: 'wiki-upkeep', domain: 'curator', label: 'Wiki upkeep', section: 'nightly',
    keys: ['wikiReconciliationMode', 'wikiFailureHoldDays', 'topicWebCadence'],
    states: [{ id: 'off', label: 'Off' }, { id: 'preview', label: 'Preview' }, { id: 'on', label: 'On' }],
    state: ({ s }) => s.wikiReconciliationMode === 'live' ? 'on' : s.wikiReconciliationMode === 'dry-run' ? 'preview' : 'off',
    sets: {
      off: () => ({ wikiReconciliationMode: 'off' }), preview: () => ({ wikiReconciliationMode: 'dry-run' }),
      on: () => ({ wikiReconciliationMode: 'live' }),
    },
    summary: ({ s }) => {
      if (s.wikiReconciliationMode === 'dry-run') return 'plans the wiki work each night and writes nothing';
      if (s.wikiReconciliationMode !== 'live') return 'project and topic wikis are built only when you ask';
      const hold = typeof s.wikiFailureHoldDays === 'number' && s.wikiFailureHoldDays > 0
        ? `after a failed build, a wiki waits until something changes, for ${plural(s.wikiFailureHoldDays, 'day')} at most`
        : 'a failed build is tried again every night';
      return `brings every wiki that isn't paused up to date each night; topic wikis that use the web are refreshed every ${cadence(text(s.topicWebCadence) || '7d')}, unless one has its own time; ${hold}`;
    },
  },
  {
    feature: 'early-topic-refresh', domain: 'curator', label: 'Early topic refresh', section: 'nightly',
    keys: ['topicEarlyRefreshEnabled', 'topicEarlyRefreshAssessmentCap', 'topicEarlyRefreshAssessmentModel', 'topicEarlyRefreshAssessmentMaxTokens'],
    alsoReads: ['wikiReconciliationMode'], jobs: ['topic-refresh-check'], states: ON_OFF_INACTIVE,
    state: ctx => ctx.s.topicEarlyRefreshEnabled !== true ? 'off' : wikiUpkeepLive(ctx) ? 'on' : 'inactive',
    sets: { off: () => ({ topicEarlyRefreshEnabled: false }), on: () => ({ topicEarlyRefreshEnabled: true }) },
    summary: ctx => ctx.s.topicEarlyRefreshEnabled !== true
      ? 'topic wikis are refreshed on their schedule only'
      : !wikiUpkeepLive(ctx)
        ? `set on, but it does nothing while wiki upkeep is ${wikiUpkeepWords(ctx)}`
        : `checks new web results for up to ${plural(Number(ctx.s.topicEarlyRefreshAssessmentCap), 'topic wiki')} a night and refreshes one early when they matter; ${modelAndCap(ctx, 'topic-refresh-check')}`,
    notices: ctx => [
      ...(ctx.s.topicEarlyRefreshEnabled === true && !wikiUpkeepLive(ctx)
        ? [`topicEarlyRefreshEnabled is on, but the early check runs only during wiki upkeep, which is ${wikiUpkeepWords(ctx)}`] : []),
      ...(ctx.s.topicEarlyRefreshEnabled === true ? jobNotices(ctx, ['topic-refresh-check']) : []),
    ],
  },
  {
    feature: 'stale-project-nudge', domain: 'curator', label: 'Idle projects', section: 'nightly',
    keys: ['staleProjectDays', 'staleProjectStatus', 'staleSkipStatuses'],
    alsoReads: ['wikiReconciliationMode', 'vault.projectStatusField'], states: ON_OFF_INACTIVE,
    state: ctx => {
      if (text(ctx.s.staleProjectStatus) === '' || ctx.input.effective.vault.projectStatusField === null) return 'off';
      return wikiUpkeepLive(ctx) ? 'on' : 'inactive';
    },
    // On keeps a status already set, else the default. Inactive describes the nightly run, which skips
    // the nudge unless wiki upkeep is live; a sweep of every wiki started on demand always runs it
    // (`runSweep` treats any trigger but the schedule as live), so the words say so.
    sets: {
      off: () => ({ staleProjectStatus: '' }),
      on: ({ s }) => (text(s.staleProjectStatus) === '' ? { staleProjectStatus: defaultsFor('curator').staleProjectStatus } : {}),
    },
    summary: ctx => {
      if (ctx.input.effective.vault.projectStatusField === null) return 'the vault map names no status field for projects, so there is no status to set';
      const status = text(ctx.s.staleProjectStatus);
      if (status === '') return 'idle projects keep their status';
      const skip = strings(ctx.s.staleSkipStatuses);
      const rule = `a project's status to "${status}" when its wiki is more than ${plural(Number(ctx.s.staleProjectDays), 'day')} old${skip.length > 0 ? `, except projects that are ${inWords(skip, 'or')}` : ''}`;
      return wikiUpkeepLive(ctx) ? `sets ${rule}`
        : `when you start a sweep of every wiki, sets ${rule}; the nightly run skips it while wiki upkeep is ${wikiUpkeepWords(ctx)}`;
    },
    // Every install's default sets the nudge while wiki upkeep defaults to off, so only a value
    // someone set raises a notice; the state says Inactive either way.
    notices: ctx => text(ctx.s.staleProjectStatus) !== '' && ctx.input.effective.vault.projectStatusField !== null && !wikiUpkeepLive(ctx)
      && ['staleProjectStatus', 'staleProjectDays', 'staleSkipStatuses'].some(k => Object.hasOwn(ctx.input.stored.curator, k))
      ? [`staleProjectStatus is "${text(ctx.s.staleProjectStatus)}": the nightly run skips the nudge while wiki upkeep is ${wikiUpkeepWords(ctx)}, `
        + 'but a sweep of every wiki you start yourself still applies it'] : [],
  },
  {
    feature: 'memories-from-notes', domain: 'curator', label: 'Memories from notes', section: 'nightly',
    keys: ['memorySweepEnabled', 'memorySweepTypes', 'memorySweepPaths', 'memorySweepCap', 'memorySweepExtractionCap',
      'memorySweepNoteCap', 'memorySweepModel', 'memorySweepMaxTokens'],
    alsoReads: ['memoryCheckEnabled'], jobs: ['memory-sweep'],
    states: [{ id: 'off', label: 'Off' }, { id: 'reads-nothing', label: 'On, reading nothing' }, { id: 'on', label: 'On' }],
    state: ({ s }) => s.memorySweepEnabled !== true ? 'off'
      : strings(s.memorySweepTypes).length === 0 && strings(s.memorySweepPaths).length === 0 ? 'reads-nothing' : 'on',
    sets: { off: () => ({ memorySweepEnabled: false }), on: () => ({ memorySweepEnabled: true }) },
    summary: ctx => {
      const { s } = ctx;
      if (s.memorySweepEnabled !== true) return 'no facts are collected from your notes at night';
      const types = strings(s.memorySweepTypes);
      const paths = strings(s.memorySweepPaths);
      if (types.length === 0 && paths.length === 0) return 'memorySweepTypes and memorySweepPaths are both empty, so it reads nothing';
      const scope = [
        ...(types.length > 0 ? [`reads new and changed nodes of type ${inWords(types, 'or')}`] : []),
        ...(paths.length > 0 ? [`${types.length > 0 ? 'those in' : 'reads new and changed nodes in'} ${folders(paths)}`] : []),
      ].join(' and ');
      // With the nightly check on the notes are read together, so only the per-note cap holds.
      if (s.memoryCheckEnabled === true) return `${scope}, up to ${plural(Number(s.memorySweepExtractionCap), 'node')} a night and ${plural(Number(s.memorySweepNoteCap), 'fact')} from each; ${modelAndCap(ctx, 'memory-sweep')}`;
      return `${scope}, up to ${plural(Number(s.memorySweepExtractionCap), 'node')} and ${plural(Number(s.memorySweepCap), 'fact')} a night (${num(s.memorySweepNoteCap)} per node); ${modelAndCap(ctx, 'memory-sweep')}`;
    },
    notices: ctx => [
      ...(ctx.s.memorySweepEnabled === true && strings(ctx.s.memorySweepTypes).length === 0 && strings(ctx.s.memorySweepPaths).length === 0
        ? ['memorySweepEnabled is on, but memorySweepTypes and memorySweepPaths are both empty, so nothing is read'] : []),
      ...(ctx.s.memorySweepEnabled === true ? jobNotices(ctx, ['memory-sweep']) : []),
    ],
  },
  {
    feature: 'memories-from-chats', domain: 'curator', label: 'Memories from chats', section: 'nightly',
    keys: ['conversationSweepEnabled', 'conversationSweepSettleHours', 'conversationSweepMinUserChars', 'conversationSweepCap',
      'conversationSweepPerConversationCap', 'conversationSweepModel', 'conversationSweepMaxTokens'],
    jobs: ['conversation-sweep'], states: ON_OFF,
    state: ({ s }) => s.conversationSweepEnabled === true ? 'on' : 'off',
    sets: { off: () => ({ conversationSweepEnabled: false }), on: () => ({ conversationSweepEnabled: true }) },
    summary: ctx => {
      const { s } = ctx;
      if (s.conversationSweepEnabled !== true) return 'no facts are collected from your chats';
      return `reads chats that have been quiet for ${plural(Number(s.conversationSweepSettleHours), 'hour')} and in which you wrote at least ${num(s.conversationSweepMinUserChars)} characters, and saves up to ${plural(Number(s.conversationSweepCap), 'fact')} a night (${num(s.conversationSweepPerConversationCap)} per chat); ${modelAndCap(ctx, 'conversation-sweep')}`;
    },
    notices: ctx => ctx.s.conversationSweepEnabled === true ? jobNotices(ctx, ['conversation-sweep']) : [],
  },
  {
    feature: 'checking-memories', domain: 'curator', label: 'Checking memories', section: 'nightly',
    keys: ['memoryCheckEnabled', 'memoryCheckModel', 'memoryDailyBudgetCents'], jobs: ['memory-check'], states: ON_OFF,
    state: ({ s }) => s.memoryCheckEnabled === false ? 'off' : 'on',
    sets: { off: () => ({ memoryCheckEnabled: false }), on: () => ({ memoryCheckEnabled: true }) },
    summary: ctx => ctx.s.memoryCheckEnabled === false
      ? 'memories are checked only when you ask (check-memories). Look at a preview before you turn this on'
      : 'checks the memories that new notes and chats bear on, then older ones, against where they came from and your newest notes; '
        + `the Curator's memory work stops at ${usd(Number(ctx.s.memoryDailyBudgetCents))} a day; ${modelAndCap(ctx, 'memory-check')}`,
    notices: ctx => {
      if (ctx.s.memoryCheckEnabled === false) return [];
      const model = ctx.job('memory-check')?.model;
      return [...jobNotices(ctx, ['memory-check']), ...(model && ctx.input.unpriced?.(model)
        ? [`${model.title} has no price in Settings/Models, so the nightly limit can't be kept: nothing is checked at night, and a new memory is only compared with the others as it is saved`] : [])];
    },
  },
  {
    feature: 'notes-from-chats', domain: 'curator', label: 'Notes from chats', section: 'nightly',
    keys: ['conversationCaptureMode', 'conversationCaptureSettleHours', 'conversationCaptureInitialLookbackDays',
      'conversationCaptureMinAssistantChars', 'conversationCaptureEvaluationCap', 'conversationCaptureArtifactCap',
      'conversationCaptureWriteCap', 'conversationCaptureModel', 'conversationCapturePlannerMaxTokens',
      'conversationCaptureCoverageModel', 'conversationCaptureCoverageMaxTokens', 'conversationCaptureComposerMaxTokens'],
    jobs: ['conversation-capture', 'conversation-capture-coverage'],
    states: [{ id: 'off', label: 'Off' }, { id: 'preview', label: 'Preview' }, { id: 'on', label: 'Live' }],
    state: ({ s }) => s.conversationCaptureMode === 'live' ? 'on' : s.conversationCaptureMode === 'preview' ? 'preview' : 'off',
    sets: {
      off: () => ({ conversationCaptureMode: 'off' }), preview: () => ({ conversationCaptureMode: 'preview' }),
      on: () => ({ conversationCaptureMode: 'live' }),
    },
    summary: ctx => {
      const { s } = ctx;
      if (s.conversationCaptureMode === 'off') return 'nothing is saved from your chats';
      const which = `chats that have been quiet for ${plural(Number(s.conversationCaptureSettleHours), 'hour')} and whose answers come to at least ${num(s.conversationCaptureMinAssistantChars)} characters (the first run looks back ${plural(Number(s.conversationCaptureInitialLookbackDays), 'day')})`;
      if (s.conversationCaptureMode === 'preview') return `shows what it would save from ${which}, and saves nothing`;
      return `saves useful answers from ${which}. It reads up to ${plural(Number(s.conversationCaptureEvaluationCap), 'chat')} a night and writes up to ${plural(Number(s.conversationCaptureWriteCap), 'node')}, ${num(s.conversationCaptureArtifactCap)} per chat; ${ctx.job('conversation-capture')?.model?.title ?? 'no model'}`;
    },
    notices: ctx => ctx.s.conversationCaptureMode === 'off' ? [] : jobNotices(ctx, ['conversation-capture', 'conversation-capture-coverage']),
  },
  {
    feature: 'typing-notes', domain: 'curator', label: 'Giving nodes a type', section: 'nightly',
    keys: ['orgSweepEnabled', 'orgTypePaths', 'orgTypeExcludePaths', 'orgTypeExclude', 'orgTypeCap', 'orgSweepModel', 'orgSweepMaxTokens'],
    jobs: ['note-typing'], states: ON_OFF,
    state: ({ s }) => s.orgSweepEnabled === true ? 'on' : 'off',
    // orgSweepEnabled is the whole sweep's switch: off stops filing notes too (the preview lists it).
    sets: { off: () => ({ orgSweepEnabled: false }), on: () => ({ orgSweepEnabled: true }) },
    summary: ctx => {
      const { s } = ctx;
      if (s.orgSweepEnabled !== true) return 'nodes without a type are left as they are';
      const paths = strings(s.orgTypePaths);
      const excluded = strings(s.orgTypeExcludePaths);
      const never = strings(s.orgTypeExclude);
      const where = paths.length > 0 ? `under ${folders(paths)}` : 'anywhere outside the settings folder';
      return `gives nodes without a type one, up to ${num(s.orgTypeCap)} a night, ${where}${excluded.length > 0 ? ` except under ${folders(excluded)}` : ''}${never.length > 0 ? `; never ${inWords(never, 'or')}` : ''}; ${modelAndCap(ctx, 'note-typing')}`;
    },
    notices: ctx => ctx.s.orgSweepEnabled === true ? jobNotices(ctx, ['note-typing']) : [],
  },
  {
    feature: 'filing-notes', domain: 'curator', label: 'Filing nodes', section: 'nightly',
    keys: ['orgMoveEnabled', 'orgMovePaths', 'orgMovePin', 'orgMoveCap'], alsoReads: ['orgSweepEnabled'], states: ON_OFF,
    state: ({ s }) => s.orgSweepEnabled === true && s.orgMoveEnabled !== false && strings(s.orgMovePaths).length > 0 ? 'on' : 'off',
    // On needs the organization sweep too, which also turns typing on; folders come back as the default when none are left.
    sets: {
      off: () => ({ orgMoveEnabled: false }),
      on: ({ s }) => ({
        orgMoveEnabled: true, orgSweepEnabled: true,
        ...(strings(s.orgMovePaths).length === 0 ? { orgMovePaths: defaultsFor('curator').orgMovePaths } : {}),
      }),
    },
    summary: ({ s }) => {
      if (s.orgSweepEnabled !== true) return 'nodes are not moved at night (orgSweepEnabled is off)';
      if (s.orgMoveEnabled === false) return 'nodes are not moved at night (orgMoveEnabled is off)';
      const dirs = strings(s.orgMovePaths);
      if (dirs.length === 0) return 'nodes are not moved: orgMovePaths is empty';
      const pins = strings(s.orgMovePin);
      return `moves typed nodes from ${folders(dirs)} (not ${dirs.length === 1 ? 'its' : 'their'} subfolders) to their type's folder, up to ${num(s.orgMoveCap)} a night${pins.length > 0 ? `; never moves ${inWords(pins, 'or')}` : ''}`;
    },
  },
  {
    feature: 'adding-links', domain: 'curator', label: 'Adding links', section: 'nightly',
    keys: ['linkSweepEnabled', 'linkSweepMode', 'linkSweepSchedule', 'linkSweepQuietMinutes', 'linkSweepBacklog',
      'linkSweepTargetTypes', 'linkSweepNoteCap'],
    alsoReads: ['vault.personType', 'vault.companyType', 'vault.projectType'],
    states: [{ id: 'off', label: 'Off' }, { id: 'report', label: 'Report only' }, { id: 'apply', label: 'Adding links' }, { id: 'inactive', label: 'Inactive' }],
    notices: ctx => ctx.s.linkSweepEnabled === true && linkKinds(ctx).length === 0
      ? ['linkSweepEnabled is on, but linkSweepTargetTypes is empty and the vault map names no project, person or company type, so nothing is read'] : [],
    state: ctx => ctx.s.linkSweepEnabled !== true ? 'off' : linkKinds(ctx).length === 0 ? 'inactive'
      : ctx.s.linkSweepMode === 'apply' ? 'apply' : 'report',
    sets: {
      off: () => ({ linkSweepEnabled: false }),
      report: () => ({ linkSweepEnabled: true, linkSweepMode: 'report' }),
      apply: () => ({ linkSweepEnabled: true, linkSweepMode: 'apply' }),
    },
    summary: ctx => {
      const { s } = ctx;
      if (s.linkSweepEnabled !== true) return s.linkSweepMode === 'apply' ? 'set to add links when turned on' : 'set to list links when turned on';
      if (linkKinds(ctx).length === 0) return 'set on, but it has no types to look for: linkSweepTargetTypes is empty and the vault map names no project, person or company type';
      const when = s.linkSweepSchedule === 'timer' ? 'every 30 minutes' : 'every night';
      const order = s.linkSweepBacklog === 'off' ? 'reads new nodes only' : 'reads new nodes first, then those it has never read, fewest links first';
      const quiet = Number(s.linkSweepQuietMinutes) > 0 ? `, and skips nodes edited in the last ${plural(Number(s.linkSweepQuietMinutes), 'minute')}` : '';
      const targets = strings(s.linkSweepTargetTypes);
      const v = ctx.input.effective.vault;
      const of = targets.length > 0 ? `nodes of type ${inWords(targets, 'or')}`
        : inWords([...(v.personType !== null ? ['people'] : []), ...(v.companyType !== null ? ['companies'] : []), ...(v.projectType !== null ? ['projects'] : [])]);
      const read = `${order}, up to ${plural(Number(s.linkSweepNoteCap), 'node')} a run${quiet}`;
      if (s.linkSweepMode !== 'apply') return `lists missing links to ${of} in the journal ${when}, and changes nothing; ${read}`;
      return `adds missing links to people (names of two or more words) and companies ${when}; ${read}. Other missing links are listed in the journal`;
    },
  },
  {
    feature: 'filling-fields', domain: 'curator', label: 'Filling fields', section: 'nightly',
    keys: ['fieldGuessEnabled', 'fieldGuessCap', 'fieldGuessModel', 'fieldGuessMaxTokens'], jobs: ['field-guess'], states: ON_OFF,
    state: ({ s }) => s.fieldGuessEnabled === false || s.fieldGuessCap === 0 ? 'off' : 'on',
    sets: {
      off: () => ({ fieldGuessEnabled: false }),
      on: ({ s }) => ({ fieldGuessEnabled: true, ...(s.fieldGuessCap === 0 ? { fieldGuessCap: defaultsFor('curator').fieldGuessCap } : {}) }),
    },
    summary: ctx => ctx.s.fieldGuessEnabled === false ? 'empty fields are not filled at night (fieldGuessEnabled is off)'
      : ctx.s.fieldGuessCap === 0 ? 'empty fields are not filled at night (fieldGuessCap is 0)'
        : `fills the empty fields you let a model fill, up to ${plural(Number(ctx.s.fieldGuessCap), 'model call')} a night; ${modelAndCap(ctx, 'field-guess')}`,
    notices: ctx => ctx.s.fieldGuessEnabled === false || ctx.s.fieldGuessCap === 0 ? [] : jobNotices(ctx, ['field-guess']),
  },
  {
    feature: 'wiki-builds', domain: 'curator', label: 'Wiki builds', section: 'on-build',
    keys: ['meetingReads', 'noteReads', 'bodyCharCap', 'semanticGapFill', 'semanticGapFillLimit', 'semanticGapFillBodyReads',
      'wikiPageCreatesPerRun', 'archetypeTotalCap', 'archetypeKindCap', 'wikiTaskOnlyRefreshDays', 'projectHomeProvenanceEnabled',
      'memoryWriteEnabled', 'memoryWriteCap', 'webSearchResults', 'webFetchTop', 'webFetchCharCap',
      'wikiPlanningModel', 'wikiPlanningMaxTokens', 'wikiPlanningReasoningEffort', 'wikiPlanningReasoningBudget',
      'wikiPageModel', 'wikiPageMaxTokens', 'wikiPageReasoningEffort', 'wikiPageReasoningBudget',
      'wikiHomeModel', 'wikiHomeMaxTokens', 'wikiHomeReasoningEffort', 'wikiHomeReasoningBudget'],
    jobs: ['wiki-planning', 'wiki-pages', 'wiki-home'],
    summary: ctx => {
      const { s } = ctx;
      const cut = typeof s.bodyCharCap === 'number' ? `each cut at ${num(s.bodyCharCap)} characters` : 'however long';
      const parts = [`read up to ${plural(Number(s.meetingReads), 'meeting')} and ${plural(Number(s.noteReads), 'other node')} in full (${cut})`];
      if (s.semanticGapFill !== false) {
        parts[0] += `, plus up to ${num(s.semanticGapFillLimit)} related nodes that aren't linked (${num(s.semanticGapFillBodyReads)} of them read)`;
      }
      parts.push(s.wikiPageCreatesPerRun === 0 ? 'add no pages on their own'
        : `add up to ${plural(Number(s.wikiPageCreatesPerRun), 'page')} a build (${num(s.archetypeTotalCap)} in all, ${num(s.archetypeKindCap)} of one page type)`);
      parts.push(s.wikiTaskOnlyRefreshDays === 0 ? 'rewrite the text when only tasks change, too'
        : `when only tasks change, update the task lists, and rewrite the text every ${plural(Number(s.wikiTaskOnlyRefreshDays), 'day')} at most`);
      if (s.projectHomeProvenanceEnabled === true) parts.push('record what a home was written from');
      parts.push(s.memoryWriteEnabled === false ? 'save no facts' : `save up to ${plural(Number(s.memoryWriteCap), 'fact')} a build`);
      parts.push(`with the web, look at ${plural(Number(s.webSearchResults), 'result')} and read the first ${num(s.webFetchTop)} (${num(s.webFetchCharCap)} characters each)`);
      const stage = (label: string, job: string, key: string) => {
        const budget = s[`${key}ReasoningBudget`];
        return `${label}: ${modelAndCap(ctx, job).replace(' a call', '')}${typeof budget === 'number' && budget > 0 ? `, reasoning budget ${num(budget)}` : ''}`;
      };
      return `builds ${parts.join('; ')}. ${[stage('Planning', 'wiki-planning', 'wikiPlanning'), stage('pages', 'wiki-pages', 'wikiPage'), stage('home and dossiers', 'wiki-home', 'wikiHome')].join('; ')}`;
    },
    notices: ctx => [
      ...stageReasoningNotices(ctx, 'wikiPlanning', 'wiki-planning', 'Wiki planning'),
      ...stageReasoningNotices(ctx, 'wikiPage', 'wiki-pages', 'Wiki pages'),
      ...stageReasoningNotices(ctx, 'wikiHome', 'wiki-home', 'Wiki homes and dossiers'),
      ...jobNotices(ctx, ['wiki-planning', 'wiki-pages', 'wiki-home']),
    ],
  },
  {
    feature: 'dossiers', domain: 'curator', label: 'Dossiers', section: 'on-build',
    keys: ['dossierBodyReads', 'dossierSections'],
    alsoReads: ['webSearchResults', 'webFetchTop', 'webFetchCharCap', 'wikiHomeModel', 'wikiHomeMaxTokens', 'wikiHomeReasoningEffort', 'wikiHomeReasoningBudget'],
    jobs: ['wiki-home'],
    summary: ({ s }) => {
      const reads = s.dossierBodyReads === 0 ? 'read no meetings or nodes in full, only their titles'
        : `read the newest ${plural(Number(s.dossierBodyReads), 'meeting or node', 'meetings and nodes')} about the subject in full (4,000 characters each)`;
      return `dossiers ${reads}, and have ${text(s.dossierSections) === '' ? 'the built-in sections' : 'the sections in dossierSections'}. They use the web only when you ask for it; written by the model for wiki homes`;
    },
  },
  {
    feature: 'defaults', domain: 'curator', label: 'Defaults for every job', section: 'defaults',
    keys: ['model', 'reasoningEffort', 'homeMaxTokens'],
    summary: ({ s, input }) => {
      const model = input.jobs.find(r => r.domain === 'curator' && r.inherited_from === 'model')?.model?.title ?? text(s.model).replace(/^\[\[|\]\]$/g, '');
      const effort = text(s.reasoningEffort);
      return `a job with no settings of its own uses ${model}, ${effort === '' ? 'the provider\'s usual reasoning' : `"${effort}" reasoning`} and up to ${num(s.homeMaxTokens)} tokens a call`;
    },
    notices: ({ s, input }) => {
      const effort = text(s.reasoningEffort);
      if (!REASONING_LEVELS.has(effort)) return [];
      // Jobs that send reasoningEffort: those that read it directly, and wiki stages left at inherit.
      const stageOf: Record<string, string> = { 'wiki-planning': 'wikiPlanning', 'wiki-pages': 'wikiPage', 'wiki-home': 'wikiHome' };
      const ctx: Ctx = { s, input, job: id => input.jobs.find(r => r.job === id) };
      const ignoring = input.jobs.filter(r => r.domain === 'curator' && r.inactive === undefined && ignoresLevels(r.model) && (
        r.reasoning?.some(k => k.key === 'reasoningEffort')
        || (stageOf[r.job] !== undefined && stageLevel(ctx, stageOf[r.job]!)?.inherited === true)));
      if (ignoring.length === 0) return [];
      const models = [...new Set(ignoring.map(r => r.model!.title))];
      return [`reasoningEffort "${effort}" has no effect on ${inWords(models)}, which ${models.length === 1 ? 'honors' : 'honor'} only "none"; ${plural(ignoring.length, 'job')} run on ${models.length === 1 ? 'it' : 'them'} with this setting`];
    },
  },
  {
    feature: 'prompts', domain: 'curator', label: 'Prompts', section: 'defaults',
    keys: descriptorsFor('curator').map(d => d.key).filter(k => /^curator.+Prompt$/.test(k)),
    summary: ({ s }) => {
      const own = Object.keys(s).filter(k => /^curator.+Prompt$/.test(k) && text(s[k]) !== '');
      return own.length === 0 ? 'the built-in instructions are used for everything' : `your own are used for ${inWords(own)}, and the built-in ones for the rest`;
    },
  },
];

const ENGINE_FEATURES: readonly Feature[] = [
  {
    feature: 'reading-attachments', domain: 'engine', label: 'Reading attachments', section: 'engine',
    keys: ['extractionEnabled', 'visionProvider', 'visionModel'], jobs: ['images', 'scanned-pdfs', 'audio'],
    states: [{ id: 'off', label: 'Free readers only' }, { id: 'on', label: 'On' }],
    state: ({ s }) => s.extractionEnabled === false ? 'off' : 'on',
    sets: { off: () => ({ extractionEnabled: false }), on: () => ({ extractionEnabled: true }) },
    summary: ctx => {
      if (ctx.s.extractionEnabled === false) return 'only the free readers are used: Markdown, Office files, PDFs with text and SVG';
      const title = (job: string) => ctx.job(job)?.model?.title ?? 'no model';
      return `${title('images')} reads pictures, ${title('scanned-pdfs')} reads scanned PDFs, and ${title('audio')} transcribes recordings`;
    },
    notices: ctx => {
      const out: string[] = [];
      if (ctx.s.visionProvider !== 'model' && Object.hasOwn(ctx.input.stored.engine, 'visionModel')) {
        out.push(`visionModel (${text(ctx.s.visionModel).replace(/^\[\[|\]\]$/g, '')}) is not used while visionProvider is "${String(ctx.s.visionProvider)}"`);
      }
      if (ctx.s.extractionEnabled !== false && ctx.s.visionProvider === 'model') out.push(...jobNotices(ctx, ['images']));
      return out;
    },
  },
  {
    feature: 'merging-memories', domain: 'engine', label: 'Merging memories', section: 'engine',
    keys: ['memoryConsolidationModel', 'memoryMergeScores'], jobs: ['memory-merging', 'merge-scores'], alsoReads: ['curator.memoryCheckEnabled'],
    summary: ctx => {
      const trial = ctx.s.memoryMergeScores === 'record' ? '. A trial also scores each decision on this computer (#775)' : '';
      const nightly = ctx.input.effective.curator.memoryCheckEnabled === true ? ', for what you say yourself (the nightly check does the rest)' : '';
      return `${ctx.job('memory-merging')?.model?.title ?? 'no model'} decides whether a new memory repeats, updates or contradicts one already kept${nightly}${trial}`;
    },
    notices: ctx => jobNotices(ctx, ['memory-merging']),
  },
  {
    feature: 'nightly-tidy', domain: 'engine', label: 'Nightly tidy', section: 'engine',
    keys: ['normalizeCron', 'normalizeQuiescenceMinutes'], states: ON_OFF,
    state: ({ s }) => text(s.normalizeCron) === '' ? 'off' : 'on',
    // On needs a schedule, which no state can choose: set normalizeCron.
    sets: { off: () => ({ normalizeCron: '' }) },
    summary: ({ s }) => text(s.normalizeCron) === ''
      ? 'files are not tidied on a schedule'
      : `writes files again in the Engine's format ${cronInWords(text(s.normalizeCron))}, skipping those edited in the last ${plural(Number(s.normalizeQuiescenceMinutes), 'minute')}`,
  },
  {
    feature: 'link-repair', domain: 'engine', label: 'Link repair at start', section: 'engine',
    keys: ['linkRepair'],
    states: [{ id: 'on', label: 'On' }, { id: 'report', label: 'Report only' }, { id: 'off', label: 'Off' }],
    state: ({ s }) => s.linkRepair === 'report' ? 'report' : s.linkRepair === 'off' ? 'off' : 'on',
    sets: { on: () => ({ linkRepair: 'on' }), report: () => ({ linkRepair: 'report' }), off: () => ({ linkRepair: 'off' }) },
    summary: ({ s }) => s.linkRepair === 'report' ? 'at each Engine start, logs the links it would repair, and writes nothing'
      : s.linkRepair === 'off' ? 'links are not checked at start; vault-doctor still reports broken ones'
        : 'at each Engine start, repairs links that Obsidian can\'t follow',
  },
  {
    feature: 'folders-left-out', domain: 'engine', label: 'Folders left out', section: 'engine',
    keys: ['excludeDirs'],
    summary: ({ s }) => {
      const dirs = strings(s.excludeDirs);
      return dirs.length === 0 ? 'every folder is read' : `the Engine ignores ${folders(dirs)}`;
    },
  },
  {
    feature: 'feature-notes', domain: 'engine', label: 'Features notes', section: 'engine',
    keys: ['featureNotes'], states: ON_OFF,
    state: ({ s }) => s.featureNotes === true ? 'on' : 'off',
    sets: { off: () => ({ featureNotes: false }), on: () => ({ featureNotes: true }) },
    summary: ({ s }) => s.featureNotes === true
      ? 'the Curator\'s and the Engine\'s settings folders each have a Features note that says what each feature does'
      : 'no Features notes are written',
  },
  {
    feature: 'backups', domain: 'engine', label: 'Backups', section: 'engine',
    keys: ['backupsEnabled', 'backupIntervalHours', 'backupKeep'], states: ON_OFF,
    state: ({ s }) => s.backupsEnabled === false ? 'off' : 'on',
    sets: { off: () => ({ backupsEnabled: false }), on: () => ({ backupsEnabled: true }) },
    summary: ({ s }) => s.backupsEnabled === false ? 'no database backups are made'
      : `a database backup every ${plural(Number(s.backupIntervalHours), 'hour')}, the newest ${num(s.backupKeep)} kept`,
  },
];

export const FEATURES: readonly Feature[] = [...CURATOR_FEATURES, ...ENGINE_FEATURES];

function rowFor(feature: Feature, input: FeatureInput): FeatureRow {
  const s = input.effective[feature.domain];
  const ctx: Ctx = { s, input, job: id => input.jobs.find(r => r.job === id) };
  const stateId = feature.state?.(ctx);
  const state = stateId === undefined ? null : feature.states?.find(st => st.id === stateId) ?? null;
  const notices = feature.notices?.(ctx) ?? [];
  const models = feature.jobs?.map(id => {
    const row = ctx.job(id);
    return { job: id, label: row?.label ?? id, model: row?.model?.title ?? null };
  });
  return {
    feature: feature.feature, domain: feature.domain, label: feature.label, section: feature.section,
    state,
    ...(feature.states ? { states: feature.states.map(st => ({ ...st, settable: feature.sets?.[st.id] !== undefined })) } : {}),
    summary: feature.summary(ctx), keys: feature.keys,
    ...(feature.alsoReads ? { also_reads: feature.alsoReads } : {}),
    ...(models && models.length > 0 ? { models } : {}),
    ...(notices.length > 0 ? { notices } : {}),
  };
}

/** Every feature's row, or only `domains`' features, in table order. */
export function settingsFeatures(input: FeatureInput, domains: readonly FeatureDomain[] = FEATURE_DOMAINS): FeatureRow[] {
  return FEATURES.filter(f => domains.includes(f.domain)).map(f => rowFor(f, input));
}

/** What setting a feature's state would write, or why it can't be set. */
export type FeatureStateChange =
  | { readonly ok: true; readonly domain: FeatureDomain; readonly patch: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

/**
 * The patch that puts `feature` in `state` (#756): the keys that state writes whose values differ
 * from today's, for the domain the feature belongs to. `update-settings` applies it, or previews
 * it, like any other patch; an empty patch means the feature is already in that state.
 */
export function featureStateChange(feature: string, state: string, input: FeatureInput): FeatureStateChange {
  const f = FEATURES.find(x => x.feature === feature);
  if (!f) {
    const settable = FEATURES.filter(x => x.sets).map(x => x.feature);
    return { ok: false, error: `No feature "${feature}". Features with states you can set: ${settable.join(', ')}.` };
  }
  const settable = Object.keys(f.sets ?? {});
  if (settable.length === 0) {
    return { ok: false, error: `${f.label} has no states to set; change its settings instead: ${f.keys.join(', ')}.` };
  }
  const set = f.sets?.[state];
  if (!set) {
    const named = f.states?.find(st => st.id === state);
    const options = settable.map(id => `${id} (${f.states?.find(st => st.id === id)?.label ?? id})`).join(', ');
    return {
      ok: false,
      error: named
        ? `${f.label}: "${named.label}" is a state the settings put it in, not one you can set. You can set: ${options}.`
        : `${f.label} has no state "${state}". You can set: ${options}.`,
    };
  }
  const s = input.effective[f.domain];
  const wanted = set({ s, input, job: id => input.jobs.find(r => r.job === id) });
  // Only what differs: a feature already in the state gives an empty patch, and writes nothing.
  const patch = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => JSON.stringify(s[key]) !== JSON.stringify(value)));
  return { ok: true, domain: f.domain, patch };
}

/** A feature whose state or summary differs between two readings of the table. */
export interface FeatureChange {
  readonly feature: string;
  readonly label: string;
  /** The state's label before and after; absent when the state did not change. */
  readonly state_from?: string | null;
  readonly state_to?: string | null;
  /** What the feature does after the change. */
  readonly summary: string;
  readonly notices?: readonly string[];
}

/** The features a change of settings moves (an `update-settings` patch, say), in table order. */
export function featureChanges(before: readonly FeatureRow[], after: readonly FeatureRow[]): FeatureChange[] {
  const old = new Map(before.map(row => [row.feature, row]));
  const changes: FeatureChange[] = [];
  for (const row of after) {
    const was = old.get(row.feature);
    if (!was) continue;
    const stateMoved = (was.state?.id ?? null) !== (row.state?.id ?? null);
    if (!stateMoved && was.summary === row.summary && JSON.stringify(was.notices ?? []) === JSON.stringify(row.notices ?? [])) continue;
    changes.push({
      feature: row.feature, label: row.label,
      ...(stateMoved ? { state_from: was.state?.label ?? null, state_to: row.state?.label ?? null } : {}),
      summary: row.summary,
      ...(row.notices ? { notices: row.notices } : {}),
    });
  }
  return changes;
}
