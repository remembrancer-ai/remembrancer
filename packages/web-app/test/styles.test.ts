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

/** jsdom lays nothing out, so this reads the rule: below that width the page scrolls, and a column that contained the wheel stopped it. */
it('lets a column keep the wheel to itself only where it scrolls by itself', () => {
  const css = read('../src/styles/app.css');
  const phone = css.slice(css.indexOf('@media (max-width: 760px)'));
  const wraps = /@media \(max-width: (\d+)px\) \{ \.wa-split \{ flex-wrap: wrap/.exec(css)![1];
  const contained = css.split('\n').filter((line) => line.includes('overscroll-behavior') && !phone.includes(line));
  expect(contained).toHaveLength(1);
  expect(contained[0]!.startsWith(`@media (min-width: ${Number(wraps) + 1}px) {`)).toBe(true);
});
