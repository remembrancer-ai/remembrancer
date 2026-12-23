import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Schema } from '@vault/query-core';
import { editorFields, NoteFields, plainFields, useVizClient, type CommitReceipt, type PreviewRef } from '@vault/viz-ui';
import { factDay } from '../lib/format.js';
import { href } from '../lib/router.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { Link } from '../ui/link.js';
import { Button, Menu, Pill, Quiet, Row, Section } from '../ui/parts.js';
import { useVizTypeNames } from './types.js';
import type { FullNote, LinkEnd } from './note.js';

/** Where a link in a panel leads: beside a view it changes the preview, on a note's own page it goes to the other note. */
export type OpenRef = (ref: PreviewRef) => void;

/** The note's fields, edited in place with the rules a board's cells use. */
export function Properties({ note, reload, onOpen }: { note: FullNote; reload: () => void; onOpen: OpenRef }) {
  const client = useVizClient();
  const [schemas, setSchemas] = useState<ReadonlyMap<string, Schema>>(new Map());
  const typesKey = note.types.join('\n');
  useEffect(() => {
    let live = true;
    void Promise.all(typesKey.split('\n').filter(Boolean).map(async (type) => [type, await client.describeSchema(type)] as const))
      .then((read) => { if (live) setSchemas(new Map(read.flatMap(([type, reply]) => (reply.ok ? [[type, reply.data] as const] : [])))); })
      .catch(() => { /* Fields still show, as text, without their schemas. */ });
    return () => { live = false; };
  }, [client, typesKey]);
  const values = useMemo(() => plainFields(note.fields), [note.fields]);
  const fields = useMemo(() => editorFields(note.types, schemas, Object.keys(values)), [note.types, schemas, values]);
  const committed = (receipt?: CommitReceipt): void => wrote('Field saved.', receipt?.operation_id);
  if (fields.length === 0) return <Quiet>{note.types.length === 0 ? 'Give the note a kind to get its fields.' : 'This kind has no fields.'}</Quiet>;
  return <NoteFields key={`${note.id}@${note.version}`} node={note} fields={fields} values={values} onCommitted={committed} onReload={reload} onOpenPreview={onOpen} />;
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
        <Menu key={type} button={type} look="outline" label={`Kind: ${type}`} items={[{ label: `Remove ${type}`, icon: 'close', run: () => change({ remove_types: [type] }, `No longer a ${type}.`) }]} />
      ))}
      {others.length > 0 && <Menu button={note.types.length === 0 ? 'Give it a kind' : undefined} icon="plus" label="Add a kind" items={others.map((type) => ({ label: type, icon: 'tag' as const, run: () => change({ add_types: [type] }, `Now a ${type}.`) }))} />}
    </div>
  );
}

interface Neighbour { id: string | null; title: string; relations: string[]; context: string }

/** Links gathered by the note at the other end: one note linked three ways is one line. */
export function neighbours(groups: Record<string, LinkEnd[]>, end: 'source' | 'target'): Neighbour[] {
  const found = new Map<string, Neighbour>();
  for (const [relation, links] of Object.entries(groups)) {
    for (const link of links) {
      const id = (end === 'source' ? link.source_id : link.target_id) ?? null;
      const title = (end === 'source' ? link.source_title : link.target_title) ?? 'Untitled';
      const key = id ?? `?${title}`;
      const entry = found.get(key) ?? { id, title, relations: [], context: '' };
      if (relation !== 'wiki-link' && !entry.relations.includes(relation)) entry.relations.push(relation);
      if (relation === 'wiki-link' && !entry.context && link.context) entry.context = link.context;
      found.set(key, entry);
    }
  }
  return [...found.values()];
}

const SHOWN = 6;
/** An embedded file, which no note stands for. */
const FILE = /\.(?!md$)[a-z0-9]{2,5}$/i;

function LinkList({ title, items, onOpen }: { title: string; items: Neighbour[]; onOpen: OpenRef }) {
  const [all, setAll] = useState(false);
  return (
    <Section title={`${title} · ${items.length}`} actions={items.length > SHOWN && <Button onClick={() => setAll(!all)}>{all ? 'Fewer' : 'All'}</Button>}>
      {items.length === 0 && <Quiet>None.</Quiet>}
      {items.slice(0, all ? undefined : SHOWN).map((item) => (
        <Row key={item.id ?? item.title} icon="file" title={item.id ? <button type="button" className="wa-link" onClick={() => onOpen({ nodeId: item.id! })}>{item.title}</button> : <span className="wa-dim">{item.title}{FILE.test(item.title) ? '' : ' · no note yet'}</span>}
          note={item.relations.length > 0 ? item.relations.join(', ') : item.context.replace(/\[\[(?:[^\]|]*\|)?([^\]|]*)\]\]/g, '$1').slice(0, 140)} />
      ))}
    </Section>
  );
}

export function Links({ note, onOpen }: { note: FullNote; onOpen: OpenRef }) {
  return (
    <>
      <LinkList title="Linked from" items={neighbours(note.relationships.incoming, 'source')} onOpen={onOpen} />
      <LinkList title="Links to" items={neighbours(note.relationships.outgoing, 'target')} onOpen={onOpen} />
    </>
  );
}

export function Memories({ note, limit = 5, actions }: { note: FullNote; limit?: number; actions?: ReactNode }) {
  const memories = note.memories ?? [];
  return (
    <Section title="Memories that bear on it" actions={actions}>
      {memories.length === 0 && <Quiet>None yet.</Quiet>}
      {memories.slice(0, limit).map((memory) => (
        <Row key={memory.id} title={<Link className="wa-plain-link" to={href('memory', { id: String(memory.id) })}>{memory.content}</Link>} note={memory.valid_at ? `true since ${factDay(memory.valid_at)}` : memory.category}>
          {memory.invalid_at && <Pill tone="todo">true until {factDay(memory.invalid_at)}</Pill>}
        </Row>
      ))}
    </Section>
  );
}

