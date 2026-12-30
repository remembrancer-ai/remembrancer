// Draws every sidebar panel of both apps with made-up names that break a layout, takes a picture of each, and
// says where text runs out of its box, lies over other text, or makes a panel wider than it is.
//
//   npm run draw:panels -- [--out DIR] [--app obsidian|web-app] [--panel NAME] [--width 230,300] [--theme FILE.css]…
//
// Needs a build (`npm run build`), Chromium (or CHROMIUM=/path) and, for the plugin's panels, Obsidian's own style sheet:
// it is read from the app installed here, or from --obsidian app.css. That file is Obsidian's, so it is never copied
// into the repository. --theme adds a theme of a vault, and can be given more than once. Nothing leaves this computer.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const { values: options } = parseArgs({ options: {
  out: { type: 'string', default: join(tmpdir(), 'remembrancer-panels') }, app: { type: 'string' }, panel: { type: 'string' }, width: { type: 'string' },
  theme: { type: 'string', multiple: true, default: [] }, obsidian: { type: 'string' },
} });
const out = resolve(options.out);
mkdirSync(out, { recursive: true });

/** One file out of Obsidian's package: a header that says where each file is, then the files. */
function fromAsar(asar, name) {
  const file = openSync(asar, 'r');
  const read = (size, at) => { const bytes = Buffer.alloc(size); readSync(file, bytes, 0, size, at); return bytes; };
  const head = read(16, 0);
  const entry = JSON.parse(read(head.readUInt32LE(12), 16).toString()).files[name];
  return read(entry.size, 8 + head.readUInt32LE(4) + Number(entry.offset)).toString();
}
function obsidianCss() {
  if (options.obsidian) return readFileSync(options.obsidian, 'utf8');
  const folders = [join(homedir(), '.config/obsidian'), join(homedir(), 'Library/Application Support/obsidian')];
  const found = folders.flatMap((folder) => (existsSync(folder) ? readdirSync(folder).filter((name) => /^obsidian-.*\.asar$/.test(name)).map((name) => join(folder, name)) : []))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const asar = found.at(-1) ?? ['/usr/lib/obsidian/obsidian.asar', '/Applications/Obsidian.app/Contents/Resources/obsidian.asar'].find((path) => existsSync(path));
  return asar ? fromAsar(asar, 'app.css') : null;
}

let found = 0;
const work = mkdtempSync(join(tmpdir(), 'panels-'));
const APPS = {
  obsidian: { widths: [200, 290, 420], panels: ['related-project', 'related-task', 'related-short', 'wiki-page', 'wiki-home', 'wiki-dossier', 'wiki-source', 'chat'] },
  'web-app': { widths: [300, 340], panels: ['rail-project', 'rail-wiki-page', 'rail-wiki-home', 'rail-dossier', 'rail-source', 'preview-project', 'preview-task'] },
};
const apps = Object.keys(APPS).filter((app) => !options.app || app === options.app);
const css = apps.includes('obsidian') ? obsidianCss() : null;
if (apps.includes('obsidian') && css === null) { console.error('Obsidian is not installed here: give its style sheet with --obsidian, or draw only the web app with --app web-app.'); process.exit(2); }

