import type { Request, Response } from 'express';

/** Request and response headers the MCP Streamable HTTP exchange needs; nothing else is passed on. */
const REQUEST_HEADERS = ['content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version'];
const RESPONSE_HEADERS = ['content-type', 'mcp-session-id', 'mcp-protocol-version'];

/**
 * Passes the app's MCP messages to the Curator with the Engine's token for it, and the answer
 * back as it arrives. A transport, like the model relay: the Engine reads and decides nothing,
 * and imports nothing of the Curator's. It is here so the app is one origin with one sign-in.
 */
export function createCuratorRelay(
  curator: { url: string; token: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    const headers: Record<string, string> = { authorization: `Bearer ${curator.token}` };
    for (const name of REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let upstream: globalThis.Response;
    try {
      upstream = await fetchImpl(curator.url, {
        method: req.method,
        headers,
        ...(req.method === 'POST' ? { body: JSON.stringify(req.body) } : {}),
        redirect: 'error',
        signal: controller.signal,
      });
    } catch {
      if (!res.headersSent) res.status(502).json({ error: "The Curator can't be reached. Check that its service is running." });
      return;
    }
    // The Curator refusing the Engine's token is a setup fault, not the browser's sign-in ending.
    if (upstream.status === 401 || upstream.status === 403) {
      await upstream.body?.cancel().catch(() => {});
      res.status(502).json({ error: 'The Curator refused the web app\'s token. Check WEB_APP_CURATOR_TOKEN and its scopes.' });
      return;
    }
    res.status(upstream.status);
    for (const name of RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader('Cache-Control', 'no-store');
    if (!upstream.body) { res.end(); return; }
    try {
      for await (const chunk of upstream.body) res.write(Buffer.from(chunk as Uint8Array));
    } catch {
      // The browser left or the Curator stopped mid-answer: end what was sent.
    }
    res.end();
  };
}
