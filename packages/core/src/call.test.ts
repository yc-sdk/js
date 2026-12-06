import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import {
  Metadata,
  type ServerUnaryCall,
  type ServerWritableStream,
  type sendUnaryData,
  status,
} from '@grpc/grpc-js';
import { iamToken, YcApiError, YcCredentialsError, YcError } from '@yc-sdk/core';
import type { Target } from './call.js';
import type { ApiEndpoint } from './gen/endpoint/api_endpoint.js';
import { ApiEndpointServiceDefinition } from './gen/endpoint/api_endpoint_service.js';
import { ErrorInfo } from './gen/google/rpc/error_details.js';
import { Status } from './gen/google/rpc/status.js';
import { IamTokenServiceDefinition } from './gen/iam/v1/iam_token_service.js';
import { OperationServiceDefinition } from './gen/operation/operation_service.js';
import { installTracing } from './testing/otel.js';
import {
  certs,
  EchoClient,
  EchoService,
  startServer,
  type TestServer,
  testSdk,
  testTransport,
  unary,
} from './testing/server.js';
import { Tracing } from './tracing.js';

const spans = installTracing();
const ECHO: Target = { service: 'test.Echo', route: { id: 'unused' } };
const echo = EchoService.methods.unary;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FAST = { initialBackoffMs: 1, maxBackoffMs: 1 };

/** An Echo server whose unary handler is `handler`; closed after the test. */
async function echoServer(
  t: TestContext,
  handler: (req: ApiEndpoint, call: ServerUnaryCall<ApiEndpoint, ApiEndpoint>) => unknown,
  options?: { mtls?: boolean },
): Promise<TestServer> {
  const server = await startServer(
    [
      [
        EchoService,
        {
          unary: unary<ApiEndpoint, ApiEndpoint>(
            async (req, call) => (await handler(req, call)) ?? req,
          ),
        },
      ],
    ],
    options,
  );
  t.after(() => server.close());
  return server;
}

const headersOf = (call: ServerUnaryCall<unknown, unknown>) =>
  Object.fromEntries(Object.entries(call.metadata.getMap()).map(([k, v]) => [k, String(v)]));

test('unary: response, headers, ids and the token', async (t) => {
  const seen: Record<string, string>[] = [];
  const server = await echoServer(t, (_req, call) => {
    seen.push(headersOf(call));
  });
  const transport = testTransport(server, {
    headers: { 'X-Sdk': 'sdk', 'X-Both': 'sdk', Authorization: 'ignored' },
  });
  t.after(() => transport.close());
  const target = { service: 'test.Echo', route: { address: server.address } };

  assert.deepEqual(await transport.unary(target, echo, { id: 'ping' }), {
    id: 'ping',
    address: '',
  });
  await transport.unary(
    target,
    echo,
    {},
    {
      headers: { 'X-Both': 'call', 'X-Request-Id': 'my-request', Authorization: 'ignored' },
      idempotencyKey: 'my-key',
    },
  );

  const [first, second] = seen;
  assert.equal(first.authorization, 'Bearer test-token');
  assert.equal(first['x-sdk'], 'sdk');
  assert.equal(first['x-both'], 'sdk');
  assert.match(first['x-request-id'], UUID);
  assert.match(first['x-client-trace-id'], UUID);
  assert.match(first['idempotency-key'], UUID);
  assert.equal(second.authorization, 'Bearer test-token');
  assert.equal(second['x-both'], 'call');
  assert.equal(second['x-request-id'], 'my-request');
  assert.equal(second['idempotency-key'], 'my-key');
});

