import type { SettingDescriptor } from '../types.js';

/**
 * The vault's vocabulary: the names the suite expects in a user's notes (`Settings/Vault.md`).
 * A kind or field set to `null` is "none": whatever depends on it is off. Read it with
 * `vaultSettingsFrom` (MCP clients) or the Engine's `getVaultSettings`; see the README.
 */
export interface VaultSettings {
  // Kinds of notes (node types).
  projectType: string | null; taskType: string | null; meetingType: string | null;
  personType: string | null; companyType: string | null; journalType: string | null;
  topicType: string | null; wikiType: string | null; transcriptType: string | null;
  dailyNoteType: string | null;
  /** The kinds whose notes memories can be about (#554). Null: the person, company and project
   *  kinds above (`entityKinds` reads it). A list replaces them; `[]` is none. */
  entityTypes: string[] | null;
  /** The vault owner's own person note (#554): memories are the owner's, so the owner is never
   *  made a memory's subject except by the owner's own edit. Null: none set. */
  ownerNote: string | null;
  // Fields.
  dueField: string | null; dateField: string | null; peopleField: string | null;
  companyField: string | null; priorityField: string | null; scheduledField: string | null;
  wikiFlagField: string | null;
  // Status meaning, separately for projects and tasks.
  projectStatusField: string | null;
  projectActiveStatuses: string[]; projectDoneStatuses: string[]; projectBlockedStatuses: string[];
  projectBacklogStatuses: string[]; projectIgnoredStatuses: string[];
  taskStatusField: string | null;
  taskActiveStatuses: string[]; taskDoneStatuses: string[]; taskBlockedStatuses: string[];
  taskBacklogStatuses: string[]; taskIgnoredStatuses: string[];
  taskTickStatus: string; taskUntickStatus: string;
  // More task fields (#814). Each is none (null) until the vault names it: a vault's tasks need not
  // have any of them, so nothing reads or writes one by a default name.
  taskProjectField: string | null; taskBlockedByField: string | null; taskCompletedField: string | null;
  // Folders. The settings and attachments folders are set at install (VAULT_SETTINGS_DIR,
  // VAULT_ATTACHMENT_DIR) and reported by get-settings, not stored here.
  wikiDir: string; topicDir: string | null; transcriptDir: string;
}

export type VaultKey = keyof VaultSettings;

const D = 'vault' as const;
const name = (key: VaultKey, dflt: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'string', nonEmpty: true, nullable: true }, default: dflt, reload: 'next-use', description });
/** A field name with no default: none until the vault names it. */
const unset = (key: VaultKey, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'string', nonEmpty: true, nullable: true }, default: null, reload: 'next-use', description });
const list = (key: VaultKey, dflt: string[], description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'string-list' }, default: dflt, reload: 'next-use', description });
const value = (key: VaultKey, dflt: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'string', nonEmpty: true }, default: dflt, reload: 'next-use', description });
const folder = (key: VaultKey, dflt: string, description: string): SettingDescriptor =>
  ({ key, domain: D, type: { kind: 'string', nonEmpty: true }, default: dflt, reload: 'next-use', description });

/**
 * The kinds whose notes memories can be about (#554): the vault map's `entityTypes` when it is
 * set, else its person, company and project kinds, each when it is not none.
 */
export function entityKinds(vault: Pick<VaultSettings, 'entityTypes' | 'personType' | 'companyType' | 'projectType'>): string[] {
  if (vault.entityTypes !== null) return [...new Set(vault.entityTypes)];
  return [...new Set([vault.personType, vault.companyType, vault.projectType].filter((type): type is string => type !== null))];
}

/** The keys that name a kind of note (a type). Each is `string | null`; null is none. */
export const VAULT_KIND_KEYS: readonly VaultKey[] = [
  'projectType', 'taskType', 'meetingType', 'personType', 'companyType',
  'journalType', 'topicType', 'wikiType', 'transcriptType', 'dailyNoteType',
];

/** The keys that name a field. Each is `string | null`; null is none. */
export const VAULT_FIELD_KEYS: readonly VaultKey[] = [
  'dueField', 'dateField', 'peopleField', 'companyField', 'priorityField', 'scheduledField',
  'wikiFlagField', 'projectStatusField', 'taskStatusField',
  'taskProjectField', 'taskBlockedByField', 'taskCompletedField',
];

/**
 * Kinds and fields the suite creates on first use (wiki pages, topic notes, transcripts,
 * the journal, the wiki request flag), so a vault that lacks them yet is not misconfigured.
 * Engine's missing-name warning skips them.
 */
export const VAULT_SELF_CREATED_KEYS: readonly VaultKey[] = [
  'wikiType', 'topicType', 'transcriptType', 'journalType', 'wikiFlagField',
];

