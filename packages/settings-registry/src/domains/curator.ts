import type { SettingDescriptor } from '../types.js';

export interface CuratorSettings {
  wikiPlanningMaxTokens: number; wikiPageMaxTokens: number; wikiHomeMaxTokens: number;
  wikiPlanningReasoningEffort: 'inherit' | 'provider-default' | 'none' | 'low' | 'medium' | 'high';
  wikiPageReasoningEffort: CuratorSettings['wikiPlanningReasoningEffort'];
  wikiHomeReasoningEffort: CuratorSettings['wikiPlanningReasoningEffort'];
  wikiPlanningReasoningBudget: number; wikiPageReasoningBudget: number; wikiHomeReasoningBudget: number;
  wikiPlanningModel: string | null; wikiPageModel: string | null; wikiHomeModel: string | null;
  wikiFailureHoldDays: number;
  wikiTaskOnlyRefreshDays: number;
  dailyBudgetCents: number | null;
  runDailyBudgetCents: number | null;

  projectHomeProvenanceEnabled: boolean;
  model: string; homeMaxTokens: number; reasoningEffort: string;
  fieldGuessModel: string; fieldGuessEnabled: boolean; fieldGuessCap: number; fieldGuessMaxTokens: number;
  meetingReads: number; noteReads: number;
  bodyCharCap: number | null;
  topicRequestMaxBytes: number;
  topicPageRequestMaxBytes: number;
  topicSourceExcerptMaxBytes: number;
  webSearchResults: number; webFetchTop: number; webFetchCharCap: number; topicWebCadence: string;
  topicEarlyRefreshEnabled: boolean; topicEarlyRefreshAssessmentModel: string | null;
  topicEarlyRefreshAssessmentMaxTokens: number; topicEarlyRefreshAssessmentCap: number;
  semanticGapFill: boolean; semanticGapFillLimit: number; semanticGapFillBodyReads: number;
  archetypeTotalCap: number; archetypeKindCap: number; wikiPageCreatesPerRun: number;
  staleProjectDays: number; staleProjectStatus: string; staleSkipStatuses: string[];
  sweepAt: string; wikiReconciliationMode: 'off' | 'dry-run' | 'live'; tz: string;
  memoryWriteEnabled: boolean; memoryWriteCap: number;
  memorySweepEnabled: boolean; memorySweepTypes: string[]; memorySweepPaths: string[];
  memorySweepCap: number; memorySweepExtractionCap: number; memorySweepNoteCap: number; memorySweepMaxTokens: number; memorySweepModel: string | null;
  conversationSweepEnabled: boolean; conversationSweepSettleHours: number; conversationSweepMinUserChars: number;
  conversationSweepCap: number; conversationSweepPerConversationCap: number;
  conversationSweepMaxTokens: number; conversationSweepModel: string | null;
  conversationCaptureMode: 'off' | 'preview' | 'live';
  conversationCaptureSettleHours: number; conversationCaptureInitialLookbackDays: number;
  conversationCaptureMinAssistantChars: number; conversationCaptureEvaluationCap: number;
  conversationCaptureArtifactCap: number; conversationCaptureWriteCap: number;
  conversationCaptureModel: string | null; conversationCapturePlannerMaxTokens: number;
  conversationCaptureCoverageModel: string | null; conversationCaptureCoverageMaxTokens: number;
  conversationCaptureComposerMaxTokens: number;
  memoryCheckEnabled: boolean; memoryCheckModel: string | null; memoryDailyBudgetCents: number;
  orgSweepEnabled: boolean; orgTypePaths: string[]; orgTypeExcludePaths: string[]; orgMoveEnabled: boolean; orgMovePaths: string[]; orgMovePin: string[];
  orgTypeExclude: string[]; orgTypeCap: number; orgMoveCap: number; orgSweepMaxTokens: number; orgSweepModel: string | null;
  linkSweepEnabled: boolean; linkSweepMode: 'report' | 'apply'; linkSweepBacklog: 'fewest-links' | 'off'; linkSweepSchedule: 'daily' | 'timer'; linkSweepQuietMinutes: number;
  linkSweepTargetTypes: string[]; linkSweepNoteCap: number;
  journalEnabled: boolean; journalModel: string | null;
  curatorProjectHomePrompt: string; curatorTopicPrompt: string; curatorTopicWebPrompt: string;
  curatorRequestedPagePrompt: string; curatorRequestedPageWebPrompt: string; curatorMemorySweepPrompt: string;
  curatorConversationSweepPrompt: string; curatorTopologyPrompt: string;
  curatorCreateAdjudicationPrompt: string; curatorPagePrompt: string;
  curatorConversationCapturePlannerPrompt: string; curatorConversationCaptureCoveragePrompt: string;
  curatorConversationCaptureComposerPrompt: string;
  dossierSections: string;
  dossierBodyReads: number;
}