await esbuild.build({
  entryPoints: apps.map((app) => join(here, `${app}.tsx`)), outdir: work, bundle: true, format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'error',
  loader: { '.svg': 'dataurl', '.woff2': 'dataurl' }, alias: { obsidian: join(root, 'packages/obsidian-plugin/test/__stubs__/obsidian.ts'), vitest: join(here, 'no-tests.ts'), 'elkjs/lib/elk.bundled.js': join(root, 'packages/web-app/src/lib/no-elk.ts') },
  nodePaths: [join(root, 'node_modules'), join(root, 'packages/web-app/node_modules'), join(root, 'packages/obsidian-plugin/node_modules')],
});
const looks = { default: null };
for (const theme of options.theme) looks[basename(dirname(resolve(theme))).replace(/\W+/g, '-').toLowerCase()] = readFileSync(theme, 'utf8');
if (css !== null) {
  const plugin = readFileSync(join(root, 'packages/obsidian-plugin/styles.css'), 'utf8');
  // A name nobody defines draws nothing, and the web app may define what Obsidian doesn't.
  const defined = new Set([...`${css}${plugin}`.matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name));
  const missing = [...new Set([...plugin.matchAll(/var\((--[\w-]+)\s*\)/g)].map(([, name]) => name).filter((name) => !defined.has(name)))];
  if (missing.length > 0) { found += missing.length; console.log(`FAULT names the plugin's styles use and Obsidian doesn't define: ${missing.join(', ')}`); }
  // As Obsidian loads them: its own, the plugin's, then the theme.
  for (const [look, theme] of Object.entries(looks)) writeFileSync(join(work, `obsidian-${look}.html`), `<!doctype html><meta charset="utf-8"><style>${css}</style><style>${plugin}</style><style>${theme ?? ''}</style><body><script type="module" src="obsidian.js"></script>`);
}
writeFileSync(join(work, 'web-app-default.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="web-app.css"><body><script type="module" src="web-app.js"></script>');

/** Runs in the page: opens what is folded, then compares where text is drawn with the boxes around it. */
function faultsInPage() {
  const panel = document.getElementById('panel').querySelector(':scope > .is-side') ?? document.getElementById('panel');
  const texts = [];
  const seen = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
  const short = (text) => { const one = text.replace(/\s+/g, ' ').trim(); return one.length > 40 ? `${one.slice(0, 40)}…` : one; };
  const faults = new Set();
  const edge = panel.getBoundingClientRect();
  while (seen.nextNode()) {
    const node = seen.currentNode;
    const parent = node.parentElement;
    if (!node.data.trim() || parent.closest('svg, style, select, textarea') || !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    let rects = [...range.getClientRects()].filter((rect) => rect.width > 0.5).map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
    if (rects.length > 3 && node.data.trim().length < rects.length * 4) faults.add(`squeezed to ${rects.length} lines: ${short(node.data)}`);
    for (let box = parent; box && box !== panel.parentElement; box = box.parentElement) {
      const style = getComputedStyle(box);
      const around = box.getBoundingClientRect();
      if (style.display !== 'contents' && style.display !== 'inline') {
        const drawn = ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style[`border${side}Width`]) > 0 && !/, 0\)$|^transparent$/.test(style[`border${side}Color`])) || !/, 0\)$|^transparent$/.test(style.backgroundColor);
        // What is cut off with a mark, or can be scrolled to, is no fault.
        if (/auto|scroll/.test(style.overflowX) || /auto|scroll/.test(style.overflowY) || style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none') {
          if (box !== panel) rects = rects.map((rect) => ({ left: Math.max(rect.left, around.left), right: Math.min(rect.right, around.right), top: Math.max(rect.top, around.top), bottom: Math.min(rect.bottom, around.bottom) })).filter((rect) => rect.right > rect.left && rect.bottom > rect.top);
          // Code and tables scroll sideways; nothing else in a panel should have to.
          if (box.scrollWidth > box.clientWidth + 1 && /auto|scroll/.test(style.overflowX) && !box.matches('pre, table')) faults.add(`has to be scrolled sideways (${box.className}): ${short(node.data)}`);
        } else if (style.overflowX === 'hidden' && rects.some((rect) => rect.right > around.right + 1)) {
          faults.add(`cut off without a mark: ${short(node.data)}`);
          rects = rects.map((rect) => ({ ...rect, right: Math.min(rect.right, around.right) })).filter((rect) => rect.right > rect.left);
        } else if (drawn || box.tagName === 'BUTTON') {
          // The room above and below letters is not drawn: a line may reach a little over its box.
          if (rects.some((rect) => rect.left < around.left - 1 || rect.right > around.right + 1 || rect.top < around.top - 4 || rect.bottom > around.bottom + 4)) faults.add(`out of its box (${box.tagName.toLowerCase()}${box.className ? `.${String(box.className).split(' ').join('.')}` : ''}): ${short(node.data)}`);
        }
      }
    }
    if (rects.some((rect) => rect.right > edge.right + 1 || rect.left < edge.left - 1)) faults.add(`out of the panel: ${short(node.data)}`);
    for (const rect of rects) { const room = (rect.bottom - rect.top) * 0.22; texts.push({ node, left: rect.left + 1, right: rect.right - 1, top: rect.top + room, bottom: rect.bottom - room }); }
  }
  texts.sort((a, b) => a.top - b.top);
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length && texts[j].top < texts[i].bottom; j++) {
    const [a, b] = [texts[i], texts[j]];
    if (a.node !== b.node && a.left < b.right && b.left < a.right) faults.add(`over other text: ${short(a.node.data)} / ${short(b.node.data)}`);
  }
  if (panel.scrollWidth > panel.clientWidth + 1) faults.add(`wider than the panel by ${panel.scrollWidth - panel.clientWidth}`);
  return { faults: [...faults], height: Math.ceil(Math.max(panel.scrollHeight, edge.height)) };
}
/** Runs in the page: waits until nothing more is read or drawn, opening each fold that comes. */
async function settleInPage() {
  let last = Date.now();
  const watch = new MutationObserver(() => { last = Date.now(); });
  watch.observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
  const end = Date.now() + 8000;
  let texts = 0;
  while (Date.now() - last < 300 && Date.now() < end) {
    for (const fold of document.querySelectorAll('#panel details:not([open])')) fold.open = true;
    // The text of the first two sources: one node, one memory.
    if (texts < 2) for (const button of document.querySelectorAll('#panel .vp-text-toggle[aria-expanded="false"]')) if (texts < 2) { texts++; button.click(); }
    await new Promise((done) => setTimeout(done, 50));
  }
  watch.disconnect();
}

