import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Schema } from '@vault/query-core';
import {
  canAdd, dayChoices, dayLink, editableFields, formValue, linkedDay, quickControls, readTypesNamed, withTimeOf, type EditableField, type FormControl,
} from '@vault/client-core/fields';
import { calendarZone, enumValuesOf, fieldText, isTask, parseDayKey, priorityTone, todayKey, useDismissOnOutside, type TaskFacts } from '@vault/viz-ui';
import { chips, type ChipMenuAt } from '../lib/chips.js';
import { useTool } from '../lib/data.js';
import { usePlace } from '../lib/router.js';
import { engine, errorText } from '../lib/server.js';
import { openNote } from '../lib/vault.js';
import { useNote } from '../note/note.js';
import { Properties } from '../note/panels.js';
import { Icon, type Glyph } from './icon.js';
import { Dialog, Shown } from './parts.js';

const TONES = ['low', 'normal', 'high', 'urgent', 'other'];
const EDGE = 8;

/** The values a task's field can be set to: the choices its type gives, or without any the values in use. */
function useChoices(type: string | null, field: string | null, named: readonly string[]): { values: string[]; ready: boolean } {
  const schema = useTool<Schema>(engine, 'describe-schema', type && field ? { name: type } : null);
  const given = enumValuesOf(schema.data, field);
  const settled = schema.data !== undefined || schema.error !== null;
  const used = useTool<{ values: Array<{ value: unknown }> }>(engine, 'list-field-values', type && field && settled && !given ? { field_name: field, types: [type] } : null);
  if (field === null) return { values: [], ready: true };
  const all = given ?? [...named, ...(used.data?.values ?? []).map(({ value }) => fieldText(value).trim())];
  // The vault map's order first: open work before finished.
  const place = (value: string): number => { const at = named.indexOf(value); return at < 0 ? named.length : at; };
  return { values: [...new Set(all)].filter(Boolean).sort((a, b) => place(a) - place(b)), ready: settled && (given !== undefined || used.data !== undefined || used.error !== null) };
}