const csv = (raw: string): string[] => raw.split(',').map(s => s.trim()).filter(Boolean);
const int = (raw: string): unknown => { const n = parseInt(raw, 10); return Number.isFinite(n) ? n : raw; };
const notFalse = (raw: string): boolean => raw !== 'false';   // config.ts "!== 'false'" opt-out style
const isTrue = (raw: string): boolean => raw === 'true';      // config.ts "=== 'true'" opt-in style

const D = 'curator' as const;
const s = (key: string, dflt: string, envVar: string, description: string, nonEmpty = false): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'string', ...(nonEmpty ? { nonEmpty: true } : {}) }, default: dflt,
     reload: 'next-use', envSeed: { var: envVar }, description });
const n = (key: string, dflt: number, envVar: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'int', min: 1 }, default: dflt, reload: 'next-use',
     envSeed: { var: envVar, parse: int }, description });
const list = (key: string, dflt: string[], envVar: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'string-list' }, default: dflt, reload: 'next-use',
     envSeed: { var: envVar, parse: csv }, description });
const modelRef = (key: string, dflt: string, envVar: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'model-ref' }, default: dflt,
     reload: 'next-use', envSeed: { var: envVar }, description });
const nullModel = (key: string, envVar: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'model-ref', nullable: true }, default: null, inheritsFrom: 'model',
     reload: 'next-use', envSeed: { var: envVar }, description });
const text = (key: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'text' }, default: '', reload: 'next-use', description });

const captureDescriptors: SettingDescriptor[] = [
  { key: 'conversationCaptureMode', domain: D,
    type: { kind: 'enum', values: ['off', 'preview', 'live'] }, default: 'off', reload: 'next-use',
    description: 'Saves useful answers from your chats as nodes: off, preview shows what it would save, live saves it.' },
  { key: 'conversationCaptureSettleHours', domain: D, type: { kind: 'int', min: 0 },
    default: 6, reload: 'next-use', description: 'A chat counts as finished when nothing was added to it for this many hours.' },
  { key: 'conversationCaptureInitialLookbackDays', domain: D, type: { kind: 'int', min: 0 },
    default: 7, reload: 'next-use', description: 'How many days of older chats the first run covers.' },
  { key: 'conversationCaptureMinAssistantChars', domain: D, type: { kind: 'int', min: 0 },
    default: 500, reload: 'next-use', description: 'Chats whose answers come to fewer characters than this are skipped.' },
  { key: 'conversationCaptureEvaluationCap', domain: D, type: { kind: 'int', min: 1 },
    default: 10, reload: 'next-use', description: 'Most chats read in one night.' },
  { key: 'conversationCaptureArtifactCap', domain: D, type: { kind: 'int', min: 1 },
    default: 3, reload: 'next-use', description: 'Most nodes made from one chat.' },
  { key: 'conversationCaptureWriteCap', domain: D, type: { kind: 'int', min: 1 },
    default: 5, reload: 'next-use', description: 'Most nodes written in one night.' },
  { key: 'conversationCaptureModel', domain: D, type: { kind: 'model-ref', nullable: true },
    default: null, inheritsFrom: 'model', reload: 'next-use', description: 'Decides what is worth saving from a chat, and writes it.' },
  { key: 'conversationCapturePlannerMaxTokens', domain: D, type: { kind: 'int', min: 256 },
    default: 4000, reload: 'next-use', description: 'Most tokens one call may write when it decides what to save.' },
  { key: 'conversationCaptureCoverageModel', domain: D, type: { kind: 'model-ref', nullable: true },
    default: null, inheritsFrom: 'conversationCaptureModel', reload: 'next-use',
    description: 'Checks whether your notes already say what would be saved.' },
  { key: 'conversationCaptureCoverageMaxTokens', domain: D, type: { kind: 'int', min: 256 },
    default: 2000, reload: 'next-use',
    description: 'Most tokens one of these checks may write.' },
  { key: 'conversationCaptureComposerMaxTokens', domain: D, type: { kind: 'int', min: 256 },
    default: 6000, reload: 'next-use', description: 'Most tokens one call may write when it writes a node.' },
  { key: 'curatorConversationCapturePlannerPrompt', domain: D, type: { kind: 'text' },
    default: '', reload: 'next-use', description: 'Replaces the built-in instructions for deciding what to save from a chat.' },
  { key: 'curatorConversationCaptureCoveragePrompt', domain: D, type: { kind: 'text' },
    default: '', reload: 'next-use',
    description: 'Replaces the built-in instructions for checking whether your notes already say it.' },
  { key: 'curatorConversationCaptureComposerPrompt', domain: D, type: { kind: 'text' },
    default: '', reload: 'next-use', description: 'Replaces the built-in instructions for writing a node from a chat.' },
];

