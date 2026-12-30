import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { VaultEmbed } from '@vault/chat-ui/markdown';
import type { PreviewRef } from '@vault/viz-ui';
import { useTool } from '../lib/data.js';
import { engine } from '../lib/server.js';
import { Icon } from '../ui/icon.js';
import type { FullNote } from './note.js';
import { partOf } from './part.js';

const FILE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|pdf|docx|pptx|xlsx|m4a|mp3|wav|ogg|flac|webm|mp4|mov|mkv|base|canvas|excalidraw)$/i;

/** Whether an embed is of a node, not of a file. */
export const isNode = (name: string): boolean => name !== '' && !FILE.test(name);

/** The files whose text is around this one, outermost first: an embed never shows a node in itself. */
export const Around = createContext<readonly string[]>([]);
/** Deeper than this an embed is a link. */
const DEEPEST = 3;

/** Those shown whole. Kept while the app is open: the editor draws one anew each time it comes into view, and it has to be as high as it was. */
const whole = new Set<string>();

/**
 * A node shown in the text of another (#989). A long one shows its start, and all of it when asked: most embeds are
 * of a meeting's transcript, which would bury the text it is in.
 */
export function EmbeddedNode({ title, part, onOpen, read }: VaultEmbed & { onOpen: (ref: PreviewRef) => void; read: (text: string, path: string) => ReactNode }) {
  const around = useContext(Around), asked = around.length <= DEEPEST;
  // Quiet: else each save of the text it is in would read it again.
  const { data: note, error, loading } = useTool<FullNote>(engine, 'get-node', asked ? { title, include_embeds: false } : null, { quiet: true });
  const key = `${around.join('\n')}\n${title}#${part}`, [all, setAll] = useState(() => whole.has(key)), [long, setLong] = useState(false), body = useRef<HTMLDivElement>(null);
  const heading = part === '' || part.includes('^') ? undefined : part;
  const open = (): void => onOpen({ title, ...(heading === undefined ? {} : { heading }) });
  const text = useMemo(() => (note ? partOf(note.body ?? '', part) : null), [note, part]);
  useLayoutEffect(() => {
    const one = body.current;
    if (!one || typeof ResizeObserver === 'undefined') return undefined;
    const measure = (): void => { if (!all) setLong(one.scrollHeight > one.clientHeight + 1); };
    measure();
    // What is in it grows when a picture or a diagram comes.
    const sizes = new ResizeObserver(measure);
    sizes.observe(one);
    if (one.firstElementChild) sizes.observe(one.firstElementChild);
    return () => sizes.disconnect();
  }, [all, text]);
  const name = <button type="button" className="wl-ref" onClick={open}>{note?.title ?? title}{part && ` › ${part.replace(/^\^/, '').replaceAll('#', ' › ')}`}</button>;
  if (!asked || (note && around.includes(note.file_path))) return <p>{name}</p>;
  if (error !== null && !note) return <p className="wa-embed-problem">“{title}” can’t be shown here: {error}</p>;
  return (
    <section className="wa-embed" aria-label={note?.title ?? title}>
      <header><Icon name="file" size={13} />{name}</header>
      {loading ? <p className="wa-embed-problem">Loading…</p>
        : text === null ? <p className="wa-embed-problem">Nothing in this node is named “{part.replace(/^\^/, '')}”.</p>
          : <div ref={body} className={`wa-embed-in${all ? '' : ' is-cut'}${long && !all ? ' is-long' : ''}`}><Around.Provider value={[...around, note!.file_path]}>{read(text, note!.file_path)}</Around.Provider></div>}
      {(long || all) && <button type="button" className="wa-embed-all" aria-expanded={all} onClick={() => { if (all) whole.delete(key); else whole.add(key); setAll(!all); }}>{all ? 'Show less' : 'Show all'}</button>}
    </section>
  );
}
