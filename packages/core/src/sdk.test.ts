import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import { type TestContext, test } from 'node:test';
import type { ServerUnaryCall, ServerWritableStream } from '@grpc/grpc-js';
import {
  type ServiceDefinition,
  serviceAccountKey,
  YcApiError,
  YcClient,
  YcError,
  YcSdk,
} from '@yc-sdk/core';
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

test('close() while a token is pending: the call rejects with the closed error', async (t) => {
  const server = await echoServer(t);
  let fail!: (error: Error) => void;
  const sdk = testSdk(server, {
    credentials: { getToken: () => new Promise<string>((_, reject) => (fail = reject)) },
  });
  const pending = new EchoClient(sdk).echo({});
  await new Promise((resolve) => setImmediate(resolve));
  await sdk.close();
  fail(new Error('refresh interrupted'));
  await assert.rejects(
    pending,
    (err) => err instanceof YcError && err.message === 'YcSdk is closed',
  );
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

test('channelOptions reach the unary and the streaming channels', async (t) => {
  const server = await startServer([
    [
      EchoService,
      {
        unary: unary((req: ApiEndpoint) => req),
        serverStream: (call: ServerWritableStream<ApiEndpoint, ApiEndpoint>) => {
          call.write(call.request);
          call.end();
        },
      },
    ],
  ]);
  t.after(() => server.close());
  // The grpc-js default is 4 MiB; 16 bytes let a short echo through and stop a long one.
  const sdk = testSdk(server, { channelOptions: { 'grpc.max_receive_message_length': 16 } });
  t.after(() => sdk.close());
  const client = new EchoClient(sdk);
  const tooLarge = (err: unknown) =>
    err instanceof YcApiError && err.codeName === 'RESOURCE_EXHAUSTED';
  const long = 'x'.repeat(64);

  assert.equal((await client.echo({ id: 'short' })).id, 'short');
  await assert.rejects(client.echo({ id: long }), tooLarge);
  await assert.rejects(client.serverEcho({ id: long })[Symbol.asyncIterator]().next(), tooLarge);
});

test('channelOptions must not set what the SDK sets', () => {
  for (const key of [
    'grpc.service_config',
    'grpc.service_config_disable_resolution',
    'grpc.enable_retries',
    'grpc-node.retry_max_attempts_limit',
  ]) {
    assert.throws(
      () => new YcSdk({ channelOptions: { [key]: 1 } }),
      (err) => err instanceof YcError && err.message.includes(key),
    );
  }
});
