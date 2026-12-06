import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { YcError, YcOperationError } from '@yc-sdk/core';
import type { Transport } from './call.js';
import type { DeepPartial } from './client.js';
import { ApiEndpoint } from './gen/endpoint/api_endpoint.js';
import type { Any } from './gen/google/protobuf/any.js';
import { ErrorInfo } from './gen/google/rpc/error_details.js';
import { Operation } from './gen/operation/operation.js';
import { OperationServiceDefinition } from './gen/operation/operation_service.js';
import { OperationHandle } from './operation.js';
import { startServer, testTransport, unary } from './testing/server.js';

const any = (id: string): Any => ({
  typeUrl: 'type.googleapis.com/yandex.cloud.endpoint.ApiEndpoint',
  value: ApiEndpoint.encode(ApiEndpoint.fromPartial({ id })).finish(),
});
const TYPES = { metadata: ApiEndpoint, response: ApiEndpoint };
const op = (fields: DeepPartial<Operation>) => Operation.fromPartial({ id: 'op1', ...fields });

/** A fake OperationService: `get` answers the n-th poll (1-based), `cancel` answers Cancel. */
async function setup(
  t: TestContext,
  handlers: {
    get?: (n: number) => DeepPartial<Operation>;
    cancel?: () => DeepPartial<Operation>;
  } = {},
) {
  const requests: string[] = [];
  const server = await startServer([
    [
      OperationServiceDefinition,
      {
        get: unary((req: { operationId: string }) => {
          requests.push(`get ${req.operationId}`);
          return handlers.get?.(requests.length) ?? {};
        }),
        cancel: unary((req: { operationId: string }) => {
          requests.push(`cancel ${req.operationId}`);
          return handlers.cancel?.() ?? {};
        }),
      },
    ],
  ]);
  t.after(() => server.close());
  const transport = testTransport(server);
  t.after(() => transport.close());
  return { transport, requests };
}

const handle = <M = unknown, R = unknown>(
  transport: Transport,
  fields: DeepPartial<Operation>,
  types?: object,
) => new OperationHandle<M, R>(transport, 1, op(fields), types);

test('fields and metadata: decoded with types, raw Any without', async (t) => {
  const { transport } = await setup(t);
  const createdAt = new Date('2026-12-06T00:00:00Z');
  const typed = handle(transport, { description: 'Create', createdAt, metadata: any('m') }, TYPES);
  assert.equal(typed.id, 'op1');
  assert.equal(typed.description, 'Create');
  assert.deepEqual(typed.createdAt, createdAt);
  assert.equal(typed.done, false);
  assert.deepEqual(typed.metadata, { id: 'm', address: '' });
  assert.deepEqual(handle(transport, { metadata: any('m') }).metadata, any('m'));
  assert.equal(
    handle(transport, { metadata: any('m') }, { response: ApiEndpoint }).metadata,
    undefined,
  );
  assert.equal(handle(transport, {}, TYPES).metadata, undefined);
});

test('wait() on a done operation does not poll', async (t) => {
  const { transport, requests } = await setup(t);
  const result = await handle(transport, { done: true, response: any('r') }, TYPES).wait();
  assert.deepEqual(result, { id: 'r', address: '' });
  assert.deepEqual(requests, []);
});

test('wait() polls OperationService.Get until done', async (t) => {
  const { transport, requests } = await setup(t, {
    get: (n) => (n < 3 ? { id: 'op1' } : { id: 'op1', done: true, response: any('r') }),
  });
  assert.deepEqual(await handle(transport, {}, TYPES).wait({ pollIntervalMs: 1 }), {
    id: 'r',
    address: '',
  });
  assert.deepEqual(requests, ['get op1', 'get op1', 'get op1']);
});

test('an operation error is a YcOperationError', async (t) => {
  const info = ErrorInfo.fromPartial({ reason: 'QUOTA' });
  const { transport } = await setup(t, {
    get: () => ({
      done: true,
      error: {
        code: 8,
        message: 'quota exceeded',
        details: [
          {
            typeUrl: 'type.googleapis.com/google.rpc.ErrorInfo',
            value: ErrorInfo.encode(info).finish(),
          },
        ],
      },
    }),
  });
  await assert.rejects(handle(transport, {}, TYPES).wait(), (err) => {
    assert.ok(err instanceof YcOperationError);
    assert.equal(err.code, 8);
    assert.equal(err.message, 'quota exceeded');
    assert.equal(err.operationId, 'op1');
    assert.deepEqual(err.details[0].decoded, info);
    return true;
  });
});

test('Empty response (no response codec) → undefined; no annotation → raw Any', async (t) => {
  const { transport } = await setup(t);
  const done = { done: true, response: any('r') };
  assert.equal(await handle(transport, done, { metadata: ApiEndpoint }).wait(), undefined);
  assert.deepEqual(await handle(transport, done).wait(), any('r'));
});

test('cancel() calls OperationService.Cancel and keeps the types', async (t) => {
  const { transport, requests } = await setup(t, {
    cancel: () => ({ id: 'op1', done: true, response: any('cancelled') }),
  });
  const cancelled = await handle(transport, {}, TYPES).cancel();
  assert.deepEqual(requests, ['cancel op1']);
  assert.equal(cancelled.done, true);
  assert.deepEqual(await cancelled.wait(), { id: 'cancelled', address: '' });
});

test('wait() rejects with signal.reason', async (t) => {
  const { transport } = await setup(t, { get: () => ({ id: 'op1' }) });
  const reason = new Error('enough');
  const signal = AbortSignal.timeout(50);
  await assert.rejects(
    handle(transport, {}).wait({ signal, pollIntervalMs: 5 }),
    (err) => err instanceof DOMException && err.name === 'TimeoutError',
  );
  const ac = new AbortController();
  ac.abort(reason);
  await assert.rejects(handle(transport, {}).wait({ signal: ac.signal }), (err) => err === reason);
});

test('after close() wait() throws YcError', async (t) => {
  const { transport } = await setup(t);
  const done = handle(transport, { done: true });
  transport.close();
  await assert.rejects(
    done.wait(),
    (err) => err instanceof YcError && err.message === 'YcSdk is closed',
  );
});
