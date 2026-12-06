import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import { type TestContext, test } from 'node:test';
import type { ServerUnaryCall } from '@grpc/grpc-js';
import { type ServiceDefinition, serviceAccountKey, YcClient, YcError, YcSdk } from '@yc-sdk/core';
import type { ApiEndpoint } from './gen/endpoint/api_endpoint.js';
import { IamTokenServiceDefinition } from './gen/iam/v1/iam_token_service.js';
import { certs, EchoClient, EchoService, startServer, testSdk, unary } from './testing/server.js';

const authorization = (call: ServerUnaryCall<unknown, unknown>) =>
  call.metadata.get('authorization').map(String)[0];

async function echoServer(t: TestContext) {
  const server = await startServer([
    [
      EchoService,
      {
        unary: unary((req: ApiEndpoint, call) => ({
          id: req.id,
          address: `${authorization(call)} ${call.metadata.get('x-sdk')[0]}`,
        })),
      },
    ],
  ]);
  t.after(() => server.close());
  return server;
}

test('the constructor accepts an unreachable discovery URL and reports invalid config as YcError', () => {
  const sdk = new YcSdk({ endpoints: { discoveryUrl: 'localhost:1' } });
  assert.ok(sdk instanceof YcSdk);
  assert.throws(() => new YcSdk({ retry: { methods: { 'a.B': { maxAttempts: 0 } } } }), YcError);
  assert.throws(() => new YcSdk({ tls: { privateKey: certs.clientKey } }), YcError);
});

test('@opentelemetry/api is loaded only with tracing: true', async (t) => {
  const server = await echoServer(t);
  const sdk = testSdk(server);
  t.after(() => sdk.close());
  await new EchoClient(sdk).echo({});
  const loaded = () =>
    Object.keys(createRequire(import.meta.url).cache).some((path) =>
      path.includes('@opentelemetry'),
    );
  assert.equal(loaded(), false);
  await new YcSdk({ tracing: true }).close();
  assert.equal(loaded(), true);
});

test('headers from the config are lower-cased, without authorization', async (t) => {
  const server = await echoServer(t);
  const sdk = testSdk(server, { headers: { 'X-Sdk': 'from-config', Authorization: 'nope' } });
  t.after(() => sdk.close());
  assert.equal((await new EchoClient(sdk).echo({})).address, 'Bearer test-token from-config');
});

test('a client of a service with no endpoint fails in its constructor', async (t) => {
  const sdk = new YcSdk({ endpoints: { discoveryUrl: 'localhost:1' } });
  t.after(() => sdk.close());
  const nowhere: ServiceDefinition = {
    name: 'S',
    fullName: 'yandex.cloud.nowhere.v1.S',
    methods: { get: { ...EchoService.methods.unary, name: 'Get' } },
  };
  class NowhereClient extends YcClient {
    constructor(sdk: YcSdk) {
      super(sdk, nowhere);
    }
  }
  assert.throws(
    () => new NowhereClient(sdk),
    (err) =>
      err instanceof YcError &&
      err.message ===
        "no endpoint for yandex.cloud.nowhere.v1.S/Get: set endpoints.overrides['yandex.cloud.nowhere.v1.S'] = 'host:port'",
  );
});

test('close(): calls and new clients throw YcError; await using closes', async (t) => {
  const server = await echoServer(t);
  let client: EchoClient;
  {
    await using sdk = testSdk(server);
    client = new EchoClient(sdk);
    assert.equal((await client.echo({ id: 'open' })).id, 'open');
  }
  await assert.rejects(
    client.echo({}),
    (err) => err instanceof YcError && err.message === 'YcSdk is closed',
  );

  const sdk = testSdk(server);
  await sdk.close();
  assert.throws(() => new EchoClient(sdk), /YcSdk is closed/);
});

test('serviceAccountKey: the JWT goes to IamTokenService.Create, the IAM token to calls', async (t) => {
  const exchanges: { jwt: string; authorization: string | undefined }[] = [];
  const server = await startServer([
    [
      IamTokenServiceDefinition,
      {
        create: unary((req: { jwt?: string }, call) => {
          exchanges.push({ jwt: req.jwt ?? '', authorization: authorization(call) });
          return { iamToken: 'exchanged', expiresAt: new Date(Date.now() + 3_600_000) };
        }),
      },
    ],
    [EchoService, { unary: unary((_req: ApiEndpoint, call) => ({ id: authorization(call) })) }],
  ]);
  t.after(() => server.close());
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const credentials = serviceAccountKey({
    id: 'key-id',
    service_account_id: 'sa-id',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  });
  const sdk = testSdk(server, { credentials });
  t.after(() => sdk.close());
  const client = new EchoClient(sdk);
  assert.equal((await client.echo({})).id, 'Bearer exchanged');
  assert.equal((await client.echo({})).id, 'Bearer exchanged');
  assert.equal(exchanges.length, 1);
  assert.equal(exchanges[0].authorization, undefined);
  assert.equal(exchanges[0].jwt.split('.').length, 3);
});
