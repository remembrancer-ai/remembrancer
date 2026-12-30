// Builds the web app into dist/, which the Engine serves at /app (packages/engine/src/web-app/).
// `base` has to match WEB_APP_PATH there: it is written into every asset address.
import { build } from 'vite';
import { fileURLToPath } from 'node:url';

const watch = process.argv.includes('--watch');

await build({
  configFile: false,
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/app/',
  esbuild: { jsx: 'automatic' },
  logLevel: watch ? 'info' : 'warn',
  // One layout of Mermaid's diagrams that has to be asked for by name. Its license (EPL or GPL) isn't one to ship under ours.
  resolve: { alias: { 'elkjs/lib/elk.bundled.js': fileURLToPath(new URL('./src/lib/no-elk.ts', import.meta.url)) } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    minify: !watch,
    sourcemap: watch ? 'inline' : false,
    // The Engine's content security policy refuses inline scripts and data: scripts.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 900,
    ...(watch ? { watch: {} } : {}),
  },
});
if (!watch) console.log('[web-app] built dist/index.html');
