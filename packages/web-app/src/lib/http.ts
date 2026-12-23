import type { HttpPost } from '@vault/client-core';

/** Base of the app's own API (WEB_APP_PATH on the Engine). */
export const API = '/app/api';
const APP_HEADER = { 'x-remembrancer-app': '1' } as const;
const SIGNED_OUT_HEADER = 'x-remembrancer-signed-out';

const signedOutListeners = new Set<() => void>();

/** Called when the Engine says this browser's sign-in has ended. Returns the unsubscribe. */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => { signedOutListeners.delete(listener); };
}

/** `fetch` with what the app's API asks for, watching for the end of the sign-in. */
export const appFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  for (const [name, value] of Object.entries(APP_HEADER)) headers.set(name, value);
  const response = await fetch(input, { ...init, headers, credentials: 'same-origin' });
  if (response.headers.has(SIGNED_OUT_HEADER)) for (const listener of [...signedOutListeners]) listener();
  return response;
};

/** The MCP connection's transport over `appFetch`. */
export const postOverFetch: HttpPost = async ({ url, method, headers, body }) => {
  const response = await appFetch(url, { method, headers, ...(body ? { body } : {}) });
  return { status: response.status, headers: Object.fromEntries(response.headers), text: await response.text() };
};

export interface Session {
  signedIn: boolean;
  /** Whether the Engine relays to a Curator. */
  curator: boolean;
  /** Model providers the Engine holds a key for. */
  providers: string[];
}

const SIGNED_OUT: Session = { signedIn: false, curator: false, providers: [] };

export async function readSession(): Promise<Session> {
  const response = await appFetch(`${API}/session`);
  if (!response.ok) throw new Error(`The Engine answered ${response.status}`);
  return { ...SIGNED_OUT, ...(await response.json() as Partial<Session>) };
}

/** Signs in; the error is the Engine's own sentence. */
export async function signIn(password: string): Promise<void> {
  const response = await appFetch(`${API}/sign-in`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
  });
  if (response.ok) return;
  const said = await response.json().catch(() => null) as { error?: unknown } | null;
  throw new Error(typeof said?.error === 'string' ? said.error : `The Engine answered ${response.status}`);
}

export async function signOut(): Promise<void> {
  await appFetch(`${API}/sign-out`, { method: 'POST' });
}