test('endpoint and IAM token methods are called without a token', async (t) => {
  const seen: (string | undefined)[] = [];
  const record = unary((_req, call: ServerUnaryCall<unknown, unknown>) => {
    seen.push(headersOf(call).authorization);
    return {};
  });
  const server = await startServer([
    [ApiEndpointServiceDefinition, { list: record }],
    [IamTokenServiceDefinition, { create: record }],
  ]);
  t.after(() => server.close());
  const transport = testTransport(server, {
    credentials: { getToken: () => Promise.reject(new Error('must not be called')) },
  });
  t.after(() => transport.close());
  const route = { address: server.address };
  await transport.unary(
    { service: ApiEndpointServiceDefinition.fullName, route },
    ApiEndpointServiceDefinition.methods.list,
    {},
  );
  await transport.unary(
    { service: IamTokenServiceDefinition.fullName, route },
    IamTokenServiceDefinition.methods.create,
    { jwt: 'jwt' },
  );
  assert.deepEqual(seen, [undefined, undefined]);
});

test('every retry attempt sends the same ids', async (t) => {
  const seen: Record<string, string>[] = [];
  const server = await echoServer(t, (_req, call) => {
    seen.push(headersOf(call));
    if (seen.length < 3) throw { code: status.UNAVAILABLE, details: 'try again' };
  });
  const transport = testTransport(server, { retry: { methods: { 'test.Echo': FAST } } });
  t.after(() => transport.close());
  await transport.unary({ ...ECHO, route: { address: server.address } }, echo, {});
  assert.equal(seen.length, 3);
  for (const key of ['x-request-id', 'x-client-trace-id', 'idempotency-key']) {
    assert.equal(new Set(seen.map((h) => h[key])).size, 1, key);
  }
});

test('retries follow codes and per-method config', async (t) => {
  let attempts = 0;
  let code: number = status.INTERNAL;
  const server = await echoServer(t, () => {
    attempts++;
    throw { code, details: 'fail' };
  });
  const transport = testTransport(server, {
    retry: {
      throttling: 'persistent',
      methods: {
        'test.Echo': { ...FAST, maxAttempts: 7 },
        'test.Echo/Unary': { codes: ['INTERNAL'] },
      },
    },
  });
  t.after(() => transport.close());
  const call = () => transport.unary({ ...ECHO, route: { address: server.address } }, echo, {});

  await assert.rejects(call(), YcApiError);
  assert.equal(attempts, 7, 'INTERNAL is retried, past the default limit of 5 attempts');
  attempts = 0;
  code = status.UNAVAILABLE;
  await assert.rejects(call(), YcApiError);
  assert.equal(attempts, 1, 'UNAVAILABLE is not in codes of the method');

  const once = testTransport(server, { retry: { methods: { 'test.Echo': { maxAttempts: 1 } } } });
  t.after(() => once.close());
  attempts = 0;
  await assert.rejects(once.unary({ ...ECHO, route: { address: server.address } }, echo, {}));
  assert.equal(attempts, 1, 'maxAttempts: 1 disables retries');
});

test('the retry budget runs out', async (t) => {
  // grpc-js keeps the budget per target address for the whole process, so each mode gets its own server.
  const attemptsPerCall = async (throttling: 'temporary' | 'persistent') => {
    let attempts = 0;
    const server = await echoServer(t, () => {
      attempts++;
      throw { code: status.UNAVAILABLE, details: 'down' };
    });
    const transport = testTransport(server, {
      retry: { throttling, methods: { 'test.Echo': FAST } },
    });
    t.after(() => transport.close());
    const result = [];
    for (let i = 0; i < 2; i++) {
      attempts = 0;
      await assert.rejects(
        transport.unary({ ...ECHO, route: { address: server.address } }, echo, {}),
      );
      result.push(attempts);
    }
    return result;
  };
  // 6 tokens, each failed attempt takes one; no retries once 3 or fewer are left.
  assert.deepEqual(await attemptsPerCall('temporary'), [3, 1]);
  assert.deepEqual(await attemptsPerCall('persistent'), [4, 4]);
});