export const VAULT_DESCRIPTORS: SettingDescriptor[] = [
  // --- Kinds of notes ---
  name('projectType', 'project', 'Nodes of this type count as projects.'),
  name('taskType', 'task', 'Nodes of this type count as tasks.'),
  name('meetingType', 'meeting', 'Nodes of this type count as meetings.'),
  name('personType', 'person', 'Nodes of this type count as people.'),
  name('companyType', 'company', 'Nodes of this type count as companies.'),
  name('journalType', 'note', 'The Curator gives this type to its journal and to the notes it makes from chats.'),
  name('topicType', 'topic', 'Topic wikis are built on nodes of this type.'),
  name('wikiType', 'wiki', 'The Engine gives this type to wiki pages.'),
  name('transcriptType', 'transcript', 'The Engine gives this type to nodes made from recordings.'),
  name('dailyNoteType', 'daily-note', 'Nodes of this type count as daily notes.'),
  { key: 'ownerNote', domain: D, type: { kind: 'string', nonEmpty: true, nullable: true }, default: null, reload: 'next-use',
    description: 'The person node that is you, by its title, such as Dana Whitfield.' },
  { key: 'entityTypes', domain: D, type: { kind: 'string-list', nullable: true }, default: null, reload: 'next-use',
    description: 'Memories can be about nodes of these types. Empty means people, companies and projects.' },
  // --- Fields ---
  name('dueField', 'due', 'The day a task is due.'),
  name('dateField', 'date', 'The day of a meeting or another node.'),
  name('peopleField', 'people involved', 'Links a node to people.'),
  name('companyField', 'company', 'Links a node to a company.'),
  name('priorityField', 'priority', 'A task\'s priority.'),
  name('scheduledField', 'scheduled', 'The day a task is planned for.'),
  name('wikiFlagField', 'wiki', 'A project with true in this field gets a wiki.'),
  // --- Status meaning: projects ---
  name('projectStatusField', 'status', 'A project\'s status.'),
  list('projectActiveStatuses', ['open', 'in-progress'], 'Projects with these statuses are active. The nightly run keeps their wikis up to date.'),
  list('projectDoneStatuses', ['done'], 'Projects with these statuses are finished.'),
  list('projectBlockedStatuses', ['blocked'], 'Projects with these statuses are blocked.'),
  list('projectBacklogStatuses', ['backlog'], 'Projects with these statuses are in the backlog.'),
  list('projectIgnoredStatuses', ['dropped'], 'Projects with these statuses are ignored, as dropped work.'),
  // --- Status meaning: tasks ---
  name('taskStatusField', 'status', 'A task\'s status.'),
  list('taskActiveStatuses', ['open', 'in-progress'], 'Tasks with these statuses are open work.'),
  list('taskDoneStatuses', ['done'], 'Tasks with these statuses are finished.'),
  list('taskBlockedStatuses', ['blocked'], 'Tasks with these statuses are blocked.'),
  list('taskBacklogStatuses', ['backlog'], 'Tasks with these statuses are in the backlog.'),
  list('taskIgnoredStatuses', ['dropped'], 'Tasks with these statuses are left out of wikis.'),
  value('taskTickStatus', 'done', 'A task gets this status when you tick it.'),
  value('taskUntickStatus', 'open', 'A task gets this status when you untick it.'),
  // --- More task fields (#814): none until named ---
  unset('taskProjectField', 'Links a task to its project, or to the task it is part of.'),
  unset('taskBlockedByField', 'The tasks that must be done before this one.'),
  unset('taskCompletedField', 'The day a task was completed. Ticking a task fills it in, and unticking empties it.'),
  // --- Folders ---
  folder('wikiDir', 'Wikis', 'Wiki pages and the Curator\'s journal are kept in this folder.'),
  { key: 'topicDir', domain: D, type: { kind: 'string', nonEmpty: true, nullable: true }, default: null, reload: 'next-use',
    description: 'The nodes topic wikis are built on are kept in this folder. Empty uses the topic type\'s own folder.' },
  folder('transcriptDir', 'Transcripts', 'Nodes made from recordings are kept in this folder.'),
];

/** An older key that still reads and writes one vault key. */
export interface VaultAlias {
  readonly domain: 'wiki' | 'curator';
  readonly key: string;
  readonly vaultKey: VaultKey;
}

/**
 * Keys that moved to the vault domain. Each still works under its old domain, one to one:
 * get-settings reports the vault value under the old name, and update-settings or an edit of
 * the old note writes the vault key. Nothing is stored under the old name.
 */
export const VAULT_ALIASES: readonly VaultAlias[] = [
  { domain: 'wiki', key: 'projectType', vaultKey: 'projectType' },
  { domain: 'wiki', key: 'taskType', vaultKey: 'taskType' },
  { domain: 'wiki', key: 'meetingType', vaultKey: 'meetingType' },
  { domain: 'wiki', key: 'personType', vaultKey: 'personType' },
  { domain: 'wiki', key: 'companyType', vaultKey: 'companyType' },
  { domain: 'wiki', key: 'wikiType', vaultKey: 'wikiType' },
  { domain: 'wiki', key: 'dueField', vaultKey: 'dueField' },
  { domain: 'wiki', key: 'peopleField', vaultKey: 'peopleField' },
  { domain: 'wiki', key: 'companyField', vaultKey: 'companyField' },
  { domain: 'wiki', key: 'statusField', vaultKey: 'taskStatusField' },
  { domain: 'wiki', key: 'statusOpen', vaultKey: 'taskActiveStatuses' },
  { domain: 'wiki', key: 'statusDone', vaultKey: 'taskDoneStatuses' },
  { domain: 'wiki', key: 'statusBlocked', vaultKey: 'taskBlockedStatuses' },
  { domain: 'wiki', key: 'statusIgnored', vaultKey: 'taskIgnoredStatuses' },
  { domain: 'wiki', key: 'statusBacklog', vaultKey: 'taskBacklogStatuses' },
  { domain: 'wiki', key: 'wikiDir', vaultKey: 'wikiDir' },
  { domain: 'curator', key: 'topicDir', vaultKey: 'topicDir' },
  { domain: 'curator', key: 'projectStatusField', vaultKey: 'projectStatusField' },
  { domain: 'curator', key: 'activeStatuses', vaultKey: 'projectActiveStatuses' },
];
