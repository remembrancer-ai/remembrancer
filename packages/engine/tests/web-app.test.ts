import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { Express } from 'express';
import { createHttpApp } from '../src/transport/http.js';
import { createServer } from '../src/mcp/server.js';
import { createTestDb } from './helpers/db.js';
import { createAuthSchema } from '../src/auth/schema.js';
import { revokeSignIns } from '../src/auth/revoke-sign-ins.js';
import { appOriginFor, webAppConfigFromEnv, type WebAppConfig } from '../src/web-app/config.js';
import { withProviderKey } from '../src/web-app/model-access.js';
import { sessionCookie, SignInLimiter, WEB_SESSION_TTL_SECONDS, WebSessions } from '../src/web-app/sessions.js';

const PASSWORD = 'a-long-test-password-for-the-owner';
const LOCAL = 'localhost:3334';
const PUBLIC = 'https://notes.example.test';
const APP = { 'x-remembrancer-app': '1' };
const INITIALIZE = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
};

let dir: string;
let db: Database.Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'web-app-test-'));
  db = createTestDb();
  createAuthSchema(db);
  mkdirSync(join(dir, 'dist', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'dist', 'index.html'), '<!DOCTYPE html><title>app</title>');
  writeFileSync(join(dir, 'dist', 'assets', 'a-123.js'), 'export {}');
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function app(config: Partial<WebAppConfig> | null = {}): Express {
  return createHttpApp(
    (options) => createServer(db, options),
    { db, ownerPassword: PASSWORD, issuerUrl: new URL('http://localhost:3334') },
    { vaultPath: dir, dir: 'attachments' },
    { webApp: config && { origins: [], providerKeys: {}, ...config }, webAppDist: join(dir, 'dist') },
  );
}

