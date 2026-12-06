import { constants, createPrivateKey, type KeyObject, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { YcCredentialsError } from '../errors.js';
import { type Bindable, type CredentialsProvider, kBind, unbound } from './provider.js';
import { TokenCache } from './token-cache.js';

/** Authorized key of a service account, as written by `yc iam key create --output key.json`. */
export interface ServiceAccountKey {
  id: string;
  service_account_id: string;
  private_key: string;
}

const AUDIENCE = 'https://iam.api.cloud.yandex.net/iam/v1/tokens';

/**
 * IAM tokens for a service account key: a PS256 JWT exchanged through `IamTokenService.Create`.
 * A path is read and the key validated right away; an invalid key throws `YcCredentialsError`.
 */
export function serviceAccountKey(pathOrKey: string | ServiceAccountKey): CredentialsProvider {
  const key = parse(pathOrKey);
  const provider: Bindable = {
    getToken: unbound('serviceAccountKey'),
    [kBind]: (ctx) => {
      const cache = new TokenCache((signal) => ctx.exchangeJwt(jwt(key), signal), ctx.logger);
      return { getToken: (signal) => cache.get(signal) };
    },
  };
  return provider;
}

interface Key {
  id: string;
  serviceAccountId: string;
  privateKey: KeyObject;
}

function parse(pathOrKey: string | ServiceAccountKey): Key {
  let raw: unknown;
  if (typeof pathOrKey !== 'string') raw = pathOrKey;
  else {
    let text: string;
    try {
      text = readFileSync(pathOrKey, 'utf8');
    } catch (err) {
      // A string with JSON or newlines is key content, not a path: never echo it.
      const looksLikeKey = /[{\n]/.test(pathOrKey);
      throw new YcCredentialsError(
        `cannot read the service account key file${looksLikeKey ? '' : ` ${pathOrKey}`}`,
        // No cause for key content: Node's error quotes the whole string.
        looksLikeKey ? undefined : { cause: err },
      );
    }
    try {
      raw = JSON.parse(text);
    } catch {
      // No cause: a SyntaxError quotes a snippet of the file.
      throw new YcCredentialsError(
        `cannot read the service account key file ${pathOrKey}: invalid JSON`,
      );
    }
  }
  const field = (name: keyof ServiceAccountKey): string => {
    const value = (raw as Record<string, unknown> | null)?.[name];
    if (typeof value !== 'string' || value === '') {
      throw new YcCredentialsError(
        `invalid service account key: "${name}" must be a non-empty string`,
      );
    }
    return value;
  };
  const pem = field('private_key');
  let privateKey: KeyObject;
  try {
    // The file may start with a line like "PLEASE DO NOT REMOVE THIS LINE! ..." before the PEM.
    privateKey = createPrivateKey(pem.slice(Math.max(0, pem.indexOf('-----BEGIN'))));
  } catch (err) {
    throw new YcCredentialsError('invalid service account key: cannot parse "private_key"', {
      cause: err,
    });
  }
  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new YcCredentialsError(
      `invalid service account key: expected an RSA key, got ${privateKey.asymmetricKeyType}`,
    );
  }
  return { id: field('id'), serviceAccountId: field('service_account_id'), privateKey };
}

function jwt(key: Key): string {
  const iat = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const data = `${part({ typ: 'JWT', alg: 'PS256', kid: key.id })}.${part({
    iss: key.serviceAccountId,
    aud: AUDIENCE,
    iat,
    exp: iat + 3600,
  })}`;
  const signature = sign('sha256', Buffer.from(data), {
    key: key.privateKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 32,
  });
  return `${data}.${signature.toString('base64url')}`;
}
