import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Metadata, type ServiceError } from '@grpc/grpc-js';
import { YcApiError, YcCredentialsError, YcError, YcOperationError } from '@yc-sdk/core';
import { decodeDetails, toApiError } from './errors.js';
import { ErrorInfo } from './gen/google/rpc/error_details.js';
import { Status } from './gen/google/rpc/status.js';

test('YcError is an Error with its own name and a cause', () => {
  const cause = new Error('root');
  const err = new YcError('boom', { cause });
  assert.ok(err instanceof Error);
  assert.ok(err instanceof YcError);
  assert.equal(err.name, 'YcError');
  assert.equal(err.message, 'boom');
  assert.equal(err.cause, cause);
});

test('subclasses keep their names and extend YcError', () => {
  const cred = new YcCredentialsError('no token', { cause: 'x' });
  const op = new YcOperationError({ code: 9, message: 'failed', details: [], operationId: 'op1' });
  assert.ok(cred instanceof YcError && op instanceof YcError);
  assert.equal(cred.name, 'YcCredentialsError');
  assert.equal(op.name, 'YcOperationError');
  assert.equal(op.operationId, 'op1');
});

const info = ErrorInfo.fromPartial({ reason: 'QUOTA', domain: 'compute', metadata: { k: 'v' } });

function serviceError(trailers: Metadata): ServiceError {
  return Object.assign(new Error('5 NOT_FOUND: no such instance'), {
    code: 5,
    details: 'no such instance',
    metadata: trailers,
  });
}

test('toApiError maps status, trailers and details', () => {
  const trailers = new Metadata();
  const status = Status.fromPartial({
    code: 5,
    message: 'no such instance',
    details: [
      {
        typeUrl: 'type.googleapis.com/google.rpc.ErrorInfo',
        value: ErrorInfo.encode(info).finish(),
      },
      { typeUrl: 'type.googleapis.com/x.Unknown', value: new Uint8Array([1, 2]) },
    ],
  });
  trailers.set('grpc-status-details-bin', Buffer.from(Status.encode(status).finish()));
  trailers.set('x-server-trace-id', 'trailer-trace');
  const err = toApiError(serviceError(trailers), {
    requestId: 'req-1',
    method: '/yandex.cloud.compute.v1.InstanceService/Get',
    endpoint: 'compute.api.cloud.yandex.net:443',
  });
  assert.ok(err instanceof YcApiError && err instanceof YcError);
  assert.equal(err.name, 'YcApiError');
  assert.equal(err.code, 5);
  assert.equal(err.codeName, 'NOT_FOUND');
  assert.equal(err.message, 'no such instance');
  assert.equal(err.requestId, 'req-1');
  assert.equal(err.serverTraceId, 'trailer-trace');
  assert.equal(err.method, '/yandex.cloud.compute.v1.InstanceService/Get');
  assert.equal(err.endpoint, 'compute.api.cloud.yandex.net:443');
  assert.equal(err.details[0].typeUrl, 'type.googleapis.com/google.rpc.ErrorInfo');
  assert.deepEqual(err.details[0].decoded, info);
  assert.equal(err.details[1].decoded, undefined);
  assert.deepEqual([...err.details[1].value], [1, 2]);
});

test('a header trace id wins; a broken details trailer leaves details empty', () => {
  const trailers = new Metadata();
  trailers.set('grpc-status-details-bin', Buffer.from([0xff, 0xff, 0xff]));
  trailers.set('x-server-trace-id', 'trailer-trace');
  const err = toApiError(serviceError(trailers), {
    requestId: 'r',
    method: '/a.B/C',
    endpoint: 'h:1',
    serverTraceId: 'header-trace',
  });
  assert.equal(err.serverTraceId, 'header-trace');
  assert.deepEqual(err.details, []);
});

test('a known detail that fails to decode stays raw', () => {
  const [detail] = decodeDetails([
    { typeUrl: 'type.googleapis.com/google.rpc.ErrorInfo', value: new Uint8Array([0xff]) },
  ]);
  assert.equal(detail.decoded, undefined);
});
