import { useCallback, useContext, useMemo, useState } from 'react';
import { VaultCodeProvider, VaultEmbedProvider, VaultLinkProvider, VaultMarkdown, type RenderVaultLink, type VaultEmbeds } from '@vault/chat-ui/markdown';
import { TaskChip, type PreviewRef } from '@vault/viz-ui';
import { API } from '../lib/http.js';
import { Extracted } from './attachment.js';
import { renderCode } from './code-block.js';
import { Around, EmbeddedNode, isNode } from './embed.js';

export const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const OTHER_FILE = /\.(pdf|docx|pptx|xlsx|m4a|mp3|wav|ogg|webm|mp4|mov|heic)$/i;

/** An image of the vault, from the Engine. */
export const imageSrc = (ref: string): string => `${API}/attachments/${encodeURIComponent(ref)}`;

/**
 * Where a Markdown image's file may be, best first. `./` and `../` start at the note's folder; any other path
 * is read from the top of the vault, then from the note's folder. Null for an address outside the vault.
 */
export function imagePaths(src: string, notePath: string): string[] | null {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(src)) return null;
  let written = src.split(/[?#]/)[0]!;
  try { written = decodeURIComponent(written); } catch { /* Written with a bare percent sign. */ }
  const from = (start: string[]): string => {
    const parts = [...start];
    for (const part of written.split('/')) { if (part === '..') parts.pop(); else if (part !== '.' && part !== '') parts.push(part); }
    return parts.join('/');
  };
  const folder = notePath.split('/').slice(0, -1);
  return /^\.\.?\//.test(written) ? [from(folder)] : [...new Set([from([]), from(folder)])];
}

/** What `|200` or `|200x100` at the end of an image's name or description says of its size, as in Obsidian. */
export function sized(label: string): { alt: string; width?: number; height?: number } {
  const [, alt = '', width, height] = /^(?:(.*)\|)?\s*(\d{1,4})(?:x(\d{1,4}))?\s*$/.exec(label) ?? [];
  return width === undefined ? { alt: label.trim() } : { alt: alt.trim(), width: Number(width), ...(height === undefined ? {} : { height: Number(height) }) };
}

function VaultImage({ src, alt: written, notePath }: { src: string; alt: string; notePath: string }) {
  const [tried, setTried] = useState(0);
  const { alt, ...size } = sized(written);
  const paths = imagePaths(src, notePath);
  // The page may load nothing from other sites, so a note can't tell one that it was read.
  if (paths === null) return <a href={src} target="_blank" rel="noreferrer">{alt || src}</a>;
  if (tried >= paths.length) return <span className="wa-dim">{alt || src} (image not found)</span>;
  return <img className="wa-image" src={imageSrc(paths[tried]!)} alt={alt} {...size} loading="lazy" onError={() => setTried(tried + 1)} />;
}

/** The note as it reads: links open notes, images and embedded nodes show, and other files open as the text the Engine read in them. */
export function ReadNote({ text, path, onOpen, onHeading, onTick }: { text: string; path: string; onOpen: (ref: PreviewRef) => void; /** Goes to a heading of this text. Without it a link to one is plain text. */ onHeading?: (heading: string) => void; /** A task's box was pressed. Without it the boxes can't be. */ onTick?: (box: HTMLInputElement) => void }) {
  const [file, setFile] = useState<string | null>(null);
  const render = useCallback<RenderVaultLink>(({ title, label, size, open, element }) => {
    if (IMAGE.test(title)) {
      const { width, height } = sized(size ?? '');
      return <img className="wa-image" src={imageSrc(title)} alt={typeof label === 'string' ? label : title} width={width} height={height} loading="lazy" />;
    }
    if (OTHER_FILE.test(title)) return <button type="button" className="wl-ref" onClick={() => setFile(title)}>{label}</button>;
    return <TaskChip link={title} label={label} onOpen={open} fallback={element} />;
  }, []);
  const around = useContext(Around);
  const embeds = useMemo<VaultEmbeds>(() => ({
    takes: isNode,
    render: (embed) => <EmbeddedNode key={`${embed.title}#${embed.part}`} {...embed} onOpen={onOpen} read={(inside, file) => <ReadNote text={inside} path={file} onOpen={onOpen} onHeading={(heading) => onOpen({ title: embed.title, heading })} />} />,
  }), [onOpen]);
  const at = useMemo(() => (around[around.length - 1] === path ? around : [...around, path]), [around, path]);
  // Drawn anew only for another text: what is read again after every change would else take the focus from a chip.
  const drawn = useMemo(() => (text.trim()
    ? <VaultMarkdown className="vz-md wa-read" text={text} onOpenPreview={onOpen} {...(onHeading ? { onOpenHeading: onHeading } : {})} {...(onTick ? { onTick } : {})} renderImage={(image) => <VaultImage key={image.src} {...image} notePath={path} />} />
    : <p className="wa-quiet">Nothing written yet.</p>), [text, path, onOpen, onHeading, onTick]);
  return (
    <>
      <VaultCodeProvider render={renderCode}><VaultLinkProvider render={render}><VaultEmbedProvider embeds={embeds}><Around.Provider value={at}>{drawn}</Around.Provider></VaultEmbedProvider></VaultLinkProvider></VaultCodeProvider>
      {file !== null && <Extracted name={file} onClose={() => setFile(null)} />}
    </>
  );
}
