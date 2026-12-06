import { once } from 'node:events';
import type { ClientReadableStream, ClientWritableStream } from '@grpc/grpc-js';
import {
  type Call,
  deserialize,
  serialize,
  type Target,
  type Transport,
  USER_STREAM,
} from './call.js';
import type { CallOptions, DeepPartial, MethodDefinition } from './client.js';

// Streaming calls go over the streaming channel: no retries, no waitForReady (spec §7.1).

export async function* serverStream<Req, Res>(
  transport: Transport,
  target: Target,
  m: MethodDefinition<Req, Res>,
  request: DeepPartial<Req>,
  options: CallOptions = {},
): AsyncGenerator<Res> {
  const call = await transport.start(target, m, 'stream', options, USER_STREAM);
  let stream: ClientReadableStream<Res>;
  try {
    stream = call.client.makeServerStreamRequest(
      call.path,
      serialize(m),
      deserialize(m),
      m.requestType.fromPartial(request),
      call.metadata,
      call.options,
    );
  } catch (err) {
    call.done(err);
    throw err;
  }
  yield* read(call, stream);
}

export async function clientStream<Req, Res>(
  transport: Transport,
  target: Target,
  m: MethodDefinition<Req, Res>,
  requests: AsyncIterable<DeepPartial<Req>>,
  options: CallOptions = {},
): Promise<Res> {
  const call = await transport.start(target, m, 'stream', options, USER_STREAM);
  const ended = new AbortController();
  let failure: { error: unknown } | undefined;
  try {
    const response = await new Promise<Res>((resolve, reject) => {
      const stream = call.client.makeClientStreamRequest(
        call.path,
        serialize(m),
        deserialize(m),
        call.metadata,
        call.options,
        (err, value) => (err ? reject(err) : resolve(value as Res)),
      );
      call.watch(stream);
      write(m, requests, stream, ended.signal).catch((error) => {
        failure = { error };
        stream.cancel();
      });
    });
    call.done();
    return response;
  } catch (err) {
    const error = failure ? failure.error : call.error(err);
    call.done(error);
    throw error;
  } finally {
    ended.abort();
  }
}

export async function* bidiStream<Req, Res>(
  transport: Transport,
  target: Target,
  m: MethodDefinition<Req, Res>,
  requests: AsyncIterable<DeepPartial<Req>>,
  options: CallOptions = {},
): AsyncGenerator<Res> {
  const call = await transport.start(target, m, 'stream', options, USER_STREAM);
  const stream = call.client.makeBidiStreamRequest(
    call.path,
    serialize(m),
    deserialize(m),
    call.metadata,
    call.options,
  );
  const ended = new AbortController();
  let failure: { error: unknown } | undefined;
  // Requests are written concurrently with reading the responses.
  write(m, requests, stream, ended.signal).catch((error) => {
    failure = { error };
    stream.cancel();
  });
  try {
    yield* read(call, stream, () => failure);
  } finally {
    ended.abort();
  }
}

/**
 * Responses as an async generator. If the consumer stops early (`break`), the call is cancelled and
 * the resulting CANCELLED stays inside. `failure` is a request-writing error, which wins over the
 * CANCELLED it caused.
 */
async function* read<Res>(
  call: Call,
  stream: ClientReadableStream<Res>,
  failure: () => { error: unknown } | undefined = () => undefined,
): AsyncGenerator<Res> {
  call.watch(stream);
  let settled = false;
  try {
    for await (const message of stream) yield message as Res;
    settled = true;
    call.done();
  } catch (err) {
    settled = true;
    const box = failure();
    const error = box ? box.error : call.error(err);
    call.done(error);
    throw error;
  } finally {
    if (!settled) {
      // The consumer stopped early: the CANCELLED that cancel() causes must not escape as an 'error'.
      stream.on('error', () => {});
      stream.cancel();
      call.done();
    }
  }
}

/** Writes the caller's requests with backpressure, then half-closes. Stops once the call ends. */
async function write<Req>(
  m: MethodDefinition<Req, unknown>,
  requests: AsyncIterable<DeepPartial<Req>>,
  stream: ClientWritableStream<Req>,
  ended: AbortSignal,
): Promise<void> {
  for await (const request of requests) {
    if (ended.aborted) return;
    if (!stream.write(m.requestType.fromPartial(request))) {
      try {
        await once(stream, 'drain', { signal: ended });
      } catch {
        return;
      }
    }
  }
  if (!ended.aborted) stream.end();
}
