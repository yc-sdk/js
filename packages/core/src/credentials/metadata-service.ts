import { setTimeout } from 'node:timers/promises';
import { type Bindable, type CredentialsProvider, kBind, unbound } from './provider.js';
import { type Token, TokenCache } from './token-cache.js';

const DEFAULT_URL =
  'http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token';
const ATTEMPTS = 5;
const ATTEMPT_TIMEOUT_MS = 1000;

/** The service account token of the VM, function or container, from the metadata service. */
export function metadataService(options: { url?: string } = {}): CredentialsProvider {
  const url = options.url ?? DEFAULT_URL;
  const provider: Bindable = {
    getToken: unbound('metadataService'),
    [kBind]: (ctx) => {
      const cache = new TokenCache((signal) => fetchToken(url, signal), ctx.logger);
      return { getToken: (signal) => cache.get(signal) };
    },
  };
  return provider;
}

/** Network errors, attempt timeouts and 5xx are retried: 5 attempts, pauses 100/200/400/800 ms. */
async function fetchToken(url: string, signal: AbortSignal): Promise<Token> {
  let lastError: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await setTimeout(100 * 2 ** (attempt - 1), undefined, { signal });
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
      });
    } catch (err) {
      signal.throwIfAborted();
      lastError = err;
      continue;
    }
    if (res.status >= 500) {
      await res.body?.cancel();
      lastError = new Error(`metadata service ${url} responded with HTTP ${res.status}`);
      continue;
    }
    if (!res.ok) throw new Error(`metadata service ${url} responded with HTTP ${res.status}`);
    let body: { access_token?: unknown; expires_in?: unknown } | null;
    try {
      body = JSON.parse(await res.text());
    } catch {
      // No cause: a SyntaxError quotes a snippet of the body.
      throw new Error(`metadata service ${url} returned invalid JSON`);
    }
    if (typeof body?.access_token !== 'string' || typeof body.expires_in !== 'number') {
      throw new Error(`metadata service ${url} returned no access_token/expires_in`);
    }
    return { token: body.access_token, expiresAt: new Date(Date.now() + body.expires_in * 1000) };
  }
  throw lastError;
}
