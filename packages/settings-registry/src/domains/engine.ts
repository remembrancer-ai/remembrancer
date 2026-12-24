import type { SettingDescriptor } from '../types.js';

export interface EngineSettings {
  provenanceRequestBytes: number;
  provenanceComponentBytes: number;
  provenanceItemCount: number;
  provenanceOutputBytes: number;
  provenanceTotalBytes: number;
  provenanceCapacityBytes: number;
  provenanceLeaseHours: number;
  provenanceFailedRetentionDays: number;

  excludeDirs: string[];
  backupsEnabled: boolean;
  backupIntervalHours: number;
  backupKeep: number;
  editsLogRetentionDays: number;
  extractionCacheRetentionDays: number;
  syncLogRetentionHours: number;
  undoRetentionHours: number;
  normalizeCron: string;
  normalizeQuiescenceMinutes: number;
  linkRepair: 'on' | 'report' | 'off';
  extractionEnabled: boolean;
  visionProvider: 'gemini' | 'claude' | 'model';
  visionModel: string;
  memoryConsolidationModel: string;
  memoryMergeScores: 'off' | 'record';
  featureNotes: boolean;
}

const csv = (raw: string): string[] => raw.split(',').map(s => s.trim()).filter(Boolean);
const int = (raw: string): unknown => { const n = parseInt(raw, 10); return Number.isFinite(n) ? n : raw; };

