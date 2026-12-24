import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { Glyph } from '../ui/icon.js';

export interface Page {
  /** First part of the address; empty for home. */
  path: string;
  label: string;
  icon: Glyph;
  group: string;
  needsCurator?: boolean;
  view: LazyExoticComponent<ComponentType>;
}

/** Every page of the app, in the sidebar's order. Each is its own bundle, read when first opened. */
export const PAGES: readonly Page[] = [
  { path: '', label: 'Home', icon: 'home', group: 'Workspace', view: lazy(() => import('./home.js')) },
  { path: 'note', label: 'Nodes', icon: 'file', group: 'Workspace', view: lazy(() => import('./note.js')) },
  { path: 'explore', label: 'Explore', icon: 'table', group: 'Workspace', view: lazy(() => import('./explore.js')) },
  { path: 'boards', label: 'Boards', icon: 'boards', group: 'Workspace', view: lazy(() => import('./boards.js')) },
  { path: 'chat', label: 'Chat', icon: 'chat', group: 'Workspace', view: lazy(() => import('./chat.js')) },
  { path: 'wikis', label: 'Wikis', icon: 'book', group: 'Knowledge', needsCurator: true, view: lazy(() => import('./wikis.js')) },
  { path: 'memory', label: 'Memory', icon: 'layers', group: 'Knowledge', view: lazy(() => import('./memory.js')) },
  { path: 'search', label: 'Search', icon: 'search', group: 'Knowledge', view: lazy(() => import('./search.js')) },
  { path: 'schema', label: 'Schema', icon: 'schema', group: 'Structure', view: lazy(() => import('./schema.js')) },
  { path: 'organize', label: 'Organize', icon: 'sparkles', group: 'Structure', view: lazy(() => import('./organize.js')) },
  { path: 'activity', label: 'Activity', icon: 'activity', group: 'System', view: lazy(() => import('./activity.js')) },
  { path: 'usage', label: 'Usage', icon: 'coins', group: 'System', view: lazy(() => import('./usage.js')) },
  { path: 'settings', label: 'Settings', icon: 'sliders', group: 'System', view: lazy(() => import('./settings.js')) },
];
