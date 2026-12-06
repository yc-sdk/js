import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { type CredentialsProvider, YcCredentialsError } from '@yc-sdk/core';
import { noopLogger } from '../logger.js';
import { chain } from './default.js';
import { bindCredentials } from './provider.js';

const ctx = {
  logger: noopLogger,
  exchangeJwt: async () => ({ token: 'sa-token', expiresAt: new Date(Date.now() + 3_600_000) }),
};

const keyFile = join(mkdtempSync(join(tmpdir(), 'yc-default-')), 'key.json');
writeFileSync(
  keyFile,
  JSON.stringify({
    id: 'key-id',
    service_account_id: 'sa-id',
    private_key: generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString(),
  }),
);

function env(
  t: TestContext,
  vars: { YC_IAM_TOKEN?: string; YC_SERVICE_ACCOUNT_KEY_FILE?: string },
) {
  const saved = {
    YC_IAM_TOKEN: process.env.YC_IAM_TOKEN,
    YC_SERVICE_ACCOUNT_KEY_FILE: process.env.YC_SERVICE_ACCOUNT_KEY_FILE,
  };
  const apply = (values: typeof vars) => {
    for (const name of ['YC_IAM_TOKEN', 'YC_SERVICE_ACCOUNT_KEY_FILE'] as const) {
      if (values[name] === undefined) delete process.env[name];
      else process.env[name] = values[name];
    }
  };
  apply(vars);
  t.after(() => apply(saved));
}

/** A metadata step that counts its calls. */
function metadata(getToken: () => Promise<string>) {
  const md = {
    calls: 0,
    getToken: () => {
      md.calls++;
      return getToken();
    },
  };
  return md;
}

const tokenOf = (md: CredentialsProvider) => bindCredentials(chain(md), ctx).getToken();

test('YC_IAM_TOKEN comes first', async (t) => {
  env(t, { YC_IAM_TOKEN: 'env-token', YC_SERVICE_ACCOUNT_KEY_FILE: keyFile });
  const md = metadata(async () => 'md-token');
  assert.equal(await tokenOf(md), 'env-token');
  assert.equal(md.calls, 0);
});

test('then YC_SERVICE_ACCOUNT_KEY_FILE', async (t) => {
  env(t, { YC_SERVICE_ACCOUNT_KEY_FILE: keyFile });
  const md = metadata(async () => 'md-token');
  assert.equal(await tokenOf(md), 'sa-token');
  assert.equal(md.calls, 0);
});

test('then the metadata service; the source that worked is kept', async (t) => {
  env(t, {});
  let n = 0;
  const provider = bindCredentials(chain(metadata(async () => `md-${++n}`)), ctx);
  assert.equal(await provider.getToken(), 'md-1');
  process.env.YC_IAM_TOKEN = 'too-late';
  assert.equal(await provider.getToken(), 'md-2');
});

test('nothing works: every reason in one error, the next call retries the chain', async (t) => {
  env(t, { YC_SERVICE_ACCOUNT_KEY_FILE: '/nonexistent/key.json' });
  const provider = bindCredentials(
    chain(
      metadata(async () => {
        throw new Error('no metadata here');
      }),
    ),
    ctx,
  );
  await assert.rejects(provider.getToken(), (err) => {
    assert.ok(err instanceof YcCredentialsError);
    assert.match(err.message, /YC_IAM_TOKEN is not set/);
    assert.match(err.message, /YC_SERVICE_ACCOUNT_KEY_FILE is invalid: .*cannot read/);
    assert.match(err.message, /metadata service: .*no metadata here/);
    return true;
  });
  process.env.YC_IAM_TOKEN = 'now-set';
  assert.equal(await provider.getToken(), 'now-set');
});
