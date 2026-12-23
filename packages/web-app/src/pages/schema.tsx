import { useState } from 'react';
import { count } from '../lib/format.js';
import { go, href, usePlace } from '../lib/router.js';
import { useTypes } from '../note/types.js';
import { InlineTags } from '../organize/tags.js';
import { FieldForm } from '../schema/field-form.js';
import { FieldPage } from '../schema/field-page.js';
import { TYPE_WORDS, useFieldNames } from '../schema/schema.js';
import { TypeForm } from '../schema/type-dialogs.js';
import { ofType, TypePage } from '../schema/type-page.js';
import { Link } from '../ui/link.js';
import { Button, ButtonLink, Quiet, Tabs, Trouble } from '../ui/parts.js';

/** Types, the fields they share, and the tags that could be either. */
export default function SchemaPage() {
  const { parts: [, area = '', name = ''] } = usePlace();
  const types = useTypes();
  const fields = useFieldNames();
  const [list, setList] = useState<'types' | 'fields'>(area === 'field' ? 'fields' : 'types');
  const [adding, setAdding] = useState<'type' | 'field' | null>(null);
  const [filter, setFilter] = useState('');
  const wanted = (entry: string): boolean => entry.toLowerCase().includes(filter.trim().toLowerCase());
  const first = types.find((type) => type.has_schema);
  const typeName = area === 'type' ? name : area === '' ? first?.name ?? '' : '';
  const row = types.find((type) => type.name === typeName);
  return (
    <div className="wa-page is-full">
      <header className="wa-head"><h1>Schema</h1><span className="wa-dim">What kinds of note there are, and what each holds</span><span className="wa-spring" />
        <ButtonLink icon="tag" to={href('schema', 'tags')}>Inline tags</ButtonLink><ButtonLink icon="sliders" to={href('settings', 'vault')}>Vault map</ButtonLink>
        <Button icon="plus" look="outline" onClick={() => setAdding('field')}>New field…</Button><Button icon="plus" look="primary" onClick={() => setAdding('type')}>New type…</Button></header>
      <div className="wa-split">
        <nav className="is-list wa-tree" aria-label="Types and fields">
          <Tabs label="List" value={list} onChange={setList} tabs={[{ id: 'types', label: 'Types' }, { id: 'fields', label: 'Fields' }]} />
          <input className="wa-input wa-filter" type="search" aria-label="Filter the list" placeholder="Filter" value={filter} onChange={(event) => setFilter(event.target.value)} />
          {list === 'types' ? types.filter((type) => wanted(type.name)).map((type) => <Link key={type.name} className={`wa-leaf is-folder${type.name === typeName ? ' is-on' : ''}`} to={href('schema', 'type', type.name)}><span>{type.name}{!type.has_schema && <span className="wa-faint"> · not set up</span>}</span><span className="wa-faint">{count(type.node_count)}</span></Link>)
            : (fields.data ?? []).filter((field) => wanted(field.name)).map((field) => <Link key={field.name} className={`wa-leaf is-folder${area === 'field' && field.name === name ? ' is-on' : ''}`} to={href('schema', 'field', field.name)}><span>{field.name}</span><span className="wa-faint">{TYPE_WORDS[field.field_type].toLowerCase()}</span></Link>)}
          {fields.error && <Trouble retry={fields.reload}>{fields.error}</Trouble>}
        </nav>
        <div className="is-body">
          {area === 'tags' ? <><div className="wa-bar"><strong>Inline tags</strong><span className="wa-dim">Tags in your notes’ text. Nothing reads them until they become a type or a value.</span></div><InlineTags /></>
            : area === 'field' ? <FieldPage key={name} name={name} onMoved={(next) => go(href('schema', 'field', next), { replace: true })} onGone={() => go(href('schema'), { replace: true })} />
              : typeName === '' ? <Quiet>No types yet. A type says what kind of note something is, such as a meeting, and which fields it has.</Quiet>
                : row && !row.has_schema ? <><Quiet>{count(row.node_count)} {row.node_count === 1 ? 'note says it is' : 'notes say they are'} “{typeName}”, but the type isn’t set up, so it has no fields and nothing is checked.</Quiet><div className="wa-actions is-start"><Button look="primary" onClick={() => setAdding('type')}>Set it up…</Button><ButtonLink look="outline" to={ofType(typeName)}>Its notes</ButtonLink></div></>
                  : <TypePage key={typeName} name={typeName} onGone={() => go(href('schema'), { replace: true })} />}
        </div>
      </div>
      {adding === 'type' && <TypeForm name={row && !row.has_schema ? row.name : ''} onClose={() => setAdding(null)} onSaved={(made) => { setList('types'); go(href('schema', 'type', made)); }} />}
      {adding === 'field' && <FieldForm onClose={() => setAdding(null)} onSaved={(made) => { setList('fields'); go(href('schema', 'field', made)); }} />}
    </div>
  );
}
