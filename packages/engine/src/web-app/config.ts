import { MODEL_PROVIDERS, PROVIDERS, type ModelProvider } from '@vault/settings-registry';

/** What the web app may do on this Engine, read once from the environment at start. */
export interface WebAppConfig {
  /** Origins besides this computer's own that may load the app, e.g. `https://notes.example.com`. */
  origins: readonly string[];
  /** The Curator the app's calls are relayed to; undefined turns its wiki and run pages off. */
  curator?: { url: string; token: string };
  /** Provider keys the model relay adds. They never reach the browser. */
  providerKeys: Partial<Record<ModelProvider, string>>;
}

const DEFAULT_CURATOR_URL = 'http://localhost:3335/mcp';

const isLoopbackName = (name: string): boolean => name === 'localhost' || name === '127.0.0.1' || name === '[::1]';

/** One WEB_APP_ORIGINS entry as an origin, or why it can't be used. */
function readOrigin(entry: string): { origin: string } | { problem: string } {
  let url: URL;
  try {
    url = new URL(entry);
  } catch {
    return { problem: `"${entry}" is not a URL; write it like https://notes.example.com` };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackName(url.hostname))) {
    return { problem: `"${entry}" must use https: the owner password and the vault would cross the network unencrypted` };
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username) {
    return { problem: `"${entry}" must be an origin only, without a path: ${url.origin}` };
  }
  return { origin: url.origin };
}

/**
 * The app's configuration, or null when `WEB_APP=off`. It is on by default and answers only a
 * browser on this computer: every other origin has to be named in `WEB_APP_ORIGINS`. An Engine
 * already published for MCP clients through a tunnel therefore publishes no web app until its
 * owner says so. A bad entry is left out with a warning, never guessed at.
 */
export function webAppConfigFromEnv(env: Record<string, string | undefined>): { config: WebAppConfig | null; warnings: string[] } {
  const warnings: string[] = [];
  const mode = env.WEB_APP?.trim().toLowerCase();
  if (mode === 'off' || mode === 'false' || mode === '0') return { config: null, warnings };

  const origins: string[] = [];
  for (const entry of (env.WEB_APP_ORIGINS ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const read = readOrigin(entry);
    if ('problem' in read) warnings.push(`WEB_APP_ORIGINS: ${read.problem}. Ignored.`);
    else if (!origins.includes(read.origin)) origins.push(read.origin);
  }

  const token = env.WEB_APP_CURATOR_TOKEN?.trim();
  const curatorUrl = env.WEB_APP_CURATOR_URL?.trim() || DEFAULT_CURATOR_URL;
  let curator: WebAppConfig['curator'];
  if (token) {
    if (URL.canParse(curatorUrl)) curator = { url: curatorUrl, token };
    else warnings.push(`WEB_APP_CURATOR_URL: "${curatorUrl}" is not a URL. The web app's Curator pages are off.`);
  }

  const providerKeys: WebAppConfig['providerKeys'] = {};
  for (const provider of MODEL_PROVIDERS) {
    const key = env[PROVIDERS[provider].apiKeyEnv]?.trim();
    if (key) providerKeys[provider] = key;
  }

  return { config: { origins, ...(curator ? { curator } : {}), providerKeys }, warnings };
}

/** Headers a proxy or tunnel adds. Any of them on a loopback Host means the request came from elsewhere. */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'cf-connecting-ip', 'cf-ray'];

/**
 * The origin a request reached the app on, or undefined when the app is not offered there.
 *
 * A loopback Host counts only without proxy headers, so a tunnel that rewrites Host to
 * localhost does not pass for a browser on this computer. Checking Host also stops DNS
 * rebinding: a page on another name that resolves to 127.0.0.1 carries its own name here.
 */
export function appOriginFor(
  headers: Record<string, string | string[] | undefined>,
  origins: readonly string[],
): string | undefined {
  const host = typeof headers.host === 'string' ? headers.host.toLowerCase() : '';
  if (!host) return undefined;
  const listed = origins.find((origin) => new URL(origin).host === host);
  if (listed) return listed;
  const name = host.replace(/:\d+$/, '');
  if (!isLoopbackName(name) || PROXY_HEADERS.some((header) => headers[header] !== undefined)) return undefined;
  return `http://${host}`;
}
