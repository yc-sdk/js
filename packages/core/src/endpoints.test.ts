import assert from 'node:assert/strict';
import { test } from 'node:test';
import { YcError } from '@yc-sdk/core';
import { DEFAULT_DISCOVERY_URL, Resolver, type ResolverOptions } from './endpoints.js';
import { noopLogger } from './logger.js';

const MAP = {
  'yandex.cloud.compute': 'compute',
  'yandex.cloud.kms': 'kms',
  'yandex.cloud.kms.v1.SymmetricCryptoService': 'kms-crypto',
  'speechkit.tts.v3': 'tts.api.cloud.yandex.net:443',
};
const SNAPSHOT = { compute: 'compute.snapshot:443' };

function resolver(options: Partial<ResolverOptions> = {}) {
  return new Resolver({
    discoveryUrl: 'discovery.test:443',
    logger: noopLogger,
    discover: async () => new Map([['compute', 'compute.discovered:443']]),
    map: MAP,
    snapshot: SNAPSHOT,
    ...options,
  });
}

test('overrides: the longest matching prefix wins, on segment boundaries', () => {
  const r = resolver({
    overrides: {
      'yandex.cloud.compute': 'a:1',
      'yandex.cloud.compute.v1.InstanceService': 'b:2',
      'yandex.cloud.comp': 'c:3',
    },
  });
  assert.deepEqual(r.route('yandex.cloud.compute.v1.InstanceService', 'Get'), { address: 'b:2' });
  assert.deepEqual(r.route('yandex.cloud.compute.v1.DiskService', 'Get'), { address: 'a:1' });
  assert.equal(r.route('yandex.cloud.computer.v1.X', 'Get'), undefined);
});

test('static map: prefix walk to the first match, an id or an address', () => {
  const r = resolver();
  assert.deepEqual(r.route('yandex.cloud.kms.v1.SymmetricCryptoService', 'Encrypt'), {
    id: 'kms-crypto',
  });
  assert.deepEqual(r.route('yandex.cloud.kms.v1.SymmetricKeyService', 'Get'), { id: 'kms' });
  assert.deepEqual(r.route('speechkit.tts.v3.Synthesizer', 'UtteranceSynthesis'), {
    address: 'tts.api.cloud.yandex.net:443',
  });
  assert.equal(r.route('yandex.cloud.unknown.v1.S', 'M'), undefined);
  assert.equal(r.route('constructor', 'M'), undefined);
});

test('the discovery service routes to discoveryUrl unless overridden', () => {
  assert.deepEqual(resolver().route('yandex.cloud.endpoint.ApiEndpointService', 'List'), {
    address: 'discovery.test:443',
  });
  const r = resolver({ overrides: { 'yandex.cloud': 'private:443' } });
  assert.deepEqual(r.route('yandex.cloud.endpoint.ApiEndpointService', 'Get'), {
    address: 'private:443',
  });
});

test('require() names the method and hints at endpoints.overrides', () => {
  assert.throws(
    () => resolver().require('yandex.cloud.unknown.v1.S', 'M'),
    (err) =>
      err instanceof YcError &&
      err.message ===
        "no endpoint for yandex.cloud.unknown.v1.S/M: set endpoints.overrides['yandex.cloud.unknown.v1.S'] = 'host:port'",
  );
});

test('an id is resolved by one shared discovery request, then from the cache', async () => {
  let calls = 0;
  const { promise, resolve } = Promise.withResolvers<Map<string, string>>();
  const r = resolver({
    discover: () => {
      calls++;
      return promise;
    },
  });
  const first = Promise.all([r.address({ id: 'compute' }), r.address({ id: 'compute' })]);
  resolve(new Map([['compute', 'compute.discovered:443']]));
  assert.deepEqual(await first, ['compute.discovered:443', 'compute.discovered:443']);
  assert.equal(await r.address({ id: 'compute' }), 'compute.discovered:443');
  assert.equal(await r.address({ address: 'direct:1' }), 'direct:1');
  assert.equal(calls, 1);
});

test('an id missing from the discovery response is a YcError', async () => {
  await assert.rejects(
    resolver().address({ id: 'nope' }),
    (err) =>
      err instanceof YcError &&
      err.message === 'endpoint id "nope" is not in the discovery response from discovery.test:443',
  );
});

test('discovery failure at the default URL: the snapshot, one warn', async () => {
  const warns: string[] = [];
  let calls = 0;
  const r = resolver({
    discoveryUrl: DEFAULT_DISCOVERY_URL,
    logger: { ...noopLogger, warn: (msg) => warns.push(msg) },
    discover: async () => {
      calls++;
      throw new Error('offline');
    },
  });
  assert.equal(await r.address({ id: 'compute' }), 'compute.snapshot:443');
  assert.equal(await r.address({ id: 'compute' }), 'compute.snapshot:443');
  assert.equal(calls, 1);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /using the endpoint snapshot/);
});

test('discovery failure at a custom URL: a YcError, the next call tries again', async () => {
  const cause = new Error('offline');
  let calls = 0;
  const r = resolver({
    discover: async () => {
      if (++calls === 1) throw cause;
      return new Map([['compute', 'compute.discovered:443']]);
    },
  });
  await assert.rejects(
    r.address({ id: 'compute' }),
    (err) => err instanceof YcError && err.cause === cause,
  );
  assert.equal(await r.address({ id: 'compute' }), 'compute.discovered:443');
});

test('a caller signal aborts the wait, not the shared request', async () => {
  const { promise, resolve } = Promise.withResolvers<Map<string, string>>();
  let discoverSignal: AbortSignal | undefined;
  const r = resolver({
    discover: (signal) => {
      discoverSignal = signal;
      return promise;
    },
  });
  const ac = new AbortController();
  const impatient = r.address({ id: 'compute' }, ac.signal);
  const patient = r.address({ id: 'compute' });
  ac.abort(new Error('gave up'));
  await assert.rejects(impatient, /gave up/);
  resolve(new Map([['compute', 'c:1']]));
  assert.equal(await patient, 'c:1');
  assert.equal(discoverSignal?.aborted, false);
});
