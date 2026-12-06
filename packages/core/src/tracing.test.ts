import assert from 'node:assert/strict';
import { test } from 'node:test';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { YcApiError, YcError } from '@yc-sdk/core';
import { installTracing } from './testing/otel.js';
import { Tracing } from './tracing.js';

const spans = installTracing();

test('a client span with rpc attributes; the trace context goes into the headers', () => {
  const span = new Tracing().start('/yandex.cloud.compute.v1.InstanceService/Get');
  span.setAddress('compute.api.cloud.yandex.net:443');
  const headers: Record<string, string> = {};
  span.inject(headers);
  span.end();
  const [s] = spans.splice(0);
  assert.equal(s.name, 'yandex.cloud.compute.v1.InstanceService/Get');
  assert.equal(s.kind, SpanKind.CLIENT);
  assert.deepEqual(s.attributes, {
    'rpc.system': 'grpc',
    'rpc.service': 'yandex.cloud.compute.v1.InstanceService',
    'rpc.method': 'Get',
    'server.address': 'compute.api.cloud.yandex.net',
    'server.port': 443,
    'rpc.grpc.status_code': 0,
  });
  assert.equal(s.status, undefined);
  assert.ok(s.ended);
  assert.equal(headers.traceparent, `00-${s.context.traceId}-${s.context.spanId}-01`);
});

test('an address without a port: no server.port', () => {
  const span = new Tracing().start('/test.Echo/Unary');
  span.setAddress('example.net');
  span.end();
  const [s] = spans.splice(0);
  assert.equal(s.attributes['server.address'], 'example.net');
  assert.ok(!('server.port' in s.attributes));
});

test('the parent is the context active when the call starts', () => {
  const parent = trace.getTracer('test').startSpan('parent');
  context.with(trace.setSpan(context.active(), parent), () => new Tracing().start('/a.B/C').end());
  const [, child] = spans.splice(0);
  assert.equal(child.parent, parent);
});

test('errors: status ERROR; a YcApiError also sets its gRPC code', () => {
  const apiError = new YcApiError({
    code: 14,
    message: 'unavailable',
    details: [],
    requestId: 'r',
    serverTraceId: undefined,
    method: '/a.B/C',
    endpoint: 'h:1',
  });
  new Tracing().start('/a.B/C').end(apiError);
  new Tracing().start('/a.B/C').end(new Error('no token'));
  const [api, other] = spans.splice(0);
  assert.equal(api.attributes['rpc.grpc.status_code'], 14);
  assert.equal(api.status?.code, SpanStatusCode.ERROR);
  assert.equal(other.attributes['rpc.grpc.status_code'], undefined);
  assert.deepEqual(other.status, { code: SpanStatusCode.ERROR, message: 'Error: no token' });
});

test('without the module: a YcError with the install command', () => {
  assert.throws(
    () => new Tracing('@opentelemetry/api-missing'),
    (err) =>
      err instanceof YcError &&
      err.message === 'tracing: true requires @opentelemetry/api: npm i @opentelemetry/api',
  );
});
