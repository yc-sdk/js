import assert from 'node:assert/strict';
import { constants, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { serviceAccountKey, YcCredentialsError } from '@yc-sdk/core';
import { noopLogger } from '../logger.js';
import { bindCredentials } from './provider.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const key = {
  id: 'key-id',
  service_account_id: 'sa-id',
  private_key: `PLEASE DO NOT REMOVE THIS LINE! Yandex.Cloud SA Key ID <key-id>\n${pem}`,
};

function bind(pathOrKey: Parameters<typeof serviceAccountKey>[0], jwts: string[]) {
  return bindCredentials(serviceAccountKey(pathOrKey), {
    logger: noopLogger,
    exchangeJwt: async (jwt) => {
      jwts.push(jwt);
      return { token: 'iam-token', expiresAt: new Date(Date.now() + 3_600_000) };
    },
  });
}

const json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());

test('signs a PS256 JWT, exchanges it and caches the token', async () => {
  const jwts: string[] = [];
  const provider = bind(key, jwts);
  assert.equal(await provider.getToken(), 'iam-token');
  assert.equal(await provider.getToken(), 'iam-token');
  assert.equal(jwts.length, 1);

  const [header, claims, signature] = jwts[0].split('.');
  assert.deepEqual(json(header), { typ: 'JWT', alg: 'PS256', kid: 'key-id' });
  const { iss, aud, iat, exp } = json(claims);
  assert.equal(iss, 'sa-id');
  assert.equal(aud, 'https://iam.api.cloud.yandex.net/iam/v1/tokens');
  assert.equal(exp - iat, 3600);
  assert.ok(Math.abs(iat - Date.now() / 1000) < 5);
  const valid = verify(
    'sha256',
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
    Buffer.from(signature, 'base64url'),
  );
  assert.ok(valid);
});

test('reads the key from a file', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'yc-sa-key-')), 'key.json');
  writeFileSync(file, JSON.stringify(key));
  const jwts: string[] = [];
  assert.equal(await bind(file, jwts).getToken(), 'iam-token');
  assert.equal(json(jwts[0].split('.')[0]).kid, 'key-id');
});

test('an invalid key fails right away', () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const ecPem = ec.export({ type: 'pkcs8', format: 'pem' }).toString();
  const cases: [Parameters<typeof serviceAccountKey>[0], RegExp][] = [
    ['/nonexistent/key.json', /cannot read/],
    [{ ...key, id: '' }, /"id" must be a non-empty string/],
    [{ ...key, private_key: 'garbage' }, /cannot parse "private_key"/],
    [{ ...key, private_key: ecPem }, /expected an RSA key, got ec/],
  ];
  for (const [arg, message] of cases) {
    assert.throws(
      () => serviceAccountKey(arg),
      (err) => err instanceof YcCredentialsError && message.test(err.message),
    );
  }
});

test('key content passed as a string is not echoed, not even in the cause', () => {
  assert.throws(
    () => serviceAccountKey('{"private_key":"SECRET-KEY-MATERIAL"}'),
    (err) => {
      assert.ok(err instanceof YcCredentialsError);
      assert.ok(!err.message.includes('SECRET-KEY-MATERIAL'));
      assert.ok(!inspect(err).includes('SECRET-KEY-MATERIAL'));
      return true;
    },
  );
});

test('outside YcSdk getToken rejects', async () => {
  await assert.rejects(serviceAccountKey(key).getToken(), /through YcSdk/);
});