function Item({ icon, checked, one, disabled, opens, onPick, children }: { icon?: Glyph; checked?: boolean; /** One of several, not one that stands alone. */ one?: boolean; disabled?: boolean; opens?: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" role={checked === undefined ? 'menuitem' : one ? 'menuitemradio' : 'menuitemcheckbox'} aria-checked={checked} aria-haspopup={opens ? 'menu' : undefined} disabled={disabled} className="wa-menu-item" onClick={onPick}>
      {icon && <Icon name={icon} />}<span>{children}</span>{checked && <Icon name="check" size={14} />}{opens && <Icon name="right" size={14} />}
    </button>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <div role="group" aria-label={title}><div className="wa-menu-title">{title}</div>{children}</div>;
}

/** Sets the menu's fields, and closes it. */
type SetField = (field: string, value: unknown) => void;

/** One value of several: the one held is checked, and shown even where its type doesn't list it (any more). */
function Choices({ values, now, onPick }: { values: readonly string[]; now: string; onPick: (value: string) => void }) {
  const all = now === '' || values.includes(now) ? values : [...values, now];
  return <>{all.map((value) => <Item key={value} one checked={value === now} onPick={() => onPick(value)}>{value}</Item>)}</>;
}

/** A task: its status and its priority. */
function TaskItems({ seen, set, onReady }: { seen: TaskFacts; set: SetField; onReady: () => void }) {
  const v = chips.vocabulary();
  const named = useMemo(() => [...v.taskActiveStatuses, ...v.taskBlockedStatuses, ...v.taskBacklogStatuses, ...v.taskDoneStatuses, ...v.taskIgnoredStatuses], [v]);
  const status = useChoices(v.taskType, v.taskStatusField, named);
  const priority = useChoices(v.taskType, v.priorityField, []);
  const ready = status.ready && priority.ready;
  useEffect(() => { if (ready) onReady(); }, [ready]);
  if (!ready) return <div className="wa-menu-title">Loading…</div>;
  const section = (title: string, field: string | null, values: string[]) => {
    const now = field === null ? '' : fieldText(seen.fields[field]).trim();
    return field !== null && (values.length > 0 || now !== '') && <Group title={title}><Choices values={values} now={now} onPick={(value) => set(field, value)} /></Group>;
  };
  return <>{section('Status', v.taskStatusField, status.values)}{section('Priority', v.priorityField, [...priority.values].sort((a, b) => TONES.indexOf(priorityTone(a)) - TONES.indexOf(priorityTone(b))))}</>;
}

/** The days a field can be set to, any other day, and none where it may be empty. */
function Days({ control, raw, set }: { control: FormControl & { kind: 'day' }; raw: unknown; set: SetField }) {
  const zone = chips.timeZone();
  const now = control.linked ? linkedDay(raw) : parseDayKey(raw, calendarZone(zone));
  const [day, setDay] = useState(now ?? '');
  const pick = (to: string): void => set(control.field, to === now ? raw : control.linked ? dayLink(to) : withTimeOf(raw, to));
  return (
    <>
      {dayChoices(todayKey(zone)).map((choice) => <Item key={choice.day} one checked={choice.day === now} onPick={() => pick(choice.day)}>{choice.title}</Item>)}
      <form className="wa-menu-day" onSubmit={(event) => { event.preventDefault(); if (/^\d{4}-\d{2}-\d{2}$/.test(day)) pick(day); }}>
        <input className="wa-input" type="date" aria-label={control.label} value={day} onChange={(event) => setDay(event.target.value)} /><button type="submit" className="wa-btn is-outline" disabled={day === ''}>Set</button>
      </form>
      {!control.required && fieldText(raw) !== '' && <Item icon="close" onPick={() => set(control.field, null)}>Clear</Item>}
    </>
  );
}

/** The second menu, for one field. */
function FieldItems({ control, raw, set }: { control: FormControl; raw: unknown; set: SetField }) {
  if (control.kind === 'day') return <Days control={control} raw={raw} set={set} />;
  if (control.kind === 'choice') {
    const now = String(formValue(control, raw));
    return <><Choices values={control.options} now={now} onPick={(value) => set(control.field, value)} />{!control.required && now !== '' && <Item icon="close" onPick={() => set(control.field, null)}>Clear</Item>}</>;
  }
  if (control.kind !== 'choices') return null;
  const held = formValue(control, raw) as string[];
  return (
    <>{[...control.options, ...held.filter((value) => !control.options.includes(value))].map((value) => {
      const on = held.includes(value);
      const next = on ? held.filter((item) => item !== value) : [...held, value];
      // The Engine refuses none where its type requires one, and choices that can't stand together.
      return <Item key={value} checked={on} disabled={on ? control.required && next.length === 0 : !canAdd(control, held, value)} onPick={() => set(control.field, next.length === 0 ? null : next)}>{value}</Item>;
    })}</>
  );
}

interface NodeRead { seen: TaskFacts; fields: EditableField[] }

/** What the node holds now, and which of it may be changed here: nothing on a page the Engine writes. */
async function readNode(id: string): Promise<NodeRead> {
  const { data } = await engine.run<{ nodes: Array<{ types: string[]; fields?: Record<string, unknown> }> }>('query-nodes', { node_ids: [id], select: ['id', 'types'], include_fields: ['*'], limit: 1 });
  const node = data.nodes[0];
  if (!node) throw new Error('This node is not there any more.');
  const types = new Map((await readTypesNamed(engine.call, node.types)).map((type) => [type.name, type]));
  return { seen: { types: node.types, fields: node.fields ?? {} }, fields: editableFields(node.types, { types, ...chips.fixed() }) ?? [] };
}

/** A node of any other type: the fields a click or two can change, and the way to all of them. */
function NodeItems({ id, set, sub, onSub, onEdit, onReady }: {
  id: string; set: (field: string, value: unknown, seen: TaskFacts) => void; sub: FormControl | null; onSub: (control: FormControl | null) => void; onEdit: () => void; onReady: () => void;
}) {
  const [read, setRead] = useState<NodeRead | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    readNode(id).catch((error: unknown) => ({ error: errorText(error) })).then((done) => { if (live) setRead(done); });
    return () => { live = false; };
  }, [id]);
  useEffect(() => { if (read) onReady(); }, [read]);
  if (!read) return <div className="wa-menu-title">Loading…</div>;
  if ('error' in read) return <div className="wa-menu-title">{read.error}</div>;
  const { seen, fields } = read;
  if (fields.length === 0) return null;
  const change: SetField = (field, value) => set(field, value, seen);
  if (sub) return <><Item icon="left" onPick={() => onSub(null)}>{sub.label}</Item><FieldItems control={sub} raw={seen.fields[sub.field]} set={change} /></>;
  const vocabulary = chips.vocabulary();
  const statuses = [vocabulary.projectStatusField, vocabulary.taskStatusField];
  const controls = quickControls({ fields, values: seen.fields, vocabulary });
  const status = controls.find((control) => control.kind === 'choice' && statuses.includes(control.field));
  const others = controls.filter((control) => control !== status);
  return (
    <>
      {status && <Group title={status.label}><Choices values={status.kind === 'choice' ? status.options : []} now={String(formValue(status, seen.fields[status.field]))} onPick={(value) => change(status.field, value)} /></Group>}
      <div role="group" aria-label="Fields">
        {others.map((control) => {
          if (control.kind !== 'yesno') return <Item key={control.field} opens onPick={() => onSub(control)}>{control.label}</Item>;
          const on = formValue(control, seen.fields[control.field]) === 'yes';
          return <Item key={control.field} checked={on} onPick={() => change(control.field, !on)}>{control.label}</Item>;
        })}
        <Item icon="pencil" onPick={onEdit}>Edit fields…</Item>
      </div>
    </>
  );
}

