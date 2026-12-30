import esbuild from 'esbuild';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import builtins from 'builtin-modules';

const prod = process.argv.includes('--prod');

// Obsidian provides `obsidian`, `electron`, the bundled CodeMirror/Lezer
// packages, and Node builtins at runtime — never bundle them.
const external = [
  'obsidian', 'electron',
  '@codemirror/autocomplete', '@codemirror/collab', '@codemirror/commands',
  '@codemirror/language', '@codemirror/lint', '@codemirror/search',
  '@codemirror/state', '@codemirror/view',
  '@lezer/common', '@lezer/highlight', '@lezer/lr',
  ...builtins, ...builtins.map((m) => `node:${m}`),
];

// Obsidian styles every <button>, <input> and <select> with selectors stronger than one class, so a rule
// of ours such as `.viz-mi` lost to it, and a flat menu entry came out as a raised box (#1017). Every rule
// of ours gets `:root` in front: one class stronger than it is written, and in the same order as before
// beside our others. Imports and keyframes can't stand inside a rule, so they go before it.
const outrankObsidian = {
  name: 'outrank-obsidian',
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
      const first = [];
      const rules = (await readFile(path, 'utf8')).replace(/@import[^;]+;|@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, (rule) => { first.push(rule); return ''; });
      return { contents: `${first.join('\n')}\n:root {\n${rules}\n}`, loader: 'css' };
    });
  },
};

const ctx = await esbuild.context({
  entryPoints: { main: 'src/main.ts', styles: 'src/styles.css' },
  bundle: true,
  format: 'cjs',
  target: 'es2018',
  platform: 'browser',
  external,
  jsx: 'automatic',
  loader: { '.css': 'css' },
  plugins: [outrankObsidian],
  supported: { nesting: false },
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  define: { 'process.env.NODE_ENV': prod ? '"production"' : '"development"' },
  outdir: '.',
  logLevel: 'info',
});

if (prod) {
  await ctx.rebuild();
  await ctx.dispose();
} else {
  await ctx.watch();
  process.stderr.write('[vault-obsidian] esbuild watching…\n');
}