test('a stream call to the same address does not lift the retry budget of unary calls', async (t) => {
  let attempts = 0;
  const server = await startServer([
    [
      EchoService,
      {
        unary: unary<ApiEndpoint, ApiEndpoint>(() => {
          attempts++;
          throw { code: status.UNAVAILABLE, details: 'down' };
        }),
        serverStream: (call: ServerWritableStream<ApiEndpoint, ApiEndpoint>) => call.end(),
      },
    ],
  ]);
  t.after(() => server.close());
  const sdk = testSdk(server, {
    retry: { throttling: 'temporary', methods: { 'test.Echo': FAST } },
  });
  t.after(() => sdk.close());
  const client = new EchoClient(sdk);
  const result = [];
  for (let i = 0; i < 4; i++) {
    if (i === 2) for await (const _ of client.serverEcho({})); // resolves the stream channel
    attempts = 0;
    await assert.rejects(client.echo({}));
    result.push(attempts);
  }
  assert.deepEqual(result, [3, 1, 1, 1]);
});

test('timeoutMs is a deadline: DEADLINE_EXCEEDED', async (t) => {
  const server = await echoServer(t, () => setTimeout(500));
  const transport = testTransport(server);
  t.after(() => transport.close());
  await assert.rejects(
    transport.unary({ ...ECHO, route: { address: server.address } }, echo, {}, { timeoutMs: 50 }),
    (err) => err instanceof YcApiError && err.codeName === 'DEADLINE_EXCEEDED',
  );
});

test('internal calls get a 30 s deadline', async (t) => {
  let deadline: Date | number = 0;
  const server = await startServer([
    [
      OperationServiceDefinition,
      {
        get: unary((_req, call: ServerUnaryCall<unknown, unknown>) => {
          deadline = call.getDeadline();
          return { id: 'op1', done: true };
        }),
      },
    ],
  ]);
  t.after(() => server.close());
  const transport = testTransport(server);
  t.after(() => transport.close());
  const op = await transport.internal(
    OperationServiceDefinition,
    OperationServiceDefinition.methods.get,
    {
      operationId: 'op1',
    },
  );
  assert.equal(op.id, 'op1');
  const left = Number(deadline) - Date.now();
  assert.ok(left > 25_000 && left <= 30_000, `deadline in ${left} ms`);
});

test('an aborted signal rejects with signal.reason, unwrapped', async (t) => {
  let calls = 0;
  const server = await echoServer(t, async () => {
    calls++;
    await setTimeout(500);
  });
  const transport = testTransport(server);
  t.after(() => transport.close());
  const target = { ...ECHO, route: { address: server.address } };
  const reason = new Error('stop');

  await assert.rejects(
    transport.unary(target, echo, {}, { signal: AbortSignal.abort(reason) }),
    (err) => err === reason,
  );
  assert.equal(calls, 0);

  const ac = new AbortController();
  const pending = transport.unary(target, echo, {}, { signal: ac.signal });
  await setTimeout(100);
  ac.abort(reason);
  await assert.rejects(pending, (err) => err === reason);

  await assert.rejects(
    transport.unary(target, echo, {}, { signal: AbortSignal.timeout(50) }),
    (err) => err instanceof DOMException && err.name === 'TimeoutError',
  );
});

