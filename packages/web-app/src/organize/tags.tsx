import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { count, counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { sayTrouble } from '../lib/toasts.js';
import { noteHref } from '../lib/vault.js';
import { useTypes } from '../note/types.js';
import { TypeForm } from '../schema/type-dialogs.js';
import { valueText, type GlobalField } from '../schema/schema.js';
import { Link } from '../ui/link.js';
import { Button, Dialog, Pager, Shown } from '../ui/parts.js';
import { byName, Pick } from '../ui/pick.js';
import { ChangeAll } from './bulk.js';

/** The entry that makes a new type. */
const NEW_TYPE = '\u0000new';

interface Tag { tag: string; notes: number; inline: number; in_field: number; untyped: number; nested_only: number; types: Array<{ type: string; notes: number }>; examples: Array<{ id: string; title: string }> }

async function carriers(tag: string): Promise<string[]> {
  const ids: string[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data } = await engine.run<{ total: number; notes: Array<{ id: string }> }>('list-inline-tags', { tag, limit: 500, offset });
    ids.push(...data.notes.map((note) => note.id));
    if (data.notes.length < 500 || ids.length >= data.total) return ids;
  }
}

/** What a tag says about its notes, as a type or as a field's value. */
function UseTag({ tag, onClose }: { tag: Tag; onClose: () => void }) {
  const types = useTypes().filter((row) => row.has_schema);
  const fields = useTool<Array<Pick<GlobalField, 'name' | 'field_type'>>>(engine, 'list-global-fields');
  const last = tag.tag.split('/').pop()!;
  const [as, setAs] = useState<'type' | 'field'>('type');
  const [type, setType] = useState(types.find((row) => row.name === last)?.name ?? '');
  const [field, setField] = useState('');
  const [value, setValue] = useState(last);
  const about = useTool<GlobalField>(engine, 'describe-global-field', field ? { name: field } : null);
  const [making, setMaking] = useState(false);
  const [ids, setIds] = useState<string[] | null>(null);
  if (ids) {
    return as === 'type' ? <ChangeAll title={`Give them the type ${type}?`} action="Give the type" which={{ ids }} change={{ add_types: [type] }} said={(notes) => `${notes} given the type ${type}. The tag stays in the text.`} onClose={onClose} />
      : <ChangeAll title={`Set ${field} to ${value}?`} action="Set it" which={{ ids }} change={{ set_fields: { [field]: about.data?.field_type === 'list' ? [value] : value } }} said={(notes) => `${field} set on ${notes}. The tag stays in the text.`} onClose={onClose} />;
  }
  if (making) return <TypeForm name={last} onClose={() => setMaking(false)} onSaved={setType} />;
  return (
    <Dialog title={`#${tag.tag}`} onClose={onClose}>
      <form className="wa-form" onSubmit={(event) => { event.preventDefault(); carriers(tag.tag).then(setIds, sayTrouble); }}>
        <p>On {counted(tag.notes, 'node')}. Turn the tag into:</p>
        <label className="wa-check"><input type="radio" name="as" checked={as === 'type'} onChange={() => setAs('type')} /><span>A type</span></label>
        {as === 'type' && <label><span>Type</span><Pick label="Type" value={type} onChange={(name) => { if (name === NEW_TYPE) setMaking(true); else setType(name); }} placeholder="Pick one"
          options={[...byName(types.map((row) => row.name)), ...(type && !types.some((row) => row.name === type) ? byName([type]) : []), { value: NEW_TYPE, label: 'A new type…' }]} /></label>}
        <label className="wa-check"><input type="radio" name="as" checked={as === 'field'} onChange={() => setAs('field')} /><span>A field’s value</span></label>
        {as === 'field' && <><label><span>Field</span><Pick label="Field" value={field} onChange={setField} placeholder="Pick one" options={byName((fields.data ?? []).map((row) => row.name))} /></label>
          <label><span>Value</span>{about.data?.enum_values ? <Pick label="Value" value={about.data.enum_values.includes(value) ? value : ''} onChange={setValue} placeholder="Pick one" options={byName(about.data.enum_values.map(valueText))} /> : <input className="wa-input" value={value} onChange={(event) => setValue(event.target.value)} />}</label>
          <p className="wa-dim">Replaces the field’s current value on these nodes.</p></>}
        <div className="wa-actions"><Button onClick={onClose}>Cancel</Button><Button submit look="primary" disabled={as === 'type' ? !type : !field || !value || (about.data?.enum_values !== undefined && about.data.enum_values !== null && !about.data.enum_values.includes(value))}>Preview</Button></div>
      </form>
    </Dialog>
  );
}

const PAGE = 100;

/** The #tags in notes' text, which nothing reads until they become a type or a field's value. */
export function InlineTags() {
  const [offset, setOffset] = useState(0);
  const read = useTool<{ total_tags: number; tags: Tag[] }>(engine, 'list-inline-tags', { limit: PAGE, offset });
  const [tag, setTag] = useState<Tag | null>(null);
  return (
    <>
      <Shown read={read} empty={(data) => data.total_tags === 0 && 'No #tags in your notes.'}>{(data) => (
        <><div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>Tag</th><th className="is-num">Nodes</th><th>Examples</th><th>Types</th><th /></tr></thead><tbody>
          {data.tags.map((row) => (
            <tr key={row.tag}><td>#{row.tag}</td><td className="is-num">{count(row.notes)}</td><td className="wa-dim">{row.examples.slice(0, 2).map((note, i) => <span key={note.id}>{i > 0 && ', '}<Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title}</Link></span>)}</td>
              <td className="wa-dim">{[...row.types.slice(0, 3).map(({ type, notes }) => `${type} ${notes}`), ...(row.untyped > 0 ? [`none ${row.untyped}`] : [])].join(', ')}</td><td className="is-end"><Button look="outline" onClick={() => setTag(row)}>Convert…</Button></td></tr>
          ))}
        </tbody></table></div><Pager offset={offset} page={PAGE} total={data.total_tags} onChange={setOffset} /></>
      )}</Shown>
      {tag && <UseTag tag={tag} onClose={() => setTag(null)} />}
    </>
  );
}
