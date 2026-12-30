import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { EditorView } from '@codemirror/view';

/** What the parts drawn in the text ask of the page. */
export interface DrawHost {
  /** Opens the node a link names, as written; without `inNewTab` the click now being handled says where. */
  open: (link: string, inNewTab?: boolean) => void;
  /** Whether the editor is being changed from inside React's own work, where nothing can be drawn at once. */
  waits: () => boolean;
  /** Where the node's file is, which paths in it can start from. */
  path: () => string;
}

const roots = new WeakMap<HTMLElement, Root>();

/** Draws a part of the page in the editor's text, or draws it anew. */
export function draw(place: HTMLElement, view: EditorView, host: DrawHost, what: ReactNode): void {
  const root = roots.get(place) ?? createRoot(place);
  roots.set(place, root);
  // At once, so the editor measures what is there and not an empty place.
  if (host.waits()) { root.render(what); setTimeout(() => view.requestMeasure(), 0); } else flushSync(() => root.render(what));
}

export function undraw(place: HTMLElement): void {
  const root = roots.get(place);
  roots.delete(place);
  // Later, never in the middle of an update of React or the editor.
  if (root) queueMicrotask(() => root.unmount());
}
