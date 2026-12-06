import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServerUnaryCall } from '@grpc/grpc-js';
import { iamToken, YcError, YcSdk } from '@yc-sdk/core';
import { OperationClient } from '@yc-sdk/core/operation';
import { ApiEndpointServiceDefinition } from './gen/endpoint/api_endpoint_service.js';
import { OperationServiceDefinition } from './gen/operation/operation_service.js';
import { certs, startServer, unary } from './testing/server.js';

// The generated OperationClient (contract of the generator design §5) against a fake server; its
// endpoint id comes from discovery at a custom discoveryUrl.
test('generated OperationClient: discovery, get, wait, cancel', async (t) => {
  const seen: string[] = [];
  const record = (name: string, call: ServerUnaryCall<unknown, unknown>) =>
    seen.push(`${name} ${call.metadata.get('authorization')[0] ?? '-'}`);
  let address = '';
  const server = await startServer([
    [
      ApiEndpointServiceDefinition,
      {
        list: unary((_req, call: ServerUnaryCall<unknown, unknown>) => {
          record('list', call);
          return { endpoints: [{ id: 'operation', address }] };
        }),
      },
    ],
    [
      OperationServiceDefinition,
      {
        get: unary((req: { operationId: string }, call: ServerUnaryCall<unknown, unknown>) => {
          record('get', call);
          return { id: req.operationId, done: seen.length > 2 };
        }),
        cancel: unary((req: { operationId: string }, call: ServerUnaryCall<unknown, unknown>) => {
          record('cancel', call);
          return { id: req.operationId, done: true };
        }),
      },
    ],
  ]);
  t.after(() => server.close());
  address = server.address;
  const sdk = new YcSdk({
    credentials: iamToken('t'),
    tls: { rootCerts: certs.ca },
    endpoints: { discoveryUrl: server.address },
    pollIntervalMs: 1,
  });
  t.after(() => sdk.close());
  const client = new OperationClient(sdk);

  const op = await client.get({ operationId: 'op1' });
  assert.equal(op.id, 'op1');
  assert.equal(op.done, false);
  await op.wait();
  const cancelled = await op.cancel();
  assert.equal(cancelled.done, true);
  assert.deepEqual(seen, ['list -', 'get Bearer t', 'get Bearer t', 'cancel Bearer t']);
});

test('discovery at a custom URL that is down: YcError with the cause, no fallback', async (t) => {
  const probe = await startServer([]);
  probe.close();
  const sdk = new YcSdk({
    credentials: iamToken('t'),
    tls: { rootCerts: certs.ca },
    endpoints: { discoveryUrl: probe.address },
  });
  t.after(() => sdk.close());
  await assert.rejects(
    new OperationClient(sdk).get({ operationId: 'op1' }),
    (err) =>
      err instanceof YcError &&
      err.message.startsWith(`endpoint discovery at ${probe.address} failed`),
  );
});
