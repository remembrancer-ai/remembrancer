import { useState } from 'react';
import type { ChatPermissions, Permission } from '@vault/client-core/chat';
import { setPermission, usePermissions } from '../lib/chat.js';
import { Button, Row } from '../ui/parts.js';

type Group = keyof ChatPermissions;

const GROUPS: ReadonlyArray<{ group: Group; label: string; note: string; says: Record<Permission, string> }> = [
  { group: 'changes', label: 'Changing the vault', note: 'Nodes, fields, types, memories and boards',
    says: { ask: 'Asks before changing anything', on: 'Makes changes without asking', off: 'Can’t change anything' } },
  { group: 'curator', label: 'Starting paid work', note: 'Wiki builds and other Curator runs',
    says: { ask: 'Asks before paid work', on: 'Starts paid work without asking', off: 'Can’t start paid work' } },
  { group: 'web', label: 'The web', note: 'Web searches, and pages from you or a search',
    says: { ask: 'Asks before using the web', on: 'Can use the web', off: 'Can’t use the web' } },
];
const CHOICES: ReadonlyArray<{ id: Permission; label: string }> = [{ id: 'ask', label: 'Ask first' }, { id: 'on', label: 'Allowed' }, { id: 'off', label: 'Off' }];

/** What the chat's model may do: one button that says how it stands, and opens to change it. */
export function MayDo({ curator }: { curator: boolean }) {
  const chosen = usePermissions();
  const [open, setOpen] = useState(false);
  const groups = GROUPS.filter(({ group }) => group !== 'curator' || curator);
  const [changes, ...others] = groups.map(({ group, says }) => says[chosen[group]]);
  return (
    <section className="wa-section" aria-label="What the model may do">
      <Row title={<Button className="wa-may" icon={open ? 'down' : 'right'} aria-expanded={open} onClick={() => setOpen(!open)}>{changes}</Button>}
        note={<span className="wa-may-rest">{others.join('. ')}. Can always read your vault.</span>} />
      {open && groups.map(({ group, label, note }) => (
        <Row key={group} title={<label htmlFor={`may-${group}`}>{label}</label>} note={note}>
          <select id={`may-${group}`} className="wa-select" value={chosen[group]} onChange={(event) => setPermission(group, event.target.value as Permission)}>{CHOICES.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}</select></Row>
      ))}
    </section>
  );
}
