import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type Database from 'better-sqlite3';
import { hashToken } from '../auth/provider.js';
import { serviceClientId } from '../auth/service-client.js';

/**
 * The client id the app's calls carry. It is a service client: the app is the suite's own,
 * sees the full tool surface (boards, conversations), and marks a call its chat model chose
 * with `CHAT_MODEL_META_KEY`, as the Obsidian plugin does.
 */
export const WEB_APP_CLIENT_ID = serviceClientId('web-app');

export const WEB_SESSION_COOKIE = 'remembrancer_session';

/** Signed in this long after the last visit. */
export const WEB_SESSION_TTL_SECONDS = 30 * 86_400;
/** A session is renewed at most this often, so a visit is not a write per request. */
const RENEW_AFTER_SECONDS = 86_400;

/**
 * Sign-ins to the web app, kept in `oauth_tokens` beside every other sign-in so expiry,
 * cleanup and `--revoke-sign-ins` cover them. `type = 'web'` keeps them apart from bearer
 * tokens: a stolen cookie value is not accepted on /mcp. Only the hash is stored.
 */
export class WebSessions {
  constructor(
    private readonly db: Database.Database,
    private readonly ownerPassword: string,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  passwordMatches(input: string): boolean {
    const digest = (value: string): Buffer => createHash('sha256').update(value).digest();
    return timingSafeEqual(digest(input), digest(this.ownerPassword));
  }

  create(): string {
    const token = randomBytes(32).toString('hex');
    const now = this.now();
    this.db.prepare(`
      INSERT INTO oauth_tokens (token, type, client_id, scopes, resource, created_at, expires_at, revoked)
      VALUES (?, 'web', ?, '', NULL, ?, ?, 0)
    `).run(hashToken(token), WEB_APP_CLIENT_ID, now, now + WEB_SESSION_TTL_SECONDS);
    return token;
  }

  /** Whether the cookie value is a live session, and whether this visit renewed it. */
  check(token: string | undefined): { live: boolean; renewed: boolean } {
    if (!token) return { live: false, renewed: false };
    const now = this.now();
    const row = this.db.prepare(
      "SELECT expires_at FROM oauth_tokens WHERE token = ? AND type = 'web' AND revoked = 0 AND expires_at > ?",
    ).get(hashToken(token), now) as { expires_at: number } | undefined;
    if (!row) return { live: false, renewed: false };
    const renewed = row.expires_at < now + WEB_SESSION_TTL_SECONDS - RENEW_AFTER_SECONDS;
    if (renewed) {
      this.db.prepare('UPDATE oauth_tokens SET expires_at = ? WHERE token = ?')
        .run(now + WEB_SESSION_TTL_SECONDS, hashToken(token));
    }
    return { live: true, renewed };
  }

  end(token: string | undefined): void {
    if (!token) return;
    this.db.prepare("UPDATE oauth_tokens SET revoked = 1, revoked_at = ? WHERE token = ? AND type = 'web' AND revoked = 0")
      .run(this.now(), hashToken(token));
  }
}

/** The app's cookie in a Cookie header. */
export function sessionCookie(header: string | undefined): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === WEB_SESSION_COOKIE) return part.slice(at + 1).trim() || undefined;
  }
  return undefined;
}

/** Password tries per address, the same allowance /authorize gives. */
export class SignInLimiter {
  private readonly tries = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly max = 5, private readonly windowMs = 60_000, private readonly now: () => number = Date.now) {}

  /** Seconds to wait, or 0 when this try may go ahead (and is counted). */
  take(address: string): number {
    const now = this.now();
    for (const [key, entry] of this.tries) if (entry.resetAt <= now) this.tries.delete(key);
    const entry = this.tries.get(address) ?? { count: 0, resetAt: now + this.windowMs };
    if (entry.count >= this.max) return Math.ceil((entry.resetAt - now) / 1000);
    entry.count++;
    this.tries.set(address, entry);
    return 0;
  }
}
