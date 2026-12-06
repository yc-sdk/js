import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import {
  Metadata,
  type ServerDuplexStream,
  type ServerReadableStream,
  type ServerWritableStream,
  type sendUnaryData,
  status,
  type UntypedServiceImplementation,
} from '@grpc/grpc-js';
import { YcApiError } from '@yc-sdk/core';
import type { DeepPartial } from './client.js';
import type { ApiEndpoint } from './gen/endpoint/api_endpoint.js';
import { bidiStream, clientStream, serverStream } from './streams.js';
import { EchoService, startServer, testTransport } from './testing/server.js';

type Msg = DeepPartial<ApiEndpoint>;
const { serverStream: server, clientStream: client, bidiStream: bidi } = EchoService.methods;

async function setup(t: TestContext, handlers: UntypedServiceImplementation) {
  const srv = await startServer([[EchoService, handlers]]);
  t.after(() => srv.close());
  const transport = testTransport(srv);
  t.after(() => transport.close());
  return { transport, target: { service: 'test.Echo', route: { address: srv.address } } };
}

async function* messages(...ids: string[]): AsyncGenerator<Msg> {
  for (const id of ids) yield { id };
}

async function ids(stream: AsyncIterable<ApiEndpoint>): Promise<string[]> {
  const out: string[] = [];
  for await (const m of stream) out.push(m.id);
  return out;
}

test('server streaming: every response, in order', async (t) => {
  const { transport, target } = await setup(t, {
    serverStream: (call: ServerWritableStream<ApiEndpoint, Msg>) => {
      for (const n of [1, 2, 3]) call.write({ id: `${call.request.id}-${n}` });
      call.end();
    },
  });
  assert.deepEqual(await ids(serverStream(transport, target, server, { id: 'r' })), [
    'r-1',
    'r-2',
    'r-3',
  ]);
});

test('server streaming: an error after some responses is a YcApiError; no retries', async (t) => {
  let attempts = 0;
  const { transport, target } = await setup(t, {
    serverStream: (call: ServerWritableStream<ApiEndpoint, Msg>) => {
      attempts++;
      call.write({ id: 'first' });
      call.emit('error', { code: status.UNAVAILABLE, details: 'gone' });
    },
  });
  const received: string[] = [];
  await assert.rejects(
    (async () => {
      for await (const m of serverStream(transport, target, server, {})) received.push(m.id);
    })(),
    (err) =>
      err instanceof YcApiError &&
      err.codeName === 'UNAVAILABLE' &&
      err.method === '/test.Echo/ServerStream',
  );
  assert.deepEqual(received, ['first']);
  assert.equal(attempts, 1);
});

test('server streaming: break cancels the call, quietly', async (t) => {
  const { promise: cancelled, resolve } = Promise.withResolvers<void>();
  const { transport, target } = await setup(t, {
    serverStream: async (call: ServerWritableStream<ApiEndpoint, Msg>) => {
      call.on('cancelled', resolve);
      for (let n = 0; !call.cancelled; n++) {
        call.write({ id: String(n) });
        await setTimeout(5);
      }
    },
  });
  const received: string[] = [];
  for await (const m of serverStream(transport, target, server, {})) {
    received.push(m.id);
    if (received.length === 2) break;
  }
  await cancelled;
  assert.deepEqual(received, ['0', '1']);
});

test('server streaming: an aborted signal rejects with signal.reason', async (t) => {
  const { transport, target } = await setup(t, {
    serverStream: (call: ServerWritableStream<ApiEndpoint, Msg>) => call.write({ id: 'first' }),
  });
  const ac = new AbortController();
  const reason = new Error('stop');
  await assert.rejects(
    (async () => {
      for await (const _ of serverStream(transport, target, server, {}, { signal: ac.signal }))
        ac.abort(reason);
    })(),
    (err) => err === reason,
  );
});

test('client streaming: requests are written with backpressure', async (t) => {
  const total = 100;
  let pulled = 0;
  let pulledWhilePaused = 0;
  const { transport, target } = await setup(t, {
    clientStream: async (
      call: ServerReadableStream<ApiEndpoint, Msg>,
      callback: sendUnaryData<Msg>,
    ) => {
      let count = 0;
      call.on('data', () => count++);
      call.on('end', () => callback(null, { id: String(count) }));
      call.pause();
      await setTimeout(300);
      pulledWhilePaused = pulled;
      call.resume();
    },
  });
  async function* requests(): AsyncGenerator<Msg> {
    for (let i = 0; i < total; i++) {
      pulled++;
      yield { id: String(i), address: 'x'.repeat(100_000) };
    }
  }
  const response = await clientStream(transport, target, client, requests());
  assert.equal(response.id, String(total));
  assert.ok(
    pulledWhilePaused < total,
    `${pulledWhilePaused} of ${total} pulled while the server was paused`,
  );
});

test('client streaming: an error of the request iterator cancels the call and comes out as is', async (t) => {
  const { promise: cancelled, resolve } = Promise.withResolvers<void>();
  const { transport, target } = await setup(t, {
    clientStream: (call: ServerReadableStream<ApiEndpoint, Msg>) => {
      call.on('cancelled', resolve);
      call.on('data', () => {});
    },
  });
  const bad = new Error('bad input');
  async function* requests(): AsyncGenerator<Msg> {
    yield { id: 'one' };
    await setTimeout(50);
    throw bad;
  }
  await assert.rejects(clientStream(transport, target, client, requests()), (err) => err === bad);
  await cancelled;
});

