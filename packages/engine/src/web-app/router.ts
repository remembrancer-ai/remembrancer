import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { clientIp, markAuthFailure } from '../transport/auth-log.js';
import { createLlmStreamHandler } from '../transport/llm-stream.js';
import { appOriginFor, type WebAppConfig } from './config.js';
import { createCuratorRelay } from './curator-relay.js';
import { withProviderKey } from './model-access.js';
import { sessionCookie, SignInLimiter, WEB_APP_CLIENT_ID, WEB_SESSION_COOKIE, WEB_SESSION_TTL_SECONDS, WebSessions } from './sessions.js';

/** Where the app lives. The built page has this in its asset addresses (packages/web-app/build.mjs). */
export const WEB_APP_PATH = '/app';

/** Every API call carries it. A page on another site can't send it without a preflight, and none is answered. */
export const WEB_APP_HEADER = 'x-remembrancer-app';

/** On a 401 of the app's own, so the page tells "sign in again" from a provider refusing a key. */
export const SIGNED_OUT_HEADER = 'x-remembrancer-signed-out';

export interface WebAppDeps {
  config: WebAppConfig;
  db: Database.Database;
  ownerPassword: string;
  /** The Engine's own MCP handlers, sharing its sessions; they read the caller from `req.auth`. */
  mcp: { post: RequestHandler; get: RequestHandler; delete: RequestHandler };
  attachment?: RequestHandler;
  /** Folder of the built app; found through the package when absent. */
  distDir?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Nothing from another origin runs or loads, and nothing is sent to one. Notes and model
 * replies hold addresses other people wrote, so an image in one must not call home.
 * Styles allow inline because the editor writes its own style elements.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:",
  "media-src 'self' blob:", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

/** The built app's folder, or undefined when it was never built. */
export function builtAppDir(): string | undefined {
  try {
    const dir = join(dirname(createRequire(import.meta.url).resolve('@vault/web-app/package.json')), 'dist');
    return existsSync(join(dir, 'index.html')) ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** The web app: its pages, its sign-in, and the calls it makes. Mounted at WEB_APP_PATH before CORS. */
export function createWebAppRouter(deps: WebAppDeps): Router {
  const { config } = deps;
  const sessions = new WebSessions(deps.db, deps.ownerPassword);
  const limiter = new SignInLimiter();
  const distDir = deps.distDir ?? builtAppDir();
  const router = Router();
  const refusedHosts = new Set<string>();

  router.use((req: Request, res: Response, next: NextFunction) => {
    const origin = appOriginFor(req.headers, config.origins);
    if (!origin) {
      // Said once per name, so an owner who opened it through a tunnel can find out why.
      const host = (req.headers.host ?? '').replace(/[^\w.:[\]-]/g, '?').slice(0, 100);
      if (refusedHosts.size < 20 && !refusedHosts.has(host)) {
        refusedHosts.add(host);
        process.stderr.write(`[vault-engine] web app not offered at "${host}": add its https origin to WEB_APP_ORIGINS to allow it\n`);
      }
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.locals.appOrigin = origin;
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    next();
  });

  const api = Router();
  const smallJson = express.json();
  const largeJson = express.json({ limit: '30mb' });

  /** A call from the app's own page: the browser says it is same-origin, and the app's header is there. */
  const fromApp: RequestHandler = (req, res, next) => {
    const { origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    const foreign = (origin !== undefined && origin !== res.locals.appOrigin) || (site !== undefined && site !== 'same-origin');
    if (foreign || req.headers[WEB_APP_HEADER] === undefined) {
      res.status(403).json({ error: 'This call did not come from the app' });
      return;
    }
    next();
  };

  const signedIn: RequestHandler = (req, res, next) => {
    const token = sessionCookie(req.headers.cookie);
    const { live, renewed } = sessions.check(token);
    if (!live) {
      res.setHeader(SIGNED_OUT_HEADER, '1');
      res.status(401).json({ error: 'Signed out' });
      return;
    }
    if (renewed) setCookie(res, token!);
    req.auth = { token: '', clientId: WEB_APP_CLIENT_ID, scopes: [] };
    next();
  };

  function setCookie(res: Response, token: string, maxAgeSeconds = WEB_SESSION_TTL_SECONDS): void {
    res.cookie(WEB_SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'strict', path: WEB_APP_PATH, maxAge: maxAgeSeconds * 1000,
      secure: String(res.locals.appOrigin).startsWith('https:'),
    });
  }

  api.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  // An <img> can't send the app's header. The cookie is SameSite=Strict, and the answer is an
  // image the asking page can't read across origins.
  if (deps.attachment) api.get('/attachments/:ref', signedIn, deps.attachment);

  api.use(fromApp);

  api.get('/session', (req, res) => {
    const token = sessionCookie(req.headers.cookie);
    const { live, renewed } = sessions.check(token);
    if (!live) { res.json({ signedIn: false }); return; }
    if (renewed) setCookie(res, token!);
    res.json({
      signedIn: true,
      curator: config.curator !== undefined,
      providers: Object.keys(config.providerKeys),
    });
  });

  api.post('/sign-in', smallJson, (req, res) => {
    const wait = limiter.take(clientIp(req));
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      res.status(429).json({ error: `Too many tries. Wait ${wait} seconds.` });
      return;
    }
    const password = (req.body as { password?: unknown } | undefined)?.password;
    if (typeof password !== 'string' || !sessions.passwordMatches(password)) {
      markAuthFailure(res, 'invalid_password');
      res.status(403).json({ error: 'That password is not right.' });
      return;
    }
    setCookie(res, sessions.create());
    process.stderr.write('[vault-engine] web app sign-in\n');
    res.json({ signedIn: true });
  });

  api.post('/sign-out', (req, res) => {
    sessions.end(sessionCookie(req.headers.cookie));
    setCookie(res, '', 0);
    res.json({ signedIn: false });
  });

  api.post('/mcp', signedIn, largeJson, deps.mcp.post);
  api.get('/mcp', signedIn, deps.mcp.get);
  api.delete('/mcp', signedIn, deps.mcp.delete);

  if (config.curator) {
    const relay = createCuratorRelay(config.curator, deps.fetchImpl);
    api.post('/curator', signedIn, largeJson, relay);
    api.delete('/curator', signedIn, relay);
  } else {
    api.all('/curator', signedIn, (_req, res) => {
      res.status(503).json({ error: 'No Curator is set up for the web app. Set WEB_APP_CURATOR_TOKEN on the Engine.' });
    });
  }

  api.post('/model', signedIn, largeJson, createLlmStreamHandler({
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    prepare: (target, headers) => withProviderKey(target, headers, config.providerKeys),
  }));

  api.use((_req, res) => { res.status(404).json({ error: 'Not found' }); });
  router.use('/api', api);

  if (!distDir) {
    router.use((_req, res) => {
      res.status(503).type('text').send('The web app is not built. Run: npm run build -w @vault/web-app\n');
    });
    return router;
  }

  // Asset names hold a hash of their content, so a name never changes what it means.
  router.use('/assets', express.static(join(distDir, 'assets'), { immutable: true, maxAge: '1y', index: false }), (_req, res) => {
    res.status(404).end();
  });
  router.use(express.static(distDir, { index: false, redirect: false, maxAge: 0 }));
  // Every other address is a page of the app; the app reads the address itself.
  router.get('/{*page}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile('index.html', { root: distDir });
  });
  return router;
}
