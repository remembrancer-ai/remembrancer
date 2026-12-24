import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The shared parts are written in Obsidian's names. One the app doesn't define draws nothing: a switch without its track. */
it('defines every name its style sheets use', () => {
  const sheets = [...read('../src/main.tsx').matchAll(/import '(.+\.css)'/g)].map(([, path]) => read(path!.startsWith('.') ? `../src/${path}` : `../../${path!.replace('@vault/', '')}`)).join('\n');
  const code = ['../../viz-ui/src/VizCard.tsx'].map(read).join('\n');
  const defined = new Set([...sheets.matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name));
  const missing = [...sheets.matchAll(/var\((--[\w-]+)\s*\)/g)].map(([, name]) => name!).filter((name) => !defined.has(name) && !code.includes(name));
  expect([...new Set(missing)]).toEqual([]);
});