function Open({ at, onEdit }: { at: ChipMenuAt; onEdit: () => void }) {
  const [ready, setReady] = useState(false);
  const [sub, setSub] = useState<FormControl | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState({ left: at.x, top: at.y });
  const from = useRef(document.activeElement);
  const close = (): void => chips.closeMenu();
  const back = (): void => {
    close();
    if (from.current instanceof HTMLElement) from.current.focus({ preventScroll: true });
  };
  useDismissOnOutside(ref, true, close);
  // Inside the window, whichever edge the chip is at.
  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    const fit = (start: number, size: number, room: number): number => Math.max(EDGE, Math.min(start, room - size - EDGE));
    setSpot({ left: fit(at.x, box.width, window.innerWidth), top: fit(at.y, box.height, window.innerHeight) });
  }, [at, ready, sub]);
  useEffect(() => { (ref.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? ref.current?.querySelector('button') ?? ref.current)?.focus({ preventScroll: true }); }, [ready, sub]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      // Not the dialog the chip may be in, too.
      event.preventDefault();
      event.stopPropagation();
      if (sub) setSub(null); else back();
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    const items = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    items[(items.indexOf(document.activeElement as HTMLButtonElement) + step + items.length) % items.length]?.focus();
  };
  const set = (field: string, value: unknown, seen: TaskFacts): void => {
    back();
    void chips.change(at.id, { [field]: value }, seen);
  };
  const go = (newTab: boolean) => (): void => { close(); openNote({ nodeId: at.id }, { newTab }); };
  const onReady = (): void => setReady(true);
  return (
    <div className="wa-pop wa-chip-menu" role="menu" aria-label={at.title} aria-busy={!ready} tabIndex={-1} ref={ref} style={spot} onKeyDown={onKeyDown}>
      {isTask(at.seen, chips.vocabulary())
        ? <TaskItems seen={at.seen} set={(field, value) => set(field, value, at.seen)} onReady={onReady} />
        : <NodeItems id={at.id} set={set} sub={sub} onSub={setSub} onEdit={() => { close(); onEdit(); }} onReady={onReady} />}
      {ready && !sub && <><Item icon="file" onPick={go(false)}>Open node</Item><Item icon="plus" onPick={go(true)}>Open in new tab</Item></>}
    </div>
  );
}

/** Every field of a node, edited in place as on its own page. */
export function EditFields({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const read = useNote({ node_id: id });
  return (
    <Dialog title={title} onClose={onClose}>
      <Shown read={read}>{(note) => <Properties note={note} reload={read.reload} onOpen={(ref) => { onClose(); openNote(ref); }} />}</Shown>
    </Dialog>
  );
}

const HOLD_MS = 500;
/** How far a finger may move and still be holding. */
const HOLD_PX = 10;

/** Holding a finger on a chip opens its menu, as a right-click does. Safari on a phone makes no such event itself. */
function useHold(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let start = { x: 0, y: 0 };
    let held = false;
    const stop = (): void => { clearTimeout(timer); timer = undefined; };
    const down = (event: PointerEvent): void => {
      stop();
      held = false;
      const on = event.target instanceof Element ? event.target : null;
      if (event.pointerType !== 'touch' || !on?.closest('.vz-chip, .vz-note-chip')) return;
      start = { x: event.clientX, y: event.clientY };
      timer = setTimeout(() => {
        held = true;
        on.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: start.x, clientY: start.y }));
      }, HOLD_MS);
    };
    const move = (event: PointerEvent): void => { if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > HOLD_PX) stop(); };
    // Lifting the finger is no tap on the chip.
    const click = (event: MouseEvent): void => { if (held) { held = false; event.preventDefault(); event.stopPropagation(); } };
    const own = (event: MouseEvent): void => { if (event.isTrusted) stop(); };
    const all = [['pointerdown', down], ['pointermove', move], ['pointerup', stop], ['pointercancel', stop], ['click', click], ['contextmenu', own]] as const;
    for (const [name, listener] of all) document.addEventListener(name, listener as EventListener, true);
    return () => { stop(); for (const [name, listener] of all) document.removeEventListener(name, listener as EventListener, true); };
  }, []);
}

/** The menu of the chip that was right-clicked, held, or whose button was pressed. One for the whole app. */
export function ChipMenu() {
  const at = useSyncExternalStore(chips.subscribe, chips.menu);
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
  const { path, query } = usePlace();
  const here = `${path}?${query.toString()}`;
  useEffect(() => () => { chips.closeMenu(); setEditing(null); }, [here]);
  useHold();
  // Over an open dialog nothing outside it can be used, so the menu of a chip in one is in it too.
  const dialog = at && [...document.querySelectorAll('dialog[open]')].at(-1);
  const menu = at && <Open key={`${at.id}@${at.x},${at.y}`} at={at} onEdit={() => setEditing({ id: at.id, title: at.title })} />;
  return <>{dialog ? createPortal(menu, dialog) : menu}{editing && <EditFields key={editing.id} {...editing} onClose={() => setEditing(null)} />}</>;
}
