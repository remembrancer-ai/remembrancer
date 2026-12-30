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

/** A theme's color can be a color or three numbers, and Obsidian changed some of its own from one to the other: inside `rgba()` the whole line is dropped (#1086). */
it('never puts a theme’s color inside rgb()', () => {
  const sheets = ['viz-ui', 'chat-ui'].map((of) => read(`../../${of}/styles.css`)).concat(['boards', 'chat', 'form', 'merge'].map((of) => read(`../../client-core/${of}.css`)), read('../../obsidian-plugin/src/styles.css'), read('../src/styles/app.css'));
  expect(sheets.flatMap((css) => css.match(/rgba?\(\s*var\([^;]*/g) ?? [])).toEqual([]);
});

/** Names in the wiki panel are buttons too, for the keyboard. Drawn as one, with a border and a height, a long name lay over the rows below it (#1086). */
it('draws only the real buttons of the wiki panel as buttons', () => {
  const css = read('../src/styles/app.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const boxed = [...css.matchAll(/([^{}]*\.vp-inspector[^{}]*)\{([^{}]*)\}/g)].filter(([, , rule]) => /border: 1px/.test(rule!)).map(([, selector]) => selector!.trim());
  document.body.innerHTML = '<div class="vp-inspector"><div class="vp-section-body"><button id="more">Show more</button><button id="rebuild" class="vp-row-action">Rebuild…</button><button class="vp-link">A name</button><button class="vp-text-toggle">Show text</button><button class="vp-generation">Dec 9</button><button class="vp-toggle" role="switch"></button></div></div>';
  expect([...document.querySelectorAll('button')].filter((button) => boxed.some((selector) => button.matches(selector))).map((button) => button.id)).toEqual(['more', 'rebuild']);
});