async function signIn(target: Express, host = LOCAL): Promise<string> {
  const reply = await request(target).post('/app/api/sign-in').set('Host', host).set(APP).send({ password: PASSWORD });
  expect(reply.status).toBe(200);
  return (reply.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
}

describe('where the web app is offered', () => {
  it('answers a browser on this computer and no other name', async () => {
    const target = app();
    expect((await request(target).get('/app/').set('Host', LOCAL)).status).toBe(200);
    expect((await request(target).get('/app/').set('Host', '127.0.0.1:3334')).status).toBe(200);
    // An Engine published for MCP clients does not publish the app with it.
    expect((await request(target).get('/app/').set('Host', 'vault.example.test')).status).toBe(404);
    expect((await request(target).post('/app/api/sign-in').set('Host', 'vault.example.test').set(APP).send({ password: PASSWORD })).status).toBe(404);
  });

  it('does not take a tunnel that rewrites Host for this computer', async () => {
    for (const header of ['X-Forwarded-For', 'CF-Connecting-IP', 'X-Forwarded-Host', 'Forwarded']) {
      expect((await request(app()).get('/app/').set('Host', LOCAL).set(header, '203.0.113.9')).status).toBe(404);
    }
  });

  it('answers a listed origin, with a Secure cookie', async () => {
    const target = app({ origins: [PUBLIC] });
    expect((await request(target).get('/app/').set('Host', 'notes.example.test').set('X-Forwarded-For', '203.0.113.9')).status).toBe(200);
    const reply = await request(target).post('/app/api/sign-in').set('Host', 'notes.example.test').set('Origin', PUBLIC).set(APP).send({ password: PASSWORD });
    expect(reply.status).toBe(200);
    const cookie = (reply.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/Path=\/app/);
  });

  it('serves nothing at /app when it is off', async () => {
    expect((await request(app(null)).get('/app/').set('Host', LOCAL)).status).toBe(404);
  });

  it('reads the environment: off, bad origins left out, Curator only with a token', () => {
    expect(webAppConfigFromEnv({ WEB_APP: 'off' }).config).toBeNull();
    const read = webAppConfigFromEnv({
      WEB_APP_ORIGINS: 'https://notes.example.test, http://nas.example.test, https://a.example.test/path, nonsense',
      WEB_APP_CURATOR_URL: 'http://localhost:4000/mcp', ANTHROPIC_API_KEY: ' key ', OPENAI_API_KEY: '',
    });
    expect(read.config).toEqual({ origins: [PUBLIC], providerKeys: { anthropic: 'key' } });
    expect(read.warnings).toHaveLength(3);
    expect(webAppConfigFromEnv({ WEB_APP_CURATOR_TOKEN: 't' }).config?.curator).toEqual({ url: 'http://localhost:3335/mcp', token: 't' });
  });

  it('matches a listed origin with its port', () => {
    expect(appOriginFor({ host: 'notes.example.test:8443' }, [PUBLIC])).toBeUndefined();
    expect(appOriginFor({ host: 'notes.example.test:8443' }, [`${PUBLIC}:8443`])).toBe(`${PUBLIC}:8443`);
    expect(appOriginFor({}, [PUBLIC])).toBeUndefined();
  });
});

describe('pages', () => {
  it('serves the app at every address of its own, and hashed assets for good', async () => {
    const target = app();
    for (const path of ['/app', '/app/', '/app/note/abc', '/app/wikis/Some%20Topic']) {
      const page = await request(target).get(path).set('Host', LOCAL);
      expect(page.status).toBe(200);
      expect(page.text).toContain('<title>app</title>');
      expect(page.headers['cache-control']).toBe('no-cache');
      expect(page.headers['content-security-policy']).toContain("script-src 'self'");
      expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    }
    const asset = await request(target).get('/app/assets/a-123.js').set('Host', LOCAL);
    expect(asset.headers['cache-control']).toContain('immutable');
    expect((await request(target).get('/app/assets/gone.js').set('Host', LOCAL)).status).toBe(404);
  });

  it('sends no CORS headers and answers no preflight', async () => {
    const target = app();
    const page = await request(target).get('/app/').set('Host', LOCAL).set('Origin', 'https://other.example.test');
    expect(page.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = await request(target).options('/app/api/mcp').set('Host', LOCAL).set('Origin', 'http://localhost:9999')
      .set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    expect(preflight.headers['access-control-allow-headers']).toBeUndefined();
  });
});

describe('sign-in', () => {
  it('opens the Engine\'s full tool surface to a signed-in browser', async () => {
    const target = app();
    const cookie = await signIn(target);
    const session = await request(target).get('/app/api/session').set('Host', LOCAL).set(APP).set('Cookie', cookie);
    expect(session.body).toEqual({ signedIn: true, curator: false, providers: [] });

    const opened = await request(target).post('/app/api/mcp').set('Host', LOCAL).set(APP).set('Cookie', cookie)
      .set('Accept', 'application/json, text/event-stream').send(INITIALIZE);
    expect(opened.status).toBe(200);
    const listed = await request(target).post('/app/api/mcp').set('Host', LOCAL).set(APP).set('Cookie', cookie)
      .set('Accept', 'application/json, text/event-stream').set('mcp-session-id', opened.headers['mcp-session-id']!)
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    // list-boards is service-only: a client signed in through OAuth does not see it.
    expect(listed.text).toContain('"list-boards"');
  });

  it('refuses every call without a session, and says the sign-in ended', async () => {
    const target = app({ curator: { url: 'http://localhost:1/mcp', token: 't' } });
    for (const path of ['/app/api/mcp', '/app/api/curator', '/app/api/model']) {
      const reply = await request(target).post(path).set('Host', LOCAL).set(APP).send({});
      expect(reply.status).toBe(401);
      expect(reply.headers['x-remembrancer-signed-out']).toBe('1');
    }
    expect((await request(target).get('/app/api/attachments/a.png').set('Host', LOCAL)).status).toBe(401);
    expect((await request(target).get('/app/api/session').set('Host', LOCAL).set(APP)).body).toEqual({ signedIn: false });
  });

  it('refuses a call another page made, even with the cookie', async () => {
    const target = app();
    const cookie = await signIn(target);
    const call = () => request(target).post('/app/api/mcp').set('Host', LOCAL).set('Cookie', cookie);
    expect((await call().send(INITIALIZE)).status).toBe(403);
    // Another port on this computer is the same site, so SameSite alone would let it through.
    expect((await call().set(APP).set('Origin', 'http://localhost:9999').send(INITIALIZE)).status).toBe(403);
    expect((await call().set(APP).set('Sec-Fetch-Site', 'same-site').send(INITIALIZE)).status).toBe(403);
  });

  it('is not a bearer token, and a bearer token is not a session', async () => {
    const target = app();
    const cookie = await signIn(target);
    const value = cookie.split('=')[1]!;
    expect((await request(target).post('/mcp').set('Authorization', `Bearer ${value}`).send(INITIALIZE)).status).toBe(401);
    expect((await request(target).post('/app/api/mcp').set('Host', LOCAL).set(APP).set('Authorization', `Bearer ${value}`).send(INITIALIZE)).status).toBe(401);
  });

  it('allows five tries a minute', async () => {
    const target = app();
    const attempt = (password: string) => request(target).post('/app/api/sign-in').set('Host', LOCAL).set(APP).send({ password });
    for (let i = 0; i < 5; i++) expect((await attempt('wrong')).status).toBe(403);
    const refused = await attempt(PASSWORD);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);

    let clock = 0;
    const limiter = new SignInLimiter(2, 1_000, () => clock);
    expect([limiter.take('a'), limiter.take('a'), limiter.take('a'), limiter.take('b')]).toEqual([0, 0, 1, 0]);
    clock = 1_001;
    expect(limiter.take('a')).toBe(0);
  });

  it('ends on sign-out and when every sign-in is revoked', async () => {
    const target = app();
    const signedIn = async (cookie: string) =>
      (await request(target).get('/app/api/session').set('Host', LOCAL).set(APP).set('Cookie', cookie)).body.signedIn as boolean;
    const first = await signIn(target);
    const second = await signIn(target);
    await request(target).post('/app/api/sign-out').set('Host', LOCAL).set(APP).set('Cookie', first);
    expect(await signedIn(first)).toBe(false);
    expect(await signedIn(second)).toBe(true);
    expect(revokeSignIns(db).tokens).toBe(1);
    expect(await signedIn(second)).toBe(false);
  });

  it('lasts while it is used, and runs out when it is not', () => {
    let now = 1_000_000;
    const sessions = new WebSessions(db, PASSWORD, () => now);
    const token = sessions.create();
    now += 3_600;
    expect(sessions.check(token)).toEqual({ live: true, renewed: false });
    now += 2 * 86_400;
    expect(sessions.check(token)).toEqual({ live: true, renewed: true });
    now += WEB_SESSION_TTL_SECONDS - 10;
    expect(sessions.check(token).live).toBe(true);
    now += WEB_SESSION_TTL_SECONDS + 1;
    expect(sessions.check(token).live).toBe(false);
    expect(sessions.check(undefined).live).toBe(false);
  });

  it('finds its cookie among others', () => {
    expect(sessionCookie('a=1; remembrancer_session=abc; b=2')).toBe('abc');
    expect(sessionCookie('not_remembrancer_session=abc')).toBeUndefined();
    expect(sessionCookie(undefined)).toBeUndefined();
  });
});

describe('relays', () => {
  const withFetch = (fetchImpl: typeof fetch) => { vi.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl); };

  it('passes Curator calls on with the Engine\'s token, and hides whose fault a refusal is', async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    let status = 200;
    withFetch(async (url, init) => {
      seen.push({ url: String(url), init: init! });
      return new Response('{"jsonrpc":"2.0","id":1,"result":{}}', { status, headers: { 'content-type': 'application/json', 'mcp-session-id': 's1', 'x-inner': 'no' } });
    });
    const target = app({ curator: { url: 'http://localhost:3335/mcp', token: 'curator-token' } });
    const cookie = await signIn(target);
    const call = () => request(target).post('/app/api/curator').set('Host', LOCAL).set(APP).set('Cookie', cookie).set('mcp-session-id', 's0').send(INITIALIZE);
    const reply = await call();
    expect(reply.status).toBe(200);
    expect(reply.headers['mcp-session-id']).toBe('s1');
    expect(reply.headers['x-inner']).toBeUndefined();
    const sent = seen[0]!.init.headers as Record<string, string>;
    expect(sent.authorization).toBe('Bearer curator-token');
    expect(sent['mcp-session-id']).toBe('s0');
    expect(sent.cookie).toBeUndefined();

    status = 401;
    const refused = await call();
    expect(refused.status).toBe(502);
    expect(refused.headers['x-remembrancer-signed-out']).toBeUndefined();
  });

  it('says so when there is no Curator', async () => {
    const target = app();
    const cookie = await signIn(target);
    const reply = await request(target).post('/app/api/curator').set('Host', LOCAL).set(APP).set('Cookie', cookie).send({});
    expect(reply.status).toBe(503);
  });

  it('adds the provider key itself, for chat endpoints only', async () => {
    const sent: RequestInit[] = [];
    withFetch(async (_url, init) => { sent.push(init!); return new Response('data: hi\n\n', { headers: { 'content-type': 'text/event-stream' } }); });
    const target = app({ providerKeys: { anthropic: 'real-key' } });
    const cookie = await signIn(target);
    const call = (url: string) => request(target).post('/app/api/model').set('Host', LOCAL).set(APP).set('Cookie', cookie)
      .send({ url, headers: { 'x-api-key': 'from-the-browser', 'anthropic-version': '2023-06-01' }, body: '{}' });
    const reply = await call('https://api.anthropic.com/v1/messages');
    expect(reply.text).toContain('data: hi');
    expect(sent[0]!.headers).toEqual({ 'x-api-key': 'real-key', 'anthropic-version': '2023-06-01' });
    expect((await call('https://api.anthropic.com/v1/files')).status).toBe(403);
    expect((await call('https://api.openai.com/v1/chat/completions')).status).toBe(400);
    expect((await call('https://evil.example.test/v1/messages')).status).toBe(403);
    expect(sent).toHaveLength(1);
  });

  it('replaces any credential header, whatever its case', () => {
    const prepared = withProviderKey(new URL('https://openrouter.ai/api/v1/chat/completions'), { Authorization: 'Bearer x', Cookie: 'c', 'X-Title': 'app' }, { openrouter: 'k' });
    expect(prepared).toEqual({ headers: { authorization: 'Bearer k', 'X-Title': 'app' } });
  });
});