test('bidi: responses arrive while requests are still being written', async (t) => {
  const { transport, target } = await setup(t, {
    bidiStream: (call: ServerDuplexStream<ApiEndpoint, Msg>) => {
      call.on('data', (m: ApiEndpoint) => call.write({ id: `echo-${m.id}` }));
      call.on('end', () => call.end());
    },
  });
  const { promise: gotFirst, resolve } = Promise.withResolvers<void>();
  async function* requests(): AsyncGenerator<Msg> {
    yield { id: 'a' };
    await gotFirst; // the second request waits for the first response
    yield { id: 'b' };
  }
  const received: string[] = [];
  for await (const m of bidiStream(transport, target, bidi, requests())) {
    received.push(m.id);
    resolve();
  }
  assert.deepEqual(received, ['echo-a', 'echo-b']);
});

test('bidi: an error of the request iterator comes out as is', async (t) => {
  const { transport, target } = await setup(t, {
    bidiStream: (call: ServerDuplexStream<ApiEndpoint, Msg>) => call.on('data', () => {}),
  });
  const bad = new Error('bad input');
  async function* requests(): AsyncGenerator<Msg> {
    yield { id: 'one' };
    throw bad;
  }
  await assert.rejects(ids(bidiStream(transport, target, bidi, requests())), (err) => err === bad);
});

test('client streaming: the response and server errors', async (t) => {
  const { transport, target } = await setup(t, {
    clientStream: (call: ServerReadableStream<ApiEndpoint, Msg>, callback: sendUnaryData<Msg>) => {
      const got: string[] = [];
      call.on('data', (m: ApiEndpoint) => got.push(m.id));
      call.on('end', () =>
        got.includes('fail')
          ? callback({ code: status.INVALID_ARGUMENT, details: 'no' })
          : callback(null, { id: got.join(',') }),
      );
    },
  });
  assert.equal((await clientStream(transport, target, client, messages('a', 'b'))).id, 'a,b');
  await assert.rejects(
    clientStream(transport, target, client, messages('fail')),
    (err) => err instanceof YcApiError && err.codeName === 'INVALID_ARGUMENT',
  );
});

/** A request source that yields one item, then blocks in next() until return() is called. */
function blockingRequests(): { source: AsyncIterable<Msg>; returned: Promise<void> } {
  const { promise: returned, resolve } = Promise.withResolvers<void>();
  let first = true;
  const iterator: AsyncIterator<Msg> = {
    next: () => {
      if (!first) return new Promise(() => {});
      first = false;
      return Promise.resolve({ done: false, value: { id: 'one' } });
    },
    return: () => {
      resolve();
      return Promise.resolve({ done: true, value: undefined });
    },
  };
  return { source: { [Symbol.asyncIterator]: () => iterator }, returned };
}

test('bidi: a consumer break releases a request iterator blocked in next()', async (t) => {
  const { transport, target } = await setup(t, {
    bidiStream: (call: ServerDuplexStream<ApiEndpoint, Msg>) => {
      call.on('data', (m: ApiEndpoint) => call.write({ id: `echo-${m.id}` }));
    },
  });
  const { source, returned } = blockingRequests();
  for await (const _ of bidiStream(transport, target, bidi, source)) break;
  await returned;
});

test('client streaming: an early server response releases a blocked request iterator', async (t) => {
  const { transport, target } = await setup(t, {
    clientStream: (call: ServerReadableStream<ApiEndpoint, Msg>, callback: sendUnaryData<Msg>) => {
      call.on('data', () => callback(null, { id: 'early' }));
    },
  });
  const { source, returned } = blockingRequests();
  assert.equal((await clientStream(transport, target, client, source)).id, 'early');
  await returned;
});

test('bidi: a synchronous failure to create the request ends the call', async (t) => {
  const { transport, target } = await setup(t, {});
  const boom = new Error('boom');
  const ended: unknown[] = [];
  const failing = {
    start: async (...args: Parameters<typeof transport.start>) => {
      const call = await transport.start(...args);
      call.client.makeBidiStreamRequest = () => {
        throw boom;
      };
      const done = call.done.bind(call);
      call.done = (error?: unknown) => {
        ended.push(error);
        done(error);
      };
      return call;
    },
  } as unknown as typeof transport;
  await assert.rejects(ids(bidiStream(failing, target, bidi, messages('a'))), (e) => e === boom);
  assert.deepEqual(ended, [boom]);
});

test('server streaming: onHeader and onTrailer; an exception from them is the stream error', async (t) => {
  const { transport, target } = await setup(t, {
    serverStream: (call: ServerWritableStream<ApiEndpoint, Msg>) => {
      const headers = new Metadata();
      headers.set('x-header', 'h');
      call.sendMetadata(headers);
      call.write({ id: 'one' });
      const trailers = new Metadata();
      trailers.set('x-trailer', 't');
      call.end(trailers);
    },
  });
  const seen: string[] = [];
  const got = await ids(
    serverStream(
      transport,
      target,
      server,
      {},
      {
        onHeader: (h) => seen.push(`header ${h['x-header']}`),
        onTrailer: (tr) => seen.push(`trailer ${tr['x-trailer']}`),
      },
    ),
  );
  assert.deepEqual(got, ['one']);
  // Both have run by the time the stream ends.
  assert.deepEqual(seen, ['header h', 'trailer t']);

  const boom = new Error('boom');
  const fail = () => {
    throw boom;
  };
  await assert.rejects(
    ids(serverStream(transport, target, server, {}, { onTrailer: fail })),
    (e) => e === boom,
  );
});
