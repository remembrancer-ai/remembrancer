import { useEffect, useState } from 'react';
import { refusedValues, type VaultMap } from '@vault/client-core';
import { editableFields, noteFormModel, readTypesNamed, type EditableField, type TaskFormModel } from '@vault/client-core/fields';
import { changedFields, fieldsToCreate, formControls, formValuesFrom, guessedLinks, newTaskValues, partsIn, taskFileName, TaskForm, taskFormModel, type FormValues, type TaskFormState } from '@vault/client-core/form';
import { linkLine, type TypedLine } from '@vault/client-core/lines';
import { chips } from '../lib/chips.js';
import { engine, errorText, ToolError } from '../lib/server.js';
import { say, sayTrouble, wrote } from '../lib/toasts.js';
import { useVault } from '../lib/vault.js';
import { TypeForm } from '../schema/type-dialogs.js';
import { Dialog, Loading } from '../ui/parts.js';
import { TAKEN } from './create.js';
import { editorOf } from './editor.js';
import { findFor, linkNameOf } from './find.js';
import { readOpen } from './guesses.js';
import { dropTyped, nodeOf, putBack, putLink } from './type-line.js';

/** The node the line is in. */
export interface Source { id: string; title: string; path: string }

interface Existing { id: string; title: string; types: string[]; fields?: Record<string, unknown>; written_fields?: Record<string, unknown>; version: number }

/** What the form starts with. */
interface Start {
  label: string;
  isTask: boolean;
  fields: readonly EditableField[];
  model: TaskFormModel;
  initial: TaskFormState;
  /** What the line says before and after the link. */
  prefix: string;
  end: string;
  /** The line is a link to this node, which gets the type. */
  existing: Existing | null;
  /** Its fields as they are. */
  before: FormValues;
}

async function readStart(line: TypedLine, type: string, source: Source, { vault, timeZone }: VaultMap): Promise<Start> {
  const [[defined], name, open] = await Promise.all([readTypesNamed(engine.call, [type]), linkNameOf({ node_id: source.id, title: source.title, file_path: source.path }), readOpen(source).catch(() => null)]);
  const from = { name, path: source.path };
  if (!defined) throw new Error(`There is no type “${type}” in your vault any more.`);
  const { wikiType, typeKey } = chips.fixed();
  const fields = editableFields([type], { types: new Map([[type, defined]]), wikiType, typeKey });
  if (fields === null) throw new Error(`Remembrancer writes the nodes of the type “${defined.label}” itself, so you can’t make one here.`);
  const isTask = type === vault.taskType;
  const model = isTask ? taskFormModel({ fields }, vault) : noteFormModel(fields, vault);
  const said = nodeOf(line, { fields }, isTask ? vault : null, from);
  let existing: Existing | null = null;
  if (said.link !== null && line.onFirst) {
    const { data } = await engine.run<{ nodes: Existing[] }>('query-nodes', { links: [said.link], select: ['id', 'title', 'types', 'version'], include_fields: ['*'], limit: 1 });
    existing = data.nodes[0] ?? null;
    if (existing && wikiType !== null && existing.types.includes(wikiType)) throw new Error(`Remembrancer writes the page “${existing.title}” itself, so its type can’t be changed.`);
  }
  // A link to nothing yet: the node it is for gets made, under that name.
  const title = said.link !== null && line.onFirst ? said.link.slice(said.link.lastIndexOf('/') + 1) : said.title;
  const guesses = guessedLinks(fields, [...(existing?.types ?? []), type], open);
  // A text is shown as its file has it, or changing it would take the links out of it (#1107).
  const texts = formControls(model).filter(({ kind }) => kind === 'text').map(({ field }) => field);
  const values = { ...existing?.fields, ...Object.fromEntries(Object.entries(existing?.written_fields ?? {}).filter(([name]) => texts.includes(name))) };
  const held = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null && value !== ''));
  return {
    label: defined.label, isTask, fields, model, existing, prefix: said.prefix, end: said.blockId === null ? '' : ` ^${said.blockId}`,
    initial: { title, body: said.link !== null && line.onFirst && !existing ? nodeOf({ ...line, first: '' }, { fields }, null, from).text : said.text, values: newTaskValues({ fields }, model, partsIn(new Date(), timeZone), { ...guesses, ...held, ...said.fields }) },
    before: formValuesFrom(model, values),
  };
}

/** Why it was refused, in words that say which field. */
const refusal = (error: unknown): string => (error instanceof ToolError ? refusedValues(error.details) : '') || errorText(error);

