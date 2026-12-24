import { useState } from 'react';
import { go, href, usePlace } from '../lib/router.js';
import { useVault } from '../lib/vault.js';
import { CopiesOfNotes } from '../organize/alike.js';
import { FindDates } from '../organize/dates.js';
import { Filing } from '../organize/filing.js';
import { FillFields, TypeNotes } from '../organize/fill.js';
import { MissingNotes } from '../organize/missing.js';
import { Report } from '../organize/report.js';
import { SurveyUntyped } from '../organize/survey.js';
import { InlineTags } from '../organize/tags.js';
import { RunList } from '../runs/run-list.js';
import { Head } from '../ui/head.js';
import { Tabs } from '../ui/parts.js';

const TABS = [
  { id: 'report', label: 'To do' }, { id: 'types', label: 'No type' }, { id: 'alike', label: 'Copies' }, { id: 'missing', label: 'Missing nodes' }, { id: 'dates', label: 'Dates' }, { id: 'filing', label: 'Filing' }, { id: 'runs', label: 'Runs' },
] as const;
type Tab = (typeof TABS)[number]['id'];

/** Marshal, the suite's organizing: what is out of order, and the tools that put it right. Each looks first and can be undone. */
export default function OrganizePage() {
  const { parts, query } = usePlace();
  const { session } = useVault();
  const tabs = TABS.filter((entry) => entry.id !== 'runs' || session.curator);
  const tab: Tab = tabs.find((entry) => entry.id === parts[1])?.id ?? 'report';
  const [typing, setTyping] = useState(false);
  const [filling, setFilling] = useState(false);
  const fill = query.get('fill');
  return (
    <div className="wa-page">
      <Head title="Organize" note="Tools to tidy your vault, each with a preview and an undo" actions={session.curator ? [
        { label: 'Type nodes…', run: () => setTyping(true) }, { label: 'Fill fields…', run: () => setFilling(true) }, { label: 'Nightly settings', icon: 'sliders', bare: true, to: href('settings', 'curator') },
      ] : []} />
      <div className="wa-bar"><Tabs label="Organize" value={tab} tabs={tabs} onChange={(next) => go(next === 'report' ? href('organize') : href('organize', next))} /></div>
      {tab === 'report' ? <Report row={query.get('row')} /> : (
        <div className="wa-stack is-wide">
          {tab === 'types' && <><SurveyUntyped /><section className="wa-card"><header className="wa-card-head"><h2>Inline tags</h2></header><InlineTags /></section></>}
          {tab === 'alike' && <CopiesOfNotes />}{tab === 'missing' && <MissingNotes />}{tab === 'dates' && <FindDates />}{tab === 'filing' && <Filing />}
          {tab === 'runs' && <section className="wa-card"><RunList jobs={['type-notes', 'fill-fields']} title="Paid runs" /></section>}
        </div>
      )}
      {typing && <TypeNotes onClose={() => setTyping(false)} />}
      {(filling || fill !== null) && session.curator && <FillFields {...(fill ? { type: fill } : {})} onClose={() => { setFilling(false); if (fill !== null) go(href('organize', ...(tab === 'report' ? [] : [tab])), { replace: true }); }} />}
    </div>
  );
}
