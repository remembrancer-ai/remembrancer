import { useState } from 'react';
import { descriptorsFor, type FeatureRow, type SettingDescriptor } from '@vault/settings-registry';
import { useAction } from '../lib/data.js';
import { wrote } from '../lib/toasts.js';
import { Button, Trouble } from '../ui/parts.js';
import { Setting } from './setting.js';
import { movedWords, plain, setFeature } from './settings.js';

const TONE: Record<string, string> = { on: 'done', apply: 'done', preview: 'progress', report: 'progress', 'reads-nothing': 'blocked' };

/** One thing the suite does by itself: what it is set to do now, its states, and the settings behind it. */
export function Feature({ feature }: { feature: FeatureRow }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const keys = new Map(descriptorsFor(feature.domain).map((descriptor) => [descriptor.key, descriptor]));
  const behind = feature.keys.flatMap((key) => (keys.has(key) ? [keys.get(key)!] : []));
  const set = (state: string): void => void run(async () => { const answer = await setFeature(feature.domain, feature.feature, state); wrote([`${feature.label}: ${feature.states?.find((entry) => entry.id === state)?.label.toLowerCase() ?? state}.`, movedWords(answer)].filter(Boolean).join(' ')); });
  const summary = plain(feature.summary);
  return (
    <section className="wa-card wa-feature">
      <header className="wa-card-head">{feature.state && <span className={`wa-dot is-${TONE[feature.state.id] ?? 'todo'}`} />}<h2>{feature.label}</h2>
        {feature.states && <select className="wa-select" aria-label={feature.label} disabled={busy} value={feature.state?.id ?? ''} onChange={(event) => set(event.target.value)}>{feature.states.map((state) => <option key={state.id} value={state.id} disabled={!state.settable}>{state.label}</option>)}</select>}
        {behind.length > 0 && <Button pressed={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Settings'}</Button>}</header>
      <p className="wa-lede">{summary.charAt(0).toUpperCase() + summary.slice(1)}.</p>
      {(feature.notices ?? []).map((notice) => <Trouble key={notice}>{plain(notice)}</Trouble>)}
      {error && <Trouble>{error}</Trouble>}
      {open && <SettingList settings={behind} />}
    </section>
  );
}

export function SettingList({ settings }: { settings: readonly SettingDescriptor[] }) {
  return <div className="wa-settings">{settings.map((descriptor) => <Setting key={`${descriptor.domain}.${descriptor.key}`} descriptor={descriptor} />)}</div>;
}