export const ENGINE_DESCRIPTORS: SettingDescriptor[] = [
  { key: 'provenanceRequestBytes', domain: 'engine', type: { kind: 'int', min: 1, max: 1048576 }, default: 1048576, reload: 'next-use',
    description: 'Largest request to a model a record may hold, in bytes.' },
  { key: 'provenanceComponentBytes', domain: 'engine', type: { kind: 'int', min: 1, max: 262144 }, default: 262144, reload: 'next-use',
    description: 'Most text a record may hold from one source, in bytes.' },
  { key: 'provenanceItemCount', domain: 'engine', type: { kind: 'int', min: 1, max: 512 }, default: 512, reload: 'next-use',
    description: 'Most sources one record may list.' },
  { key: 'provenanceOutputBytes', domain: 'engine', type: { kind: 'int', min: 1, max: 262144 }, default: 262144, reload: 'next-use',
    description: 'Longest wiki home text a record may hold, in bytes.' },
  { key: 'provenanceTotalBytes', domain: 'engine', type: { kind: 'int', min: 1, max: 2097152 }, default: 2097152, reload: 'next-use',
    description: 'Most space one record may take, in bytes.' },
  { key: 'provenanceCapacityBytes', domain: 'engine', type: { kind: 'int', min: 1, max: 1099511627776 }, default: 1073741824, reload: 'next-use',
    description: 'Most space all records may take together, in bytes.' },
  { key: 'provenanceLeaseHours', domain: 'engine', type: { kind: 'int', min: 1, max: 168 }, default: 24, reload: 'next-use',
    description: 'A record not finished after this many hours is given up.' },
  { key: 'provenanceFailedRetentionDays', domain: 'engine', type: { kind: 'int', min: 1, max: 365 }, default: 7, reload: 'next-use',
    description: 'How many days the record of a failed or abandoned build is kept. Records of finished builds are never deleted.' },

  { key: 'excludeDirs', domain: 'engine', type: { kind: 'string-list' }, default: [], reload: 're-arm',
    envSeed: { var: 'VAULT_EXCLUDE_DIRS', parse: csv },
    description: 'The Engine ignores these folders: nothing in them is read, searched or changed.' },
  { key: 'backupsEnabled', domain: 'engine', type: { kind: 'bool' }, default: true, reload: 're-arm',
    envSeed: { var: 'VAULT_BACKUP_DISABLED', parse: raw => raw !== '1' },
    description: 'Copies the database on a schedule, so it can be restored.' },
  { key: 'backupIntervalHours', domain: 'engine', type: { kind: 'int', min: 1 }, default: 24, reload: 're-arm',
    envSeed: { var: 'VAULT_BACKUP_INTERVAL_HOURS', parse: int },
    description: 'How many hours pass from one backup to the next.' },
  { key: 'backupKeep', domain: 'engine', type: { kind: 'int', min: 1 }, default: 7, reload: 're-arm',
    envSeed: { var: 'VAULT_BACKUP_KEEP', parse: int },
    description: 'How many backups are kept. The oldest is deleted first.' },
  { key: 'editsLogRetentionDays', domain: 'engine', type: { kind: 'int', min: 1 }, default: 90, reload: 're-arm',
    envSeed: { var: 'EDITS_LOG_RETENTION_DAYS', parse: int },
    description: 'How many days the record of changed values is kept.' },
  { key: 'extractionCacheRetentionDays', domain: 'engine', type: { kind: 'int', min: 1 }, default: 30, reload: 're-arm',
    envSeed: { var: 'EXTRACTION_CACHE_RETENTION_DAYS', parse: int },
    description: 'How many days the text read from an attachment is kept after it was last used.' },
  { key: 'syncLogRetentionHours', domain: 'engine', type: { kind: 'int', min: 1 }, default: 24, reload: 're-arm',
    envSeed: { var: 'SYNC_LOG_RETENTION_HOURS', parse: int },
    description: 'How many hours the record of files read and written is kept.' },
  { key: 'undoRetentionHours', domain: 'engine', type: { kind: 'int', min: 1 }, default: 24, reload: 're-arm',
    envSeed: { var: 'UNDO_RETENTION_HOURS', parse: int },
    description: 'How many hours a change can be undone.' },
  { key: 'normalizeCron', domain: 'engine', type: { kind: 'cron-or-empty' }, default: '', reload: 're-arm',
    envSeed: { var: 'NORMALIZE_CRON' },
    description: 'When files are tidied, as a cron line such as 0 3 * * *. Empty turns it off.' },
  { key: 'normalizeQuiescenceMinutes', domain: 'engine', type: { kind: 'int', min: 0 }, default: 60, reload: 're-arm',
    envSeed: { var: 'NORMALIZE_QUIESCENCE_MINUTES', parse: int },
    description: 'A file is left alone until this many minutes after its last edit.' },
  { key: 'linkRepair', domain: 'engine', type: { kind: 'enum', values: ['on', 'report', 'off'] }, default: 'on', reload: 'restart',
    description: 'At every start, on repairs links Obsidian can\'t follow, report only logs them, and off skips the check.' },
  { key: 'extractionEnabled', domain: 'engine', type: { kind: 'bool' }, default: true, reload: 'restart',
    envSeed: { var: 'EXTRACTION_ENABLED', parse: raw => raw.trim().toLowerCase() !== 'false' },
    description: 'Uses paid services to read recordings, pictures and scanned PDFs.' },
  { key: 'visionProvider', domain: 'engine', type: { kind: 'enum', values: ['gemini', 'claude', 'model'] }, default: 'gemini', reload: 're-arm',
    envSeed: { var: 'VISION_PROVIDER', parse: (raw: string) => raw.trim().toLowerCase() === 'qwen' ? 'model' : raw.trim() },
    description: 'The service that reads pictures and scanned PDFs: gemini, claude, or model, which uses visionModel.' },
  { key: 'visionModel', domain: 'engine', type: { kind: 'model-ref' }, default: '[[Qwen 3.7 Plus]]', reload: 're-arm',
    envSeed: { var: 'QWEN_VISION_MODEL' },
    description: 'Reads pictures when visionProvider is model. Choose one that can see images.' },
  { key: 'memoryConsolidationModel', domain: 'engine', type: { kind: 'model-ref' }, default: '[[Qwen 3.7 Plus]]', reload: 'next-use',
    envSeed: { var: 'MEMORY_CONSOLIDATION_MODEL' },
    description: 'Compares a new memory with the ones you have, and merges repeats.' },
  { key: 'memoryMergeScores', domain: 'engine', type: { kind: 'enum', values: ['off', 'record'] }, default: 'off', reload: 'next-use',
    description: 'A trial that scores each decision to merge memories. It changes no decision.' },
  { key: 'featureNotes', domain: 'engine', type: { kind: 'bool' }, default: false, reload: 'next-use',
    description: 'Writes a note that says what each feature does with your settings.' },
];
