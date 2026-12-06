import assert from 'node:assert/strict';
import { test } from 'node:test';
import { YcCredentialsError } from '@yc-sdk/core';
import { noopLogger } from '../logger.js';
import { type Token, TokenCache } from './token-cache.js';

const inMs = (ms: number) => new Date(Date.now() + ms);

test('a token is reused until 5 minutes before it expires', async () => {
  let fetches = 0;
  const fresh = new TokenCache(
    async () => ({ token: `t${++fetches}`, expiresAt: inMs(10 * 60_000) }),
    noopLogger,
  );
  assert.equal(await fresh.get(), 't1');
  assert.equal(await fresh.get(), 't1');
  assert.equal(fetches, 1);

  const stale = new TokenCache(
    async () => ({ token: `t${++fetches}`, expiresAt: inMs(4 * 60_000) }),
    noopLogger,
  );
  assert.equal(await stale.get(), 't2');
  assert.equal(await stale.get(), 't3');
});

test('concurrent callers share one refresh', async () => {
  let fetches = 0;
  const { promise, resolve } = Promise.withResolvers<Token>();
  const cache = new TokenCache(() => {
    fetches++;
    return promise;
  }, noopLogger);
  const all = Promise.all([cache.get(), cache.get(), cache.get()]);
  resolve({ token: 't', expiresAt: inMs(3_600_000) });
  assert.deepEqual(await all, ['t', 't', 't']);
  assert.equal(fetches, 1);
});

test('a failed refresh keeps the current token while it is valid, with a warn', async () => {
  const warns: string[] = [];
  let fail = false;
  const cache = new TokenCache(
    async () => {
      if (fail) throw new Error('iam is down');
      return { token: 'secret-token', expiresAt: inMs(60_000) };
    },
    { ...noopLogger, warn: (msg) => warns.push(msg) },
  );
  assert.equal(await cache.get(), 'secret-token');
  fail = true;
  assert.equal(await cache.get(), 'secret-token');
  assert.equal(warns.length, 1);
  assert.match(warns[0], /^IAM token refresh failed, using the current token until /);
  assert.doesNotMatch(warns[0], /secret-token/);
});

test('without a valid token a failure is a YcCredentialsError with the cause', async () => {
  const cause = new Error('iam is down');
  const none = new TokenCache(async () => {
    throw cause;
  }, noopLogger);
  await assert.rejects(
    none.get(),
    (err) => err instanceof YcCredentialsError && err.cause === cause,
  );

  let first = true;
  const expired = new TokenCache(async () => {
    if (!first) throw cause;
    first = false;
    return { token: 'old', expiresAt: inMs(-1) };
  }, noopLogger);
  assert.equal(await expired.get(), 'old');
  await assert.rejects(
    expired.get(),
    (err) => err instanceof YcCredentialsError && err.cause === cause,
  );
});

test('one caller giving up does not abort the refresh for the others', async () => {
  const { promise, resolve } = Promise.withResolvers<Token>();
  let refreshSignal: AbortSignal | undefined;
  const cache = new TokenCache((signal) => {
    refreshSignal = signal;
    return promise;
  }, noopLogger);
  const ac = new AbortController();
  const impatient = cache.get(ac.signal);
  const patient = cache.get();
  ac.abort(new Error('gave up'));
  await assert.rejects(impatient, /gave up/);
  assert.equal(refreshSignal?.aborted, false);
  resolve({ token: 't', expiresAt: inMs(3_600_000) });
  assert.equal(await patient, 't');
});
