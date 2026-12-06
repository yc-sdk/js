import { singleFlight } from '../async.js';
import { YcCredentialsError } from '../errors.js';
import type { Logger } from '../logger.js';

export interface Token {
  token: string;
  expiresAt: Date;
}

const REFRESH_MARGIN_MS = 5 * 60_000;

/**
 * Token cache of spec §3.3: a token is fresh until `expiresAt − 5 min`; concurrent refreshes are
 * one request; after a failed refresh the current token is used until it expires.
 */
export class TokenCache {
  #current: Token | undefined;
  readonly #refresh: (signal?: AbortSignal) => Promise<string>;

  constructor(fetch: (signal: AbortSignal) => Promise<Token>, logger: Logger) {
    this.#refresh = singleFlight(async (signal) => {
      try {
        this.#current = await fetch(signal);
        return this.#current.token;
      } catch (err) {
        const current = this.#current;
        if (current && Date.now() < current.expiresAt.getTime()) {
          logger.warn(
            `IAM token refresh failed, using the current token until ${current.expiresAt.toISOString()}`,
            { error: String(err) },
          );
          return current.token;
        }
        throw err instanceof YcCredentialsError
          ? err
          : new YcCredentialsError(`IAM token refresh failed: ${String(err)}`, { cause: err });
      }
    });
  }

  get(signal?: AbortSignal): Promise<string> {
    const current = this.#current;
    if (current && Date.now() < current.expiresAt.getTime() - REFRESH_MARGIN_MS) {
      return Promise.resolve(current.token);
    }
    return this.#refresh(signal);
  }
}
