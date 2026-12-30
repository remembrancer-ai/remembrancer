import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Schema } from '@vault/query-core';
import { editorFields, NoteFields, plainFields, useSchemasVersion, useVizClient, type CommitReceipt, type PreviewRef } from '@vault/viz-ui';
import { factDay } from '../lib/format.js';
import { href } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { Link } from '../ui/link.js';
import { Menu, Pill, Quiet, Row, Section } from '../ui/parts.js';
import { useOffers } from './guesses.js';
import { useVizTypeNames } from './types.js';
import type { FullNote } from './note.js';

/** Where a link in a panel leads: beside a view it changes the preview, on a note's own page it goes to the other note. */
export type OpenRef = (ref: PreviewRef) => void;

/** The note's fields, edited in place with the rules a board's cells use. */
export function Properties({ note, reload, onOpen }: { note: FullNote; reload: () => void; onOpen: OpenRef }) {
  const client = useVizClient();
  const offers = useOffers(note);
  const [schemas, setSchemas] = useState<ReadonlyMap<string, Schema>>(new Map());
  const typesKey = note.types.join('\n');
  const schemasVersion = useSchemasVersion();
  useEffect(() => {
    let live = true;
    void Promise.all(typesKey.split('\n').filter(Boolean).map(async (type) => [type, await client.describeSchema(type)] as const))
      .then((read) => { if (live) setSchemas(new Map(read.flatMap(([type, reply]) => (reply.ok ? [[type, reply.data] as const] : [])))); })
      .catch(() => { /* Fields still show, as text, without their schemas. */ });
    return () => { live = false; };
  }, [client, typesKey, schemasVersion]);
  const values = useMemo(() => plainFields(note.fields), [note.fields]);
  const fields = useMemo(() => editorFields(note.types, schemas, Object.keys(values)), [note.types, schemas, values]);
  const committed = (receipt?: CommitReceipt): void => wrote('Field saved.', receipt?.operation_id);
  if (fields.length === 0) return <Quiet>{note.types.length === 0 ? 'Add a type to get its fields.' : 'This type has no fields.'}</Quiet>;
  return <NoteFields key={`${note.id}@${note.version}`} node={note} fields={fields} values={values} offers={offers} onCommitted={committed} onReload={reload} onOpenPreview={onOpen} />;
}

/** The note's kinds, each with a menu, and one to add another. */
export function Kinds({ note }: { note: FullNote }) {
  const names = useVizTypeNames();
  const change = (args: object, said: string): void => {
    engine.run<{ operation_id?: string }>('update-node', { node_id: note.id, expected_version: note.version, dry_run: false, ...args })
      .then(({ data }) => wrote(said, data.operation_id), sayTrouble);
  };
  const others = names.filter((name) => !note.types.includes(name));
  return (
    <div className="wa-kinds">
      {note.types.map((type) => (
        <Menu key={type} button={type} look="outline" label={`Type: ${type}`} items={[{ label: `Remove ${type}`, icon: 'close', run: () => change({ remove_types: [type] }, `No longer a ${type}.`) }]} />
      ))}
      {others.length > 0 && <Menu button={note.types.length === 0 ? 'Give it a type' : undefined} icon="plus" label="Add a type" items={others.map((type) => ({ label: type, icon: 'tag' as const, run: () => change({ add_types: [type] }, `Now a ${type}.`) }))} />}
    </div>
  );
}

export function Memories({ note, limit = 5, actions }: { note: FullNote; limit?: number; actions?: ReactNode }) {
  const memories = note.memories ?? [];
  return (
    <Section title="Related memories" actions={actions}>
      {memories.length === 0 && <Quiet>None yet.</Quiet>}
      {memories.slice(0, limit).map((memory) => (
        <Row key={memory.id} title={<Link className="wa-plain-link" to={href('memory', { id: String(memory.id) })}>{memory.content}</Link>} note={memory.valid_at ? `true since ${factDay(memory.valid_at)}` : memory.category}>
          {memory.invalid_at && <Pill tone="todo">true until {factDay(memory.invalid_at)}</Pill>}
        </Row>
      ))}
    </Section>
  );
}

