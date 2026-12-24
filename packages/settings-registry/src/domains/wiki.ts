import type { SettingDescriptor } from '../types.js';

/**
 * Wiki rendering settings (`Settings/Wiki.md`). The names wikis read in notes (kinds, fields,
 * status values, the wiki folder) moved to the vault domain; their old keys here are aliases
 * (`VAULT_ALIASES`).
 */
export interface WikiSettings {
  subpageCap: number; liveTaskGroupCap: number; liveRelatedCap: number;
  renderRelatedLive: boolean;
  staleDays: number; upcomingDays: number; recentDays: number;
}

const n = (key: string, dflt: number, description: string): SettingDescriptor =>
  ({ key, domain: 'wiki', type: { kind: 'int', min: 1 }, default: dflt, reload: 'next-use', description });
// A day-count window. Capped at ten years so a date computed from it stays in range.
const days = (key: string, dflt: number, description: string): SettingDescriptor =>
  ({ key, domain: 'wiki', type: { kind: 'int', min: 1, max: 3650 }, default: dflt, reload: 'next-use', description });

export const WIKI_DESCRIPTORS: SettingDescriptor[] = [
  n('subpageCap', 20, 'Most pages listed on a wiki\'s home.'),
  n('liveTaskGroupCap', 8, 'Most tasks shown in each group of tasks on a wiki page.'),
  n('liveRelatedCap', 12, 'Most nodes shown in each list of related nodes.'),
  { key: 'renderRelatedLive', domain: 'wiki', type: { kind: 'bool' }, default: true, reload: 'next-use',
    description: 'Shows lists of related nodes on wiki pages.' },
  days('staleDays', 30, 'A project\'s nodes and tasks count as stale after this many days without a change.'),
  days('upcomingDays', 14, 'An open task due within this many days counts as upcoming.'),
  days('recentDays', 7, 'A finished task or a changed node counts as recent for this many days.'),
];
