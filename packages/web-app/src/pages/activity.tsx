import { Changes } from '../activity/changes.js';
import { Files } from '../activity/files.js';
import { Health } from '../activity/health.js';
import { Journal } from '../activity/journal.js';
import { CuratorRuns } from '../activity/runs.js';
import { go, href, usePlace } from '../lib/router.js';
import { useVault } from '../lib/vault.js';
import { Head } from '../ui/head.js';
import { Tabs } from '../ui/parts.js';

const TABS = [{ id: 'changes', label: 'Changes', icon: 'undo' }, { id: 'files', label: 'Files', icon: 'file' }, { id: 'runs', label: 'Curator', icon: 'sparkles' }, { id: 'journal', label: 'Journal', icon: 'book' }, { id: 'health', label: 'Health', icon: 'activity' }] as const;
type Tab = (typeof TABS)[number]['id'];

/** What was done to the vault, by whom and how it can be undone, and whether everything works. */
export default function ActivityPage() {
  const { parts } = usePlace();
  const { session } = useVault();
  const tabs = TABS.filter((entry) => session.curator || (entry.id !== 'runs' && entry.id !== 'journal'));
  const tab: Tab = tabs.find((entry) => entry.id === parts[1])?.id ?? 'changes';
  return (
    <div className="wa-page" data-list={tab === 'journal' || tab === 'health' ? undefined : ''}>
      <Head title="Activity" note="History and health of your vault" row={<Tabs label="Activity" value={tab} tabs={tabs} onChange={(next) => go(next === 'changes' ? href('activity') : href('activity', next))} />} />
      {tab === 'changes' ? <Changes /> : tab === 'files' ? <Files /> : tab === 'runs' ? <CuratorRuns /> : tab === 'journal' ? <Journal /> : <Health />}
    </div>
  );
}
