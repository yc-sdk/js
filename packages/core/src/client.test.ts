import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type {
  ServerDuplexStream,
  ServerReadableStream,
  ServerWritableStream,
  sendUnaryData,
} from '@grpc/grpc-js';
import {
  type CallOptions,
  type DeepPartial,
  type MethodDefinition,
  YcClient,
  type YcSdk,
} from '@yc-sdk/core';
import { ApiEndpoint } from './gen/endpoint/api_endpoint.js';
import {
  ApiEndpointServiceDefinition,
  type ListApiEndpointsRequest,
} from './gen/endpoint/api_endpoint_service.js';
import type { Any } from './gen/google/protobuf/any.js';
import { Operation } from './gen/operation/operation.js';
import { OperationServiceDefinition } from './gen/operation/operation_service.js';
import { EchoClient, EchoService, startServer, testSdk, unary } from './testing/server.js';

type Msg = DeepPartial<ApiEndpoint>;

async function* messages(...ids: string[]): AsyncGenerator<Msg> {
  for (const id of ids) yield { id };
}

async function ids(stream: AsyncIterable<ApiEndpoint>): Promise<string[]> {
  const out: string[] = [];
  for await (const m of stream) out.push(m.id);
  return out;
}

test('unary and the three streaming helpers', async (t) => {
  const server = await startServer([
    [
      EchoService,
      {
        unary: unary((req: ApiEndpoint) => ({ id: `u-${req.id}` })),
        serverStream: (call: ServerWritableStream<ApiEndpoint, Msg>) => {
          call.write({ id: `${call.request.id}-1` });
          call.write({ id: `${call.request.id}-2` });
          call.end();
        },
        clientStream: (
          call: ServerReadableStream<ApiEndpoint, Msg>,
          callback: sendUnaryData<Msg>,
        ) => {
          const got: string[] = [];
          call.on('data', (m: ApiEndpoint) => got.push(m.id));
          call.on('end', () => callback(null, { id: got.join('+') }));
        },
        bidiStream: (call: ServerDuplexStream<ApiEndpoint, Msg>) => {
          call.on('data', (m: ApiEndpoint) => call.write({ id: `b-${m.id}` }));
          call.on('end', () => call.end());
        },
      },
    ],
  ]);
  t.after(() => server.close());
  const sdk = testSdk(server);
  t.after(() => sdk.close());
  const client = new EchoClient(sdk);
  assert.equal((await client.echo({ id: 'x' })).id, 'u-x');
  assert.deepEqual(await ids(client.serverEcho({ id: 's' })), ['s-1', 's-2']);
  assert.equal((await client.clientEcho(messages('a', 'b'))).id, 'a+b');
  assert.deepEqual(await ids(client.bidiEcho(messages('a', 'b'))), ['b-a', 'b-b']);
});

const create: MethodDefinition<ApiEndpoint, Operation> = {
  name: 'Create',
  requestType: ApiEndpoint,
  requestStream: false,
  responseType: Operation,
  responseStream: false,
  options: {},
};
const OpsService = { name: 'Ops', fullName: 'test.Ops', methods: { create } };

class OpsClient extends YcClient {
  constructor(sdk: YcSdk) {
    super(sdk, OpsService);
  }
  create(request: Msg, options?: CallOptions) {
    return this.operation(create, request, options, {
      metadata: ApiEndpoint,
      response: ApiEndpoint,
    });
  }
  createUntyped(request: Msg) {
    return this.operation(create, request);
  }
}

const any = (id: string): Any => ({
  typeUrl: 'type.googleapis.com/yandex.cloud.endpoint.ApiEndpoint',
  value: ApiEndpoint.encode(ApiEndpoint.fromPartial({ id })).finish(),
});

async function opsServer(t: TestContext) {
  let polls = 0;
  const server = await startServer([
    [OpsService, { create: unary(() => ({ id: 'op1', metadata: any('meta') })) }],
    [
      OperationServiceDefinition,
      {
        get: unary(
          (): DeepPartial<Operation> =>
            ++polls < 2 ? { id: 'op1' } : { id: 'op1', done: true, response: any('vm') },
        ),
      },
    ],
  ]);
  t.after(() => server.close());
  return server;
}

test('operation(): a typed handle; wait() polls with pollIntervalMs from YcSdk', async (t) => {
  const sdk = testSdk(await opsServer(t));
  t.after(() => sdk.close());
  const op = await new OpsClient(sdk).create({ id: 'new' });
  assert.equal(op.id, 'op1');
  assert.equal(op.done, false);
  assert.deepEqual(op.metadata, { id: 'meta', address: '' });
  assert.deepEqual(await op.wait(), { id: 'vm', address: '' });
});

test('operation() without types: raw Any', async (t) => {
  const sdk = testSdk(await opsServer(t));
  t.after(() => sdk.close());
  const op = await new OpsClient(sdk).createUntyped({});
  // Without types metadata and response stay Any; bytes decoded from the wire are Buffers.
  const raw = ({ typeUrl, value }: Any) => ({ typeUrl, value: [...value] });
  assert.deepEqual(raw(op.metadata), raw(any('meta')));
  assert.deepEqual(raw(await op.wait()), raw(any('vm')));
});

class EndpointsClient extends YcClient {
  constructor(sdk: YcSdk) {
    super(sdk, ApiEndpointServiceDefinition);
  }
  listAll(request: DeepPartial<ListApiEndpointsRequest>) {
    return this.paginate(
      ApiEndpointServiceDefinition.methods.list,
      request,
      undefined,
      'endpoints',
    );
  }
}

test('paginate(): every item of every page', async (t) => {
  const tokens: string[] = [];
  const server = await startServer([
    [
      ApiEndpointServiceDefinition,
      {
        list: unary((req: ListApiEndpointsRequest) => {
          tokens.push(req.pageToken);
          return req.pageToken === ''
            ? { endpoints: [{ id: 'a' }, { id: 'b' }], nextPageToken: 'p2' }
            : { endpoints: [{ id: 'c' }] };
        }),
      },
    ],
  ]);
  t.after(() => server.close());
  const sdk = testSdk(server);
  t.after(() => sdk.close());
  assert.deepEqual(await ids(new EndpointsClient(sdk).listAll({ pageSize: 2n })), ['a', 'b', 'c']);
  assert.deepEqual(tokens, ['', 'p2']);
});
