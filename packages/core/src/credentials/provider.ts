import { YcCredentialsError } from '../errors.js';
import type { Logger } from '../logger.js';

/** Source of IAM tokens (spec §3.2). Any object with this method is a valid provider. */
export interface CredentialsProvider {
  getToken(signal?: AbortSignal): Promise<string>;
}

/** What `YcSdk` gives a built-in provider when binding it. */
export interface BindContext {
  /** `IamTokenService.Create { jwt }`: endpoint from the resolver, no token, 30 s deadline. */
  exchangeJwt(jwt: string, signal?: AbortSignal): Promise<{ token: string; expiresAt: Date }>;
  logger: Logger;
}

/**
 * Built-in providers implement `[kBind]`: `YcSdk` calls it and uses the returned provider, which
 * holds the token cache. One provider object can thus serve several `YcSdk` instances.
 */
export const kBind = Symbol('yc-sdk.bind');

/** A built-in provider. */
export interface Bindable extends CredentialsProvider {
  [kBind](ctx: BindContext): CredentialsProvider;
}

/** The provider `YcSdk` works with: bound if it is built-in, as is otherwise. */
export function bindCredentials(
  provider: CredentialsProvider,
  ctx: BindContext,
): CredentialsProvider {
  return kBind in provider ? (provider as Bindable)[kBind](ctx) : provider;
}

/** `getToken` of a built-in provider that was not passed to `YcSdk`. */
export function unbound(name: string): () => Promise<string> {
  return () =>
    Promise.reject(
      new YcCredentialsError(
        `${name}() gets its token through YcSdk: pass it as YcSdkConfig.credentials`,
      ),
    );
}
