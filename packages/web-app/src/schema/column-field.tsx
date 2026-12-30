import { useState } from 'react';
import { Button, Dialog, Loading, Trouble } from '../ui/parts.js';
import { RenameField } from './field-page.js';
import { MergeInto } from './merge-field.js';
import { useField, useFieldNames } from './schema.js';

export interface ColumnFieldAsk { what: 'rename' | 'merge'; field: string; renamed: (name: string) => () => void }

/** Renames a field, or merges it into another, from the column of a view that shows it. */
export default function ColumnField({ ask: { what, field, renamed }, onClose }: { ask: ColumnFieldAsk; onClose: () => void }) {
  const [merging, setMerging] = useState(what === 'merge');
  const names = useFieldNames();
  // A column can also be of a field that some nodes have and that was never set up: there is nothing to rename.
  const known = names.data?.some((entry) => entry.name === field);
  const read = useField(known ? field : null);
  if (names.error || read.error || !names.data || (known && !read.data)) {
    return <Dialog title={merging ? `Merge ${field} into another field` : `Rename ${field}`} onClose={onClose}>{names.error || read.error ? <Trouble retry={names.error ? names.reload : read.reload}>{names.error ?? read.error}</Trouble> : <Loading />}</Dialog>;
  }
  const holds = read.data;
  if (merging) return <MergeInto field={field} links={holds?.field_type === 'reference' || holds?.list_item_type === 'reference'} inView onClose={onClose} onDone={renamed} />;
  if (holds) return <RenameField field={holds} inView onClose={onClose} onDone={renamed} />;
  return (
    <Dialog title={`Rename ${field}`} onClose={onClose}>
      <p>“{field}” is on some of your nodes, but it isn’t one of your fields, so it can’t be renamed. You can move its values into a field.</p>
      <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button look="primary" onClick={() => setMerging(true)}>Merge into a field…</Button></div>
    </Dialog>
  );
}
