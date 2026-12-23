import { requestUrl } from 'obsidian';
import { connectEngine as connectOver, type EngineConnection, type HttpPost } from '@vault/client-core';

export {
  bearerHeaders, EngineTransportError, parseMcpBody,
  type EngineConnection, type HttpPost, type HttpResponse, type MetaCallFn,
} from '@vault/client-core';

const CLIENT_INFO = { name: 'vault-obsidian', version: '0.1.0' } as const;

/** Default transport: Obsidian's `requestUrl` — runs in the main process, so it
 *  is CORS-free and buffered (never streams). Statically imported so esbuild emits
 *  `require("obsidian")` (the renderer can't resolve a native `import("obsidian")`);
 *  vitest aliases `obsidian` to a stub and callers there inject `post`, so this
 *  default never runs outside Obsidian. */
const requestUrlPost: HttpPost = async ({ url, method, headers, body }) => {
  const res = await requestUrl({ url, method, headers, body: body || undefined, throw: false });
  return { status: res.status, headers: res.headers ?? {}, text: res.text ?? '' };
};

/**
 * Connect to the engine's /mcp endpoint over Obsidian's `requestUrl` (see
 * `connectEngine` in @vault/client-core). The renderer's own `fetch` stalls on the
 * SDK transport's persistent stream, so a buffered request per message is used.
 * `post` is injectable for tests.
 */
export function connectEngine(engineUrl: string, token: string, post: HttpPost = requestUrlPost): Promise<EngineConnection> {
  return connectOver(engineUrl, token, post, CLIENT_INFO);
}
