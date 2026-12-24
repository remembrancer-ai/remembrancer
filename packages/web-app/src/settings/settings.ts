import type { FeatureRow, ModelJobRow, SettingDescriptor, SettingsDomain } from '@vault/settings-registry';
import { descriptorsFor, DOMAINS, MODEL_JOBS, validateValue } from '@vault/settings-registry';
import { engine } from '../lib/server.js';

export interface JobMoved { job: string; label: string; from: string | null; to: string | null; inactive_from?: string; inactive_to?: string }
export interface FeatureMoved { feature: string; label: string; state_from?: string; state_to?: string; summary: string; notices?: string[] }
interface Answer { applied?: string[]; would_apply?: string[]; model_jobs_moved?: JobMoved[]; features_moved?: FeatureMoved[] }

/** The parts of get-settings only this page reads. */
export interface Overview { model_jobs?: ModelJobRow[]; features?: FeatureRow[] }

const REFUSED = new Set(['SETTINGS_UNKNOWN_KEY', 'SETTINGS_INVALID_VALUE', 'SETTINGS_MODEL_REF_UNRESOLVED']);

/** Writes settings, all or none as the caller sees it: the Engine keeps the good keys and only warns about a refused one, so a refusal is thrown. */
export async function save(domain: SettingsDomain, patch: Record<string, unknown>): Promise<Answer> {
  const { data, warnings } = await engine.run<Answer>('update-settings', { domain, patch });
  const refused = warnings.find((warning) => warning.code !== undefined && REFUSED.has(warning.code));
  if (refused) throw new Error(refused.message ?? 'The Engine refused that value.');
  return data;
}

/** Turns something on or off by its name, and lets the Engine work out which settings that takes. */
export async function setFeature(domain: SettingsDomain, id: string, state: string): Promise<Answer> {
  return (await engine.run<Answer>('update-settings', { domain, feature: { id, state } })).data;
}

/** What else a change moved: one model setting can stand behind a dozen jobs. */
export function movedWords(answer: Answer): string {
  const jobs = answer.model_jobs_moved ?? [];
  const moved = jobs.filter((job) => job.from !== job.to);
  const notes = [...new Set((answer.features_moved ?? []).flatMap((feature) => feature.notices ?? []))];
  return [moved.length > 1 ? `${moved.length} jobs run on ${moved[0]!.to ?? 'nothing'} now.` : moved.length === 1 ? `${moved[0]!.label} runs on ${moved[0]!.to ?? 'nothing'} now.` : '', ...notes.map(plain)].filter(Boolean).join(' ');
}

const DESCRIPTORS = DOMAINS.flatMap((domain) => descriptorsFor(domain));
const LABELS = new Map(DESCRIPTORS.flatMap(({ key, label }) => (label === undefined ? [] : [[key, label] as const])));

/** What a setting is called here. One without a name of its own gets its key in words: "wikiPageLimit" → "Wiki page limit". */
export function keyLabel(key: string): string {
  const named = LABELS.get(key);
  if (named !== undefined) return named;
  const words = key.replace(/Cents$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/\bai\b/g, 'AI').replace(/\btz\b/, 'time zone');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Whose model a job uses when it has none of its own. */
export function inheritedModel(key: string): string {
  const job = MODEL_JOBS.find((entry) => entry.key === key);
  return key === 'model' || !job ? 'the main model' : `the model for ${job.label.toLowerCase()}`;
}

const KEYS = new Set(DESCRIPTORS.map((descriptor) => descriptor.key));

/** The suite's words without their Markdown and issue numbers, and with settings called what this page calls them. */
export const plain = (text: string): string => text.replace(/\s*\(#\d+\)/g, '').replace(/`([^`]+)`/g, '$1')
  .replace(/\b[a-z]+(?:[A-Z][A-Za-z]*)+\b/g, (word) => (KEYS.has(word) ? `“${keyLabel(word)}”` : word));

const isCents = (key: string): boolean => key.endsWith('Cents');

/** A value as its box shows it. */
export function toText(descriptor: SettingDescriptor, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join('\n');
  return isCents(descriptor.key) && typeof value === 'number' ? (value / 100).toFixed(2) : String(value);
}

/** What was typed as a value of the setting's kind, or why it isn't one. */
export function fromText(descriptor: SettingDescriptor, text: string): { value: unknown } | { problem: string } {
  const { type } = descriptor;
  const trimmed = text.trim();
  let value: unknown = type.kind === 'text' ? text : trimmed;
  if (type.kind === 'int') value = trimmed === '' ? null : isCents(descriptor.key) ? Math.round(Number(trimmed) * 100) : Number(trimmed);
  else if (trimmed === '' && 'nullable' in type && type.nullable) value = null;
  else if (type.kind === 'string-list') value = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (value === null && type.kind === 'int' && !type.nullable) return { problem: 'Give a number.' };
  // Outside the vault map the Engine takes "nothing" as "back to the default", which would put a limit where none was asked for.
  if (value === null && descriptor.domain !== 'vault' && descriptor.default !== null) return { problem: `Give ${isCents(descriptor.key) ? 'an amount' : 'a value'}. For no limit, leave its line empty in the settings note linked from this page.` };
  const problem = validateValue(descriptor, value);
  if (!problem) return { value };
  return { problem: type.kind === 'int' && isCents(descriptor.key) ? 'Give an amount in dollars, such as 1.50.' : `It ${problem}.` };
}

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