const profile = join(work, 'profile');
const browser = spawn(process.env.CHROMIUM ?? 'chromium', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', '--allow-file-access-from-files', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
// Stopped half way, by a key or a closed pipe, the browser goes too.
process.on('exit', () => { browser.kill(); rmSync(work, { recursive: true, force: true, maxRetries: 5 }); });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));
try {
  const address = await new Promise((done, failed) => {
    let said = '';
    browser.on('error', failed);
    browser.on('exit', () => failed(Error(`Chromium did not start: ${said}`)));
    browser.stderr.on('data', (data) => { said += data; const [, url] = /DevTools listening on (\S+)/.exec(said) ?? []; if (url) done(url); });
  });
  const socket = new WebSocket(address);
  await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { const { done, failed } = waiting.get(message.id); waiting.delete(message.id); if (message.error) failed(Error(message.error.message)); else done(message.result); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  };
  const send = (method, params = {}, sessionId) => new Promise((done, failed) => { waiting.set(++id, { done, failed }); socket.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  const run = async (source) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: source, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  for (const app of apps) for (const look of app === 'obsidian' ? Object.keys(looks) : ['default']) for (const theme of ['light', 'dark']) for (const width of options.width?.split(',').map(Number) ?? APPS[app].widths) for (const panel of APPS[app].panels.filter((name) => !options.panel || name.startsWith(options.panel))) {
    errors.length = 0;
    const metrics = (height) => send('Emulation.setDeviceMetricsOverride', { width: 1200, height, deviceScaleFactor: 2, mobile: false }, sessionId);
    await metrics(900);
    await send('Page.navigate', { url: `${pathToFileURL(join(work, `${app}-${look}.html`))}?panel=${panel}&theme=${theme}&width=${width}` }, sessionId);
    await run(`new Promise((done) => { const look = () => document.querySelector('#panel > *') ? done() : setTimeout(look, 20); setTimeout(done, 5000); look(); })`);
    await run(`(${settleInPage})()`);
    let shown = await run(`(${faultsInPage})()`);
    if (shown.height > 900) { await metrics(Math.min(shown.height, 8000)); shown = await run(`(${faultsInPage})()`); }
    const box = await run(`(() => { const { x, y, width, height } = document.getElementById('panel').querySelector(':scope > .is-side')?.getBoundingClientRect() ?? document.getElementById('panel').getBoundingClientRect(); return { x, y, width, height }; })()`);
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...box, scale: 1 } }, sessionId);
    const name = [app, look, theme, width, panel].join('-');
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'));
    const faults = [...errors.map((error) => `error: ${error.split('\n')[0]}`), ...shown.faults];
    found += faults.length;
    console.log(`${faults.length === 0 ? 'ok   ' : 'FAULT'} ${name}${faults.map((fault) => `\n      ${fault}`).join('')}`);
  }
  socket.close();
} finally {
  const gone = new Promise((done) => browser.once('exit', done));
  if (browser.exitCode === null && browser.kill()) await gone;
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(`\n${found === 0 ? 'No faults found.' : `${found} faults.`} Pictures: ${out}`);
process.exitCode = found === 0 ? 0 : 1;