test('an abort while the token is being fetched stops the call', async (t) => {
  let calls = 0;
  const server = await echoServer(t, () => {
    calls++;
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // A provider that ignores the signal.
  const transport = testTransport(server, {
    credentials: { getToken: () => gate.then(() => 'late-token') },
  });
  t.after(() => transport.close());
  const ac = new AbortController();
  const reason = new Error('stop');
  const pending = transport.unary(
    { ...ECHO, route: { address: server.address } },
    echo,
    {},
    { signal: ac.signal },
  );
  await setTimeout(50);
  ac.abort(reason);
  release();
  await assert.rejects(pending, (err) => err === reason);
  await setTimeout(100);
  assert.equal(calls, 0);
});

test('a server error is a YcApiError with details, ids and the trace id', async (t) => {
  const info = ErrorInfo.fromPartial({ reason: 'QUOTA_EXCEEDED', domain: 'test' });
  const trailers = (traceId?: string) => {
    const md = new Metadata();
    const details = Status.fromPartial({
      code: status.RESOURCE_EXHAUSTED,
      message: 'quota',
      details: [
        {
          typeUrl: 'type.googleapis.com/google.rpc.ErrorInfo',
          value: ErrorInfo.encode(info).finish(),
        },
      ],
    });
    md.set('grpc-status-details-bin', Buffer.from(Status.encode(details).finish()));
    if (traceId) md.set('x-server-trace-id', traceId);
    return md;
  };
  const server = await echoServer(t, (req, call) => {
    if (req.id === 'header') {
      const md = new Metadata();
      md.set('x-server-trace-id', 'from-header');
      call.sendMetadata(md);
    }
    throw {
      code: status.RESOURCE_EXHAUSTED,
      details: 'quota',
      metadata: trailers(req.id === 'trailer' ? 'from-trailer' : undefined),
    };
  });
  const transport = testTransport(server);
  t.after(() => transport.close());
  const target = { ...ECHO, route: { address: server.address } };

  const fromHeader = await transport
    .unary(target, echo, { id: 'header' }, { headers: { 'x-request-id': 'req-1' } })
    .catch((e) => e);
  assert.ok(fromHeader instanceof YcApiError);
  assert.equal(fromHeader.code, status.RESOURCE_EXHAUSTED);
  assert.equal(fromHeader.codeName, 'RESOURCE_EXHAUSTED');
  assert.equal(fromHeader.message, 'quota');
  assert.equal(fromHeader.requestId, 'req-1');
  assert.equal(fromHeader.serverTraceId, 'from-header');
  assert.equal(fromHeader.method, '/test.Echo/Unary');
  assert.equal(fromHeader.endpoint, server.address);
  assert.deepEqual(fromHeader.details[0].decoded, info);

  const fromTrailer = await transport.unary(target, echo, { id: 'trailer' }).catch((e) => e);
  assert.equal(fromTrailer.serverTraceId, 'from-trailer');
  assert.match(fromTrailer.requestId, UUID);
});

test('a credentials failure is a YcCredentialsError with the cause', async (t) => {
  const server = await echoServer(t, () => undefined);
  const cause = new Error('no token today');
  const transport = testTransport(server, {
    credentials: { getToken: () => Promise.reject(cause) },
  });
  t.after(() => transport.close());
  await assert.rejects(
    transport.unary({ ...ECHO, route: { address: server.address } }, echo, {}),
    (err) => err instanceof YcCredentialsError && err.cause === cause,
  );
});

test('mTLS: the client certificate from tls config', async (t) => {
  const server = await echoServer(t, () => undefined, { mtls: true });
  const target = { ...ECHO, route: { address: server.address } };
  const mtls = testTransport(server, {
    tls: { rootCerts: certs.ca, privateKey: certs.clientKey, certChain: certs.clientCert },
  });
  t.after(() => mtls.close());
  assert.equal((await mtls.unary(target, echo, { id: 'm' })).id, 'm');

  const plain = testTransport(server);
  t.after(() => plain.close());
  await assert.rejects(plain.unary(target, echo, {}, { timeoutMs: 1000 }), YcApiError);
});

test('user unary calls wait for the server; without waitForReady a call fails fast', async (t) => {
  const probe = await startServer([]);
  probe.close();
  const address = probe.address;
  const port = Number(address.split(':')[1]);
  const transport = testTransport({ address, close() {} });
  t.after(() => transport.close());
  const target = { ...ECHO, route: { address } };

  const started = Date.now();
  await assert.rejects(
    transport.unary(target, echo, {}, {}, { waitForReady: false, deadlineMs: 10_000 }),
    (err) => err instanceof YcApiError && err.codeName === 'UNAVAILABLE',
  );
  assert.ok(Date.now() - started < 5000);

  const waiting = transport.unary(target, echo, { id: 'late' }, { timeoutMs: 10_000 });
  await setTimeout(300);
  const server = await startServer([[EchoService, { unary: unary((req: ApiEndpoint) => req) }]], {
    port,
  });
  t.after(() => server.close());
  assert.equal((await waiting).id, 'late');
});

test('tracing: a span per call, the trace context in the metadata', async (t) => {
  let traceparent = '';
  const server = await echoServer(t, (_req, call) => {
    traceparent = headersOf(call).traceparent;
  });
  const transport = testTransport(server, { tracing: new Tracing() });
  t.after(() => transport.close());
  spans.length = 0;
  await transport.unary({ ...ECHO, route: { address: server.address } }, echo, {});
  const [span] = spans;
  assert.equal(span.name, 'test.Echo/Unary');
  assert.equal(span.attributes['server.address'], 'localhost');
  assert.equal(span.attributes['rpc.grpc.status_code'], 0);
  assert.equal(traceparent, `00-${span.context.traceId}-${span.context.spanId}-01`);
});

test('after close() calls throw YcError', async (t) => {
  const server = await echoServer(t, () => undefined);
  const transport = testTransport(server);
  transport.close();
  await assert.rejects(
    transport.unary({ ...ECHO, route: { address: server.address } }, echo, {}),
    (err) => err instanceof YcError && err.message === 'YcSdk is closed',
  );
});

test('a static token provider from the public API', async (t) => {
  const server = await echoServer(t, (_req, call) => ({ id: headersOf(call).authorization }));
  const transport = testTransport(server, { credentials: iamToken('static') });
  t.after(() => transport.close());
  const res = await transport.unary({ ...ECHO, route: { address: server.address } }, echo, {});
  assert.equal(res.id, 'Bearer static');
});

test('onHeader and onTrailer: the response metadata, before the call settles', async (t) => {
  const server = await startServer([
    [
      EchoService,
      {
        unary: (
          call: ServerUnaryCall<ApiEndpoint, ApiEndpoint>,
          callback: sendUnaryData<ApiEndpoint>,
        ) => {
          const headers = new Metadata();
          headers.add('x-multi', 'a');
          headers.add('x-multi', 'b');
          headers.set('x-data-bin', Buffer.from([1, 2, 3]));
          call.sendMetadata(headers);
          const trailers = new Metadata();
          trailers.set('x-trailer', call.request.id);
          if (call.request.id === 'fail') {
            callback({ code: status.NOT_FOUND, details: 'no', metadata: trailers });
          } else {
            callback(null, call.request, trailers);
          }
        },
      },
    ],
  ]);
  t.after(() => server.close());
  const transport = testTransport(server);
  t.after(() => transport.close());
  const target = { ...ECHO, route: { address: server.address } };
  const seen: string[] = [];
  const options = {
    onHeader: (h: Record<string, string>) => seen.push(`header ${h['x-multi']} ${h['x-data-bin']}`),
    onTrailer: (tr: Record<string, string>) => seen.push(`trailer ${tr['x-trailer']}`),
  };

  await transport.unary(target, echo, { id: 'ok' }, options);
  seen.push('resolved');
  await transport.unary(target, echo, { id: 'fail' }, options).catch(() => seen.push('rejected'));

  // Repeated values joined, binary values in base64 ([1, 2, 3] → AQID); trailers before the result.
  assert.deepEqual(seen, [
    'header a, b AQID',
    'trailer ok',
    'resolved',
    'header a, b AQID',
    'trailer fail',
    'rejected',
  ]);
});

test('an exception from onHeader or onTrailer cancels the call and becomes its error', async (t) => {
  const server = await echoServer(t, () => undefined);
  const transport = testTransport(server);
  t.after(() => transport.close());
  const target = { ...ECHO, route: { address: server.address } };
  const boom = new Error('boom');
  const fail = () => {
    throw boom;
  };

  await assert.rejects(transport.unary(target, echo, {}, { onHeader: fail }), (e) => e === boom);
  await assert.rejects(transport.unary(target, echo, {}, { onTrailer: fail }), (e) => e === boom);
});
