import { MODEL_PROVIDERS, PROVIDERS, providerHost, type ModelProvider } from '@vault/settings-registry';

/** A request header the browser may not set for a provider: who it is comes from the Engine's key. */
const CREDENTIAL_HEADERS = new Set(['authorization', 'x-api-key', 'api-key', 'cookie', 'host', 'proxy-authorization']);

/** The one or two endpoints a chat turn needs. A signed-in page can't use the owner's key for others. */
function chatEndpoints(provider: ModelProvider): string[] {
  const { api, baseURL } = PROVIDERS[provider];
  const base = baseURL.replace(/\/+$/, '');
  return api === 'anthropic' ? [`${base}/v1/messages`] : [`${base}/chat/completions`, `${base}/responses`];
}

/**
 * The headers a web app chat request goes out with: the caller's own, minus any credential,
 * plus the Engine's key for that provider. Refused for a provider with no key and for any
 * address that is not a chat endpoint.
 */
export function withProviderKey(
  target: URL,
  headers: Record<string, string>,
  keys: Partial<Record<ModelProvider, string>>,
): { headers: Record<string, string> } | { status: number; error: string } {
  const provider = MODEL_PROVIDERS.find((id) => providerHost(id) === target.host);
  if (!provider || !chatEndpoints(provider).includes(`${target.origin}${target.pathname}`)) {
    return { status: 403, error: 'not a chat endpoint' };
  }
  const key = keys[provider];
  if (!key) return { status: 400, error: `The Engine has no ${PROVIDERS[provider].label} key` };
  const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => !CREDENTIAL_HEADERS.has(name.toLowerCase())));
  return {
    headers: PROVIDERS[provider].api === 'anthropic'
      ? { ...kept, 'x-api-key': key }
      : { ...kept, authorization: `Bearer ${key}` },
  };
}
