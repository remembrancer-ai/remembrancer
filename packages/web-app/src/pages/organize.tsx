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
import { Button, ButtonLink, Tabs } from '../ui/parts.js';

const TABS = [
  { id: 'report', label: 'To do' }, { id: 'types', label: 'No type' }, { id: 'alike', label: 'Copies' }, { id: 'missing', label: 'Missing notes' }, { id: 'dates', label: 'Dates' }, { id: 'filing', label: 'Filing' }, { id: 'runs', label: 'Runs' },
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
      <header className="wa-head"><h1>Organize</h1><span className="wa-dim">Every change shows first what it does, and can be undone</span><span className="wa-spring" />
        {session.curator && <><Button onClick={() => setTyping(true)}>Type notes…</Button><Button onClick={() => setFilling(true)}>Fill fields…</Button></>}{session.curator && <ButtonLink icon="sliders" label="What runs overnight" to={href('settings', 'curator')} />}</header>
      <div className="wa-bar"><Tabs label="What to organize" value={tab} tabs={tabs} onChange={(next) => go(next === 'report' ? href('organize') : href('organize', next))} /></div>
      {tab === 'report' ? <Report row={query.get('row')} /> : (
        <div className="wa-stack is-wide">
          {tab === 'types' && <><SurveyUntyped /><section className="wa-card"><header className="wa-card-head"><h2>Tags that say what a note is</h2></header><InlineTags /></section></>}
          {tab === 'alike' && <CopiesOfNotes />}{tab === 'missing' && <MissingNotes />}{tab === 'dates' && <FindDates />}{tab === 'filing' && <Filing />}
          {tab === 'runs' && <section className="wa-card"><RunList jobs={['type-notes', 'fill-fields']} title="Paid runs" /></section>}
        </div>
      )}
      {typing && <TypeNotes onClose={() => setTyping(false)} />}
      {(filling || fill !== null) && session.curator && <FillFields {...(fill ? { type: fill } : {})} onClose={() => { setFilling(false); if (fill !== null) go(href('organize', ...(tab === 'report' ? [] : [tab])), { replace: true }); }} />}
    </div>
  );
}
