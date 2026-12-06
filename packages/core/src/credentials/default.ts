import { singleFlight } from '../async.js';
import { YcCredentialsError } from '../errors.js';
import { iamToken } from './iam-token.js';
import { metadataService } from './metadata-service.js';
import {
  type Bindable,
  bindCredentials,
  type CredentialsProvider,
  kBind,
  unbound,
} from './provider.js';
import { serviceAccountKey } from './service-account-key.js';

/**
 * The first source that works (spec §3.2): `YC_IAM_TOKEN`, `YC_SERVICE_ACCOUNT_KEY_FILE`, the
 * metadata service. The chain runs at the first `getToken`; the source that works is kept for the
 * life of `YcSdk`. If none works, the error lists every reason and the next call retries the chain.
 */
export function defaultCredentials(): CredentialsProvider {
  return chain(metadataService());
}

/** `defaultCredentials()` with the metadata step passed in (tests replace it). */
export function chain(metadata: CredentialsProvider): CredentialsProvider {
  const provider: Bindable = {
    getToken: unbound('defaultCredentials'),
    [kBind]: (ctx) => {
      let source: CredentialsProvider | undefined;
      const find = singleFlight(async (signal) => {
        const reasons: string[] = [];
        const { YC_IAM_TOKEN: token, YC_SERVICE_ACCOUNT_KEY_FILE: keyFile } = process.env;
        if (token) {
          source = iamToken(token);
          return token;
        }
        reasons.push('YC_IAM_TOKEN is not set');
        if (keyFile) {
          try {
            source = bindCredentials(serviceAccountKey(keyFile), ctx);
          } catch (err) {
            reasons.push(`YC_SERVICE_ACCOUNT_KEY_FILE is invalid: ${String(err)}`);
          }
          if (source) return source.getToken(signal);
        } else {
          reasons.push('YC_SERVICE_ACCOUNT_KEY_FILE is not set');
        }
        const bound = bindCredentials(metadata, ctx);
        try {
          const token = await bound.getToken(signal);
          source = bound;
          return token;
        } catch (err) {
          reasons.push(`metadata service: ${String(err)}`);
        }
        throw new YcCredentialsError(`no credentials found: ${reasons.join('; ')}`);
      });
      return { getToken: (signal) => (source ? source.getToken(signal) : find(signal)) };
    },
  };
  return provider;
}
