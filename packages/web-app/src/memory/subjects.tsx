import { useState } from 'react';
import { NotePicker } from '../ui/note-picker.js';
import { Button } from '../ui/parts.js';
import { Icon } from '../ui/icon.js';
import { useSubjectKinds, type Subject } from './memory.js';

/** Who or what a memory is about, as removable names with one more to add. */
export function EditSubjects({ value, onChange, disabled }: { value: readonly Subject[]; onChange: (next: Subject[]) => void; disabled?: boolean }) {
  const [adding, setAdding] = useState(false);
  const kinds = useSubjectKinds();
  const add = (subject: Pick<Subject, 'name' | 'node_id' | 'title'>): void => {
    setAdding(false);
    onChange([...value, { ...subject, status: subject.node_id ? 'linked' : 'unmatched', set_by: 'tool' }]);
  };
  const has = (id: string | null, name: string): boolean => value.some((subject) => (id !== null && subject.node_id === id) || subject.name.toLowerCase() === name.toLowerCase());
  return (
    <div className="wa-kinds">
      {value.map((subject, i) => (
        <span key={`${subject.node_id}:${subject.name}`} className="wa-pill">{subject.title ?? subject.name}{subject.node_id === null && <span className="wa-faint">no node yet</span>}
          <button type="button" className="wa-pill-x" aria-label={`Remove ${subject.title ?? subject.name}`} disabled={disabled} onClick={() => onChange(value.filter((_, at) => at !== i))}><Icon name="close" size={12} /></button></span>
      ))}
      <Button icon="plus" disabled={disabled} onClick={() => setAdding(true)}>{value.length === 0 ? 'Add a person, company or project' : 'Add'}</Button>
      {adding && <NotePicker title="Add a person, company or project" placeholder="A person, company or project" kinds={kinds} leaveOut={(note) => has(note.id, note.title ?? '')}
        last={{ label: (text) => <>“{text}”, a name with no node yet</>, run: (text) => { if (has(null, text)) setAdding(false); else add({ name: text, node_id: null, title: null }); } }}
        onPick={(note) => add({ name: note.title ?? note.file_path, node_id: note.id, title: note.title })} onClose={() => setAdding(false)} />}
    </div>
  );
}