export const CURATOR_DESCRIPTORS: SettingDescriptor[] = [
  { key: 'wikiPlanningMaxTokens', domain: D, type: { kind: 'int', min: 0 }, default: 24000, reload: 'next-use', description: 'Most tokens one planning call may write, reasoning included. 0 uses homeMaxTokens.' },
  { key: 'wikiPlanningReasoningEffort', domain: D, type: { kind: 'enum', values: ['inherit', 'provider-default', 'none', 'low', 'medium', 'high'] }, default: 'inherit', reload: 'next-use', description: 'How much the model reasons before it plans a wiki.' },
  { key: 'wikiPlanningReasoningBudget', domain: D, type: { kind: 'int', min: 0 }, default: 0, reload: 'next-use', description: 'Most tokens a planning call may spend on reasoning. 0 sets no limit here.' },
  { key: 'wikiPageMaxTokens', domain: D, type: { kind: 'int', min: 0 }, default: 32000, reload: 'next-use', description: 'Most tokens one page call may write, reasoning included. 0 uses homeMaxTokens.' },
  { key: 'wikiPageReasoningEffort', domain: D, type: { kind: 'enum', values: ['inherit', 'provider-default', 'none', 'low', 'medium', 'high'] }, default: 'inherit', reload: 'next-use', description: 'How much the model reasons before it writes a page.' },
  { key: 'wikiPageReasoningBudget', domain: D, type: { kind: 'int', min: 0 }, default: 0, reload: 'next-use', description: 'Most tokens a page call may spend on reasoning. 0 sets no limit here.' },
  { key: 'wikiHomeMaxTokens', domain: D, type: { kind: 'int', min: 0 }, default: 16000, reload: 'next-use', description: 'Most tokens one call may write, reasoning included. 0 uses homeMaxTokens.' },
  { key: 'wikiHomeReasoningEffort', domain: D, type: { kind: 'enum', values: ['inherit', 'provider-default', 'none', 'low', 'medium', 'high'] }, default: 'inherit', reload: 'next-use', description: 'How much the model reasons before it writes a home page or a dossier.' },
  { key: 'wikiHomeReasoningBudget', domain: D, type: { kind: 'int', min: 0 }, default: 0, reload: 'next-use', description: 'Most tokens one call may spend on reasoning. 0 sets no limit here.' },
  { key: 'wikiPlanningModel', domain: D, type: { kind: 'model-ref', nullable: true }, default: null, inheritsFrom: 'model', reload: 'next-use', description: 'Decides which pages a wiki has and what each one covers.' },
  { key: 'wikiPageModel', domain: D, type: { kind: 'model-ref', nullable: true }, default: null, inheritsFrom: 'model', reload: 'next-use', description: 'Writes a wiki\'s pages, apart from its home.' },
  { key: 'dailyBudgetCents', domain: D, type: { kind: 'int', min: 1, nullable: true }, default: 100, reload: 'next-use', description: 'Most the Curator may spend on models in a day.' },
  { key: 'runDailyBudgetCents', domain: D, type: { kind: 'int', min: 0, nullable: true }, default: 500, reload: 'next-use', description: 'Most the runs you start yourself, such as filling fields, may spend in a day.' },
  { key: 'wikiTaskOnlyRefreshDays', domain: D, type: { kind: 'int', min: 0 }, default: 7, reload: 'next-use', description: 'When only a project\'s tasks changed, its wiki\'s text is rewritten at most once in this many days.' },
  { key: 'wikiFailureHoldDays', domain: D, type: { kind: 'int', min: 0 }, default: 7, reload: 'next-use', description: 'How long nightly builds skip a wiki after a failed build that cost money.' },
  { key: 'wikiHomeModel', domain: D, type: { kind: 'model-ref', nullable: true }, default: null, inheritsFrom: 'model', reload: 'next-use', description: 'Writes a wiki\'s home page, and dossiers.' },

  modelRef('model', '[[Claude Sonnet 4.6]]', 'CURATOR_MODEL',
    'Does every Curator job that has no model of its own.'),
  modelRef('fieldGuessModel', '[[GPT-OSS 120B]]', 'CURATOR_FIELD_GUESS_MODEL',
    'Reads a node and fills its empty fields.'),
  { key: 'fieldGuessEnabled', domain: D, type: { kind: 'bool' }, default: true, reload: 'next-use',
    description: 'Fills empty fields each night, for the fields you let a model fill.' },
  { key: 'fieldGuessCap', domain: D, type: { kind: 'int', min: 0 }, default: 25, reload: 'next-use',
    envSeed: { var: 'CURATOR_FIELD_GUESS_CAP', parse: int },
    description: 'Most times a night the model is asked to fill fields. 0 turns it off.' },
  n('fieldGuessMaxTokens', 2000, 'CURATOR_FIELD_GUESS_MAX_TOKENS',
    'Most tokens one call may write when filling fields.'),
  { key: 'projectHomeProvenanceEnabled', domain: D, type: { kind: 'bool' }, default: false, reload: 'next-use',
    description: 'Saves exactly what the model read each time a project wiki\'s home is written.' },
  n('homeMaxTokens', 4000, 'CURATOR_HOME_MAX_TOKENS',
    'Output limit, in tokens, for wiki work whose own limit is 0. Reasoning counts toward it.'),
  s('reasoningEffort', '', 'CURATOR_REASONING_EFFORT',
    'How much models reason before they answer, where a job has no setting of its own.'),
  n('meetingReads', 10, 'CURATOR_MEETING_READS',
    'How many of a project\'s newest meetings a build reads in full.'),
  n('noteReads', 6, 'CURATOR_NOTE_READS',
    'How many of a project\'s other nodes a build reads in full, newest first.'),
  { key: 'topicRequestMaxBytes', domain: D, type: { kind: 'int', min: 1 }, default: 204800, reload: 'next-use',
    description: 'Largest request to a model when a topic wiki is planned or its home is written, in bytes.' },
  { key: 'topicPageRequestMaxBytes', domain: D, type: { kind: 'int', min: 1 }, default: 98304, reload: 'next-use',
    description: 'Largest request to a model when one page of a topic wiki is written, in bytes.' },
  { key: 'topicSourceExcerptMaxBytes', domain: D, type: { kind: 'int', min: 1 }, default: 24576, reload: 'next-use',
    description: 'Most text one call takes from one source of a topic wiki, in bytes.' },
  { key: 'bodyCharCap', domain: D, type: { kind: 'int', min: 1, nullable: true }, default: null, reload: 'next-use',
    envSeed: { var: 'CURATOR_BODY_CHAR_CAP', parse: int },
    description: 'Longest text a build reads from one node, in characters. Empty reads all of it.' },
  n('webSearchResults', 5, 'CURATOR_WEB_SEARCH_RESULTS',
    'How many web results a topic wiki or a dossier looks at, when it uses the web.'),
  n('webFetchTop', 3, 'CURATOR_WEB_FETCH_TOP',
    'How many of those results are read in full.'),
  n('webFetchCharCap', 4000, 'CURATOR_WEB_FETCH_CHAR_CAP',
    'Longest text read from one web page, in characters.'),
  { key: 'topicWebCadence', domain: D, type: { kind: 'duration' }, default: '7d', reload: 'next-use',
    envSeed: { var: 'CURATOR_TOPIC_WEB_CADENCE' },
    description: 'How often a topic wiki that uses the web is refreshed, such as 24h, 3d or 2w.' },
  {
    key: 'topicEarlyRefreshEnabled',
    domain: D,
    type: { kind: 'bool' },
    default: false,
    reload: 'next-use',
    description: 'Refreshes a topic wiki before it is due when there is something new about its topic.',
  },
  {
    key: 'topicEarlyRefreshAssessmentModel',
    domain: D,
    type: { kind: 'model-ref', nullable: true },
    default: null,
    inheritsFrom: 'model',
    reload: 'next-use',
    description: 'Judges whether something new on the web is worth an early refresh.',
  },
  {
    key: 'topicEarlyRefreshAssessmentMaxTokens',
    domain: D,
    type: { kind: 'int', min: 1 },
    default: 2000,
    reload: 'next-use',
    description: 'Most tokens one of these checks may write.',
  },
  {
    key: 'topicEarlyRefreshAssessmentCap',
    domain: D,
    type: { kind: 'int', min: 1 },
    default: 5,
    reload: 'next-use',
    description: 'Most topic wikis checked in one night.',
  },
  { key: 'semanticGapFill', domain: D, type: { kind: 'bool' }, default: true, reload: 'next-use',
    envSeed: { var: 'CURATOR_SEMANTIC_GAP_FILL', parse: notFalse },
    description: 'Tells the model about related nodes that aren\'t linked to the project.' },
  n('semanticGapFillLimit', 15, 'CURATOR_SEMANTIC_GAP_FILL_LIMIT',
    'Most related nodes listed for one project.'),
  n('semanticGapFillBodyReads', 3, 'CURATOR_SEMANTIC_GAP_FILL_BODY_READS',
    'How many related nodes have their text read, closest first. The rest are only listed.'),
  { key: 'archetypeTotalCap', domain: D, type: { kind: 'int', min: 1 }, default: 6, reload: 'next-use',
    description: 'Most pages a wiki may grow to by itself. Pages you ask for don\'t count.' },
  { key: 'archetypeKindCap', domain: D, type: { kind: 'int', min: 1 }, default: 2, reload: 'next-use',
    description: 'Most pages of one page type a wiki may add by itself. Pages you ask for don\'t count.' },
  { key: 'wikiPageCreatesPerRun', domain: D, type: { kind: 'int', min: 0 }, default: 3, reload: 'next-use',
    description: 'Most pages one build may add by itself. 0 adds none.' },
  n('staleProjectDays', 14, 'CURATOR_STALE_PROJECT_DAYS',
    'A project is idle when its wiki hasn\'t been updated for this many days.'),
  s('staleProjectStatus', 'backlog', 'CURATOR_STALE_PROJECT_STATUS',
    'The status an idle project is given. Empty leaves idle projects alone.'),
  list('staleSkipStatuses', ['backlog', 'done', 'dropped'], 'CURATOR_STALE_SKIP_STATUSES',
    'Projects with one of these statuses are never changed.'),
  { key: 'sweepAt', domain: D, type: { kind: 'hhmm' }, default: '05:00', reload: 're-arm',
    envSeed: { var: 'CURATOR_SWEEP_AT' },
    description: 'When the nightly run starts, on a 24-hour clock, such as 05:00.' },
  { key: 'wikiReconciliationMode', domain: D,
    type: { kind: 'enum', values: ['off', 'dry-run', 'live'] },
    default: 'off', reload: 'next-use',
    description: 'What the nightly run does with wikis: off skips them, dry-run plans changes and writes nothing, live writes them.' },
  { key: 'tz', domain: D, type: { kind: 'timezone' }, default: '', reload: 're-arm',
    envSeed: { var: 'CURATOR_TZ' },
    description: 'The time zone for the nightly run, and for every date the Curator and the Engine write.' },
  { key: 'memoryWriteEnabled', domain: D, type: { kind: 'bool' }, default: true, reload: 'next-use',
    envSeed: { var: 'CURATOR_MEMORY_WRITE_ENABLED', parse: notFalse },
    description: 'Saves facts worth remembering that come up while a wiki is built.' },
  n('memoryWriteCap', 3, 'CURATOR_MEMORY_WRITE_CAP',
    'Most facts one build may save.'),
  { key: 'memorySweepEnabled', domain: D, type: { kind: 'bool' }, default: false, reload: 'next-use',
    envSeed: { var: 'CURATOR_MEMORY_SWEEP_ENABLED', parse: isTrue },
    description: 'Reads new and changed nodes each night and saves the facts worth remembering.' },
  list('memorySweepTypes', [], 'CURATOR_MEMORY_SWEEP_TYPES',
    'Nodes of these types are read. With no types and no folders, nothing is.'),
  list('memorySweepPaths', [], 'CURATOR_MEMORY_SWEEP_PATHS',
    'Nodes in these folders are read, subfolders included.'),
  n('memorySweepCap', 10, 'CURATOR_MEMORY_SWEEP_CAP',
    'Most facts saved in one night, while memoryCheckEnabled is off.'),
  { key: 'memorySweepExtractionCap', domain: D, type: { kind: 'int', min: 1 }, default: 50, reload: 'next-use',
    description: 'Most nodes read in one night, newest first.' },
  n('memorySweepNoteCap', 3, 'CURATOR_MEMORY_SWEEP_NOTE_CAP',
    'Most facts taken from one node.'),
  n('memorySweepMaxTokens', 4000, 'CURATOR_MEMORY_SWEEP_MAX_TOKENS',
    'Most tokens one call may write, reasoning included.'),
  nullModel('memorySweepModel', 'CURATOR_MEMORY_SWEEP_MODEL',
    'Finds the facts in a node, and who they are about.'),
  { key: 'conversationSweepEnabled', domain: D, type: { kind: 'bool' }, default: false, reload: 'next-use',
    envSeed: { var: 'CURATOR_CONVERSATION_SWEEP_ENABLED', parse: isTrue },
    description: 'Reads finished chats each night and saves the lasting facts you stated.' },
  n('conversationSweepSettleHours', 6, 'CURATOR_CONVERSATION_SWEEP_SETTLE_HOURS',
    'A chat counts as finished when nothing was added to it for this many hours.'),
  { key: 'conversationSweepMinUserChars', domain: D, type: { kind: 'int', min: 0 }, default: 300, reload: 'next-use',
    envSeed: { var: 'CURATOR_CONVERSATION_SWEEP_MIN_USER_CHARS', parse: int },
    description: 'Chats in which you wrote fewer characters than this are skipped.' },
  n('conversationSweepCap', 5, 'CURATOR_CONVERSATION_SWEEP_CAP',
    'Most facts saved from chats in one night.'),
  n('conversationSweepPerConversationCap', 2, 'CURATOR_CONVERSATION_SWEEP_PER_CONVERSATION_CAP',
    'Most facts taken from one chat.'),
  n('conversationSweepMaxTokens', 4000, 'CURATOR_CONVERSATION_SWEEP_MAX_TOKENS',
    'Most tokens one call may write, reasoning included.'),
  nullModel('conversationSweepModel', 'CURATOR_CONVERSATION_SWEEP_MODEL',
    'Finds the facts in a chat.'),
  ...captureDescriptors,
  { key: 'memoryCheckEnabled', domain: D, type: { kind: 'bool' }, default: false, reload: 'next-use',
    description: 'Checks memories against newer notes and chats each night, and rewords, ends or retires those that no longer hold.' },
  { key: 'memoryCheckModel', domain: D, type: { kind: 'model-ref', nullable: true }, default: null, inheritsFrom: 'memorySweepModel', reload: 'next-use',
    description: 'Checks memories against your notes.' },
  { key: 'memoryDailyBudgetCents', domain: D, type: { kind: 'int', min: 1 }, default: 30, reload: 'next-use',
    description: 'Most the memory work may cost in a day, while memoryCheckEnabled is on.' },
  { key: 'orgSweepEnabled', domain: D, type: { kind: 'bool' }, default: false, reload: 'next-use',
    envSeed: { var: 'CURATOR_ORG_SWEEP_ENABLED', parse: isTrue },
    description: 'Gives nodes without a type one each night.' },
  list('orgTypePaths', [], 'CURATOR_ORG_TYPE_PATHS',
    'Only nodes in these folders get a type. Empty means the whole vault.'),
  { key: 'orgTypeExcludePaths', domain: D, type: { kind: 'string-list' }, default: [], reload: 'next-use',
    description: 'Nodes in these folders never get a type. The settings folder is always left out.' },
  { key: 'orgMoveEnabled', domain: D, type: { kind: 'bool' }, default: true, reload: 'next-use',
    description: 'Moves typed nodes to their type\'s folder each night.' },
  list('orgMovePaths', ['/'], 'CURATOR_ORG_MOVE_PATHS',
    'Only nodes directly in these folders are moved. / is the top of the vault; empty moves nothing.'),
  list('orgMovePin', ['CLAUDE.md'], 'CURATOR_ORG_MOVE_PIN',
    'These files stay where they are. Give each one\'s full path.'),
  list('orgTypeExclude', [], 'CURATOR_ORG_TYPE_EXCLUDE',
    'Types the model may not choose, such as wiki or transcript, which Remembrancer gives itself.'),
  n('orgTypeCap', 25, 'CURATOR_ORG_TYPE_CAP',
    'Most nodes a model reads in one night to choose a type.'),
  n('orgMoveCap', 25, 'CURATOR_ORG_MOVE_CAP',
    'Most files moved in one night.'),
  n('orgSweepMaxTokens', 4000, 'CURATOR_ORG_SWEEP_MAX_TOKENS',
    'Most tokens one call may write, reasoning included.'),
  nullModel('orgSweepModel', 'CURATOR_ORG_SWEEP_MODEL',
    'Chooses the type of a node that has none.'),
  { key: 'linkSweepEnabled', domain: D, type: { kind: 'bool' }, default: false, reload: 'next-use',
    description: 'Finds people, companies and projects named in your notes without a link.' },
  { key: 'linkSweepMode', domain: D, type: { kind: 'enum', values: ['report', 'apply'] }, default: 'report', reload: 'next-use',
    description: 'report lists missing links in the Curator\'s journal; apply also adds the surest ones.' },
  { key: 'linkSweepBacklog', domain: D, type: { kind: 'enum', values: ['fewest-links', 'off'] }, default: 'fewest-links', reload: 'next-use',
    description: 'fewest-links also reads older nodes once the new ones are done; off reads new ones only.' },
  { key: 'linkSweepSchedule', domain: D, type: { kind: 'enum', values: ['daily', 'timer'] }, default: 'daily', reload: 'next-use',
    description: 'daily looks during the nightly run; timer looks every 30 minutes.' },
  { key: 'linkSweepQuietMinutes', domain: D, type: { kind: 'int', min: 0 }, default: 30, reload: 'next-use',
    description: 'A node is left for a later run until this many minutes after its last edit. 0 doesn\'t wait.' },
  { key: 'linkSweepTargetTypes', domain: D, type: { kind: 'string-list' }, default: [], reload: 'next-use',
    description: 'Looks for nodes of these types, by title and alias. Empty means projects, people and companies.' },
  { key: 'linkSweepNoteCap', domain: D, type: { kind: 'int', min: 1 }, default: 50, reload: 'next-use',
    description: 'Most nodes read in one run, new ones first. The rest wait for the next.' },
  { key: 'journalEnabled', domain: D, type: { kind: 'bool' }, default: true, reload: 'next-use',
    envSeed: { var: 'CURATOR_JOURNAL_ENABLED', parse: notFalse },
    description: 'Writes what the Curator did into a journal after every run, one node a month.' },
  nullModel('journalModel', 'CURATOR_JOURNAL_MODEL',
    'Writes the opening lines of a journal entry.'),
  text('curatorProjectHomePrompt',
    'Replaces the built-in instructions for writing a project wiki\'s home.'),
  text('curatorTopicPrompt',
    'Replaces the built-in instructions for writing a topic wiki from your notes alone.'),
  text('curatorTopicWebPrompt',
    'Replaces the built-in instructions for writing a topic wiki from your notes and the web.'),
  text('curatorRequestedPagePrompt',
    'Replaces the built-in instructions for writing a page you ask for.'),
  text('curatorRequestedPageWebPrompt',
    'Replaces the built-in instructions for writing a page you ask for from your notes and the web.'),
  text('curatorMemorySweepPrompt',
    'Replaces the built-in instructions for finding facts in a node.'),
  text('curatorConversationSweepPrompt',
    'Replaces the built-in instructions for finding facts in a chat.'),
  text('curatorTopologyPrompt',
    'Replaces the built-in instructions for deciding which pages a wiki has.'),
  text('curatorCreateAdjudicationPrompt',
    'Replaces the built-in instructions for checking a new page against the ones a wiki has.'),
  text('curatorPagePrompt',
    'Replaces the built-in instructions for writing a wiki\'s pages.'),
  { key: 'dossierBodyReads', domain: D, type: { kind: 'int', min: 0, max: 16 }, default: 8, reload: 'next-use',
    description: 'How many of the newest meetings and nodes that link to a dossier\'s subject are read in full. 0 reads none.' },
  text('dossierSections',
    'The sections a dossier has, for each type. Empty uses the built-in ones.'),
];