/** The form for a line that was given a type with `#`: it makes the node, or gives the type to the one the line links to. */
function Form({ line, type, source, onClose }: { line: TypedLine; type: string; source: Source; onClose: () => void }) {
  const { map } = useVault();
  const [start, setStart] = useState<Start | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  /** Escape, the × and a click outside close it too: what was changed in it is not dropped without asking. */
  const close = (): void => { if (saving) return; if (dirty) setAsking(true); else onClose(); };
  useEffect(() => {
    let live = true;
    readStart(line, type, source, map).then((read) => {
      if (!live) return;
      if (!read.existing?.types.includes(type)) { setStart(read); return; }
      const view = editorOf(source.id);
      if (view) dropTyped(view, line, null);
      say(`“${read.existing.title}” has the type ${read.label} already.`);
      onClose();
    }).catch((error: unknown) => { if (live) { sayTrouble(error); onClose(); } });
    return () => { live = false; };
    // Read once: what is typed in the form is not to be drawn over.
  }, []);

  const make = async (state: TaskFormState, { fields, model, prefix, end }: Start): Promise<string | null> => {
    const title = taskFileName(state.title);
    let made: { node_id: string; title: string; file_path: string; operation_id?: string };
    try {
      made = (await engine.run<typeof made>('create-node', { title, types: [type], fields: fieldsToCreate({ fields }, model, state.values), body: state.body.replace(/^(?:[ \t]*\n)+/, '').trimEnd(), dry_run: false })).data;
    } catch (error) {
      return error instanceof ToolError && TAKEN.test(error.message) ? `There is a node named “${title}” already. Change the title, or cancel and link to that one with [[.` : refusal(error);
    }
    const link = `${prefix}[[${await linkNameOf(made)}]]${end}`, view = editorOf(source.id);
    const placed = view !== null && putLink(view, line, link);
    onClose();
    if (!placed) { wrote(`Created “${made.title}”. The text it came from changed meanwhile, so it was left as it is.`, made.operation_id); return null; }
    // Its text goes back first: taken away with the node, it would be nowhere.
    wrote(`Created “${made.title}”.`, made.operation_id, () => {
      const now = editorOf(source.id);
      if (!now) throw new Error(`“${made.title}” was kept. Open “${source.title}” and undo it there: its text goes back to that node.`);
      const again = putBack(now, line, link);
      if (!again) throw new Error(`“${made.title}” was kept: the link to it is gone from this text, so what it says would be lost.`);
      return again;
    });
    return null;
  };

  const give = async (state: TaskFormState, { fields, model, before, label, isTask }: Start, existing: Existing): Promise<string | null> => {
    const set = changedFields({ fields }, model, before, state.values);
    try {
      const { data } = await engine.run<{ operation_id?: string }>('update-node', { node_id: existing.id, add_types: [type], ...(Object.keys(set).length > 0 ? { set_fields: set } : {}), expected_version: existing.version, dry_run: false });
      const view = editorOf(source.id), task = isTask ? map.vault : null;
      if (view) dropTyped(view, line, task);
      onClose();
      const now = linkLine(line, task), was = linkLine(line, null);
      // A checkbox that went with the type comes back with its undo, where the line is still there.
      wrote(`“${existing.title}” has the type ${label} now.`, data.operation_id, view && now !== was
        ? () => { const editor = editorOf(source.id); return (editor && putBack(editor, { ...line, was }, now)) ?? (() => {}); } : undefined);
      return null;
    } catch (error) { return refusal(error); }
  };

  const save = async (state: TaskFormState): Promise<string | null> => {
    setSaving(true);
    try { return await (start!.existing ? give(state, start!, start!.existing) : make(state, start!)); } finally { setSaving(false); }
  };
  return (
    <Dialog title={!start ? 'New node' : start.existing ? `Give “${start.existing.title}” the type ${start.label}` : `New ${start.label}`} onClose={close} keep={saving}>
      {start ? <div className="wa-node-form"><TaskForm mode="create" model={start.model} initial={start.initial} fieldsOnly={start.existing !== null}
        words={{ title: 'Title', text: 'Text', save: start.existing ? 'Give the type' : start.isTask ? 'Create task' : 'Create node' }}
        search={findFor} onSave={save} onCancel={close} onDirty={setDirty} askDiscard={asking} onDiscard={onClose} onKeep={() => setAsking(false)} /></div> : <Loading />}
    </Dialog>
  );
}

/** What picking a type after `#` opens: for a new type its own form first. */
export function GiveType({ line, source, onClose }: { line: TypedLine; source: Source; onClose: () => void }) {
  const [type, setType] = useState(line.type);
  const [naming, setNaming] = useState(line.type === null);
  const done = !naming && type === null;
  useEffect(() => { if (done) onClose(); }, [done]);
  if (naming) return <TypeForm name={line.typed} onClose={() => setNaming(false)} onSaved={setType} />;
  return type === null ? null : <Form line={line} type={type} source={source} onClose={onClose} />;
}
