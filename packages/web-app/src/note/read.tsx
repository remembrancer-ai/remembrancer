import { useState } from 'react';
import { VaultLinkProvider, VaultMarkdown, type RenderVaultLink } from '@vault/chat-ui/markdown';
import type { PreviewRef } from '@vault/viz-ui';
import { API } from '../lib/http.js';
import { Extracted } from './attachment.js';

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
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

function VaultImage({ src, alt, notePath }: { src: string; alt: string; notePath: string }) {
  const [tried, setTried] = useState(0);
  const paths = imagePaths(src, notePath);
  // The page may load nothing from other sites, so a note can't tell one that it was read.
  if (paths === null) return <a href={src} target="_blank" rel="noreferrer">{alt || src}</a>;
  if (tried >= paths.length) return <span className="wa-dim">{alt || src} (image not found)</span>;
  return <img className="wa-image" src={imageSrc(paths[tried]!)} alt={alt} loading="lazy" onError={() => setTried(tried + 1)} />;
}

/** The note as it reads: links open notes, images show, and other files open as the text the Engine read in them. */
export function ReadNote({ text, path, onOpen }: { text: string; path: string; onOpen: (ref: PreviewRef) => void }) {
  const [file, setFile] = useState<string | null>(null);
  const render: RenderVaultLink = ({ title, label, element }) => {
    if (IMAGE.test(title)) return <img className="wa-image" src={imageSrc(title)} alt={typeof label === 'string' ? label : title} loading="lazy" />;
    if (OTHER_FILE.test(title)) return <button type="button" className="wl-ref" onClick={() => setFile(title)}>{label}</button>;
    return element;
  };
  return (
    <>
      <VaultLinkProvider render={render}>
        {text.trim() ? <VaultMarkdown className="vz-md wa-read" text={text} onOpenPreview={onOpen} renderImage={(image) => <VaultImage key={image.src} {...image} notePath={path} />} /> : <p className="wa-quiet">Nothing written yet.</p>}
      </VaultLinkProvider>
      {file !== null && <Extracted name={file} onClose={() => setFile(null)} />}
    </>
  );
}
