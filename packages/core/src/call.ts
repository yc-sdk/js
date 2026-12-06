import { randomUUID } from 'node:crypto';
import {
  type Client,
  type CallOptions as GrpcCallOptions,
  Metadata,
  type ServiceError,
  type StatusObject,
} from '@grpc/grpc-js';
import { INTERNAL_TIMEOUT_MS } from './async.js';
import type { ChannelKind, Channels } from './channels.js';
import type { CallOptions, DeepPartial, MethodDefinition, ServiceDefinition } from './client.js';
import type { CredentialsProvider } from './credentials/provider.js';
import type { Resolver, Route } from './endpoints.js';
import { toApiError, YcCredentialsError, YcError } from './errors.js';
import type { CallSpan, Tracing } from './tracing.js';

/** The service (`fullName`) and the route of a call. */
export interface Target {
  service: string;
  route: Route;
}

/** How the SDK runs a call, on top of the caller's `CallOptions`. */
export interface CallFlags {
  waitForReady: boolean;
  /** Deadline when `timeoutMs` is not set. */
  deadlineMs?: number;
}

export const USER_UNARY: CallFlags = { waitForReady: true };
export const USER_STREAM: CallFlags = { waitForReady: false };

export interface TransportOptions {
  channels: Channels;
  resolver: Resolver;
  credentials: CredentialsProvider;
  /** `headers` of `YcSdkConfig`, normalized. */
  headers: Record<string, string>;
  tracing?: Tracing;
}

/** Header keys in lower case, without `authorization` (the SDK sets it). */
export function normalizeHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (name !== 'authorization') out[name] = value;
  }
  return out;
}

// Getting a token calls these, so they must not need one.
const unauthenticated = (path: string) =>
  path.startsWith('/yandex.cloud.endpoint.ApiEndpointService/') ||
  path === '/yandex.cloud.iam.v1.IamTokenService/Create';

export const serialize =
  <T>(m: MethodDefinition<T, unknown>) =>
  (value: T) =>
    Buffer.from(m.requestType.encode(value).finish());

export const deserialize =
  <T>(m: MethodDefinition<unknown, T>) =>
  (bytes: Buffer) =>
    m.responseType.decode(bytes);

interface GrpcCall {
  on(event: 'metadata', listener: (metadata: Metadata) => void): unknown;
  on(event: 'status', listener: (status: StatusObject) => void): unknown;
  cancel(): void;
}

/** Response metadata for `onHeader`/`onTrailer`: repeated values joined, binary values in base64. */
function toRecord(metadata: Metadata): Record<string, string> {
  return Object.fromEntries(
    Object.entries(metadata.toJSON()).map(([key, values]) => [
      key,
      values.map((v) => (typeof v === 'string' ? v : v.toString('base64'))).join(', '),
    ]),
  );
}

/** A call ready to start on `client`: its metadata, deadline, span, cancellation, error mapping. */
export class Call {
  #serverTraceId: string | undefined;
  #onAbort: (() => void) | undefined;
  #hookFailure: { error: unknown } | undefined;

  constructor(
    readonly client: Client,
    readonly path: string,
    readonly address: string,
    readonly metadata: Metadata,
    readonly options: GrpcCallOptions,
    private readonly requestId: string,
    private readonly signal: AbortSignal | undefined,
    private readonly span: CallSpan | undefined,
    private readonly hooks: Pick<CallOptions, 'onHeader' | 'onTrailer'> = {},
  ) {}

  /**
   * Watches a started grpc-js call: server trace id from the headers, `onHeader`/`onTrailer`,
   * cancellation by `signal`.
   */
  watch(call: GrpcCall): void {
    call.on('metadata', (metadata) => {
      const [traceId] = metadata.get('x-server-trace-id');
      if (traceId !== undefined) this.#serverTraceId ??= String(traceId);
      this.#hook(call, this.hooks.onHeader, metadata);
    });
    call.on('status', (status) => this.#hook(call, this.hooks.onTrailer, status.metadata));
    if (this.signal) {
      this.#onAbort = () => call.cancel();
      // An abort between start() and watch() has fired already.
      if (this.signal.aborted) this.#onAbort();
      else this.signal.addEventListener('abort', this.#onAbort, { once: true });
    }
  }

  /**
   * Runs `onHeader` or `onTrailer`. It runs inside a grpc-js event handler, so an exception must
   * not escape there: it is kept, the call is cancelled, and `error()`/`check()` throw it.
   */
  #hook(
    call: GrpcCall,
    hook: ((metadata: Record<string, string>) => void) | undefined,
    metadata: Metadata,
  ): void {
    if (!hook || this.#hookFailure) return;
    try {
      hook(toRecord(metadata));
    } catch (error) {
      this.#hookFailure = { error };
      call.cancel();
    }
  }

  /**
   * Throws the exception of `onHeader`/`onTrailer`, if any. grpc-js reports the status
   * synchronously right after the response or the end of the response stream, so call it then.
   */
  check(): void {
    if (this.#hookFailure) throw this.#hookFailure.error;
  }

  /**
   * The error to throw: `signal.reason` after an abort, then an exception of `onHeader`/`onTrailer`,
   * `YcApiError` for a gRPC status.
   */
  error(err: unknown): unknown {
    if (this.signal?.aborted) return this.signal.reason;
    if (this.#hookFailure) return this.#hookFailure.error;
    if (!isServiceError(err)) return err;
    return toApiError(err, {
      requestId: this.requestId,
      method: this.path,
      endpoint: this.address,
      serverTraceId: this.#serverTraceId,
    });
  }

  /** Stops watching the signal and ends the span. */
  done(error?: unknown): void {
    if (this.#onAbort) this.signal?.removeEventListener('abort', this.#onAbort);
    this.span?.end(error);
  }
}

function isServiceError(err: unknown): err is ServiceError {
  return (
    err instanceof Error && typeof (err as ServiceError).code === 'number' && 'metadata' in err
  );
}

/** Runs gRPC calls: endpoint, token, metadata, deadline, cancellation, errors (spec §4, §7). */
export class Transport {
  readonly #options: TransportOptions;
  #closed = false;

  constructor(options: TransportOptions) {
    this.#options = options;
  }

  assertOpen(): void {
    if (this.#closed) throw new YcError('YcSdk is closed');
  }

  close(): void {
    this.#closed = true;
    this.#options.channels.close();
  }

  /**
   * Everything before the grpc-js call. Call it synchronously from the public entry point: the
   * span takes the context active at that moment as its parent.
   */
  async start(
    target: Target,
    m: { name: string },
    kind: ChannelKind,
    options: CallOptions,
    flags: CallFlags,
  ): Promise<Call> {
    this.assertOpen();
    options.signal?.throwIfAborted();
    const path = `/${target.service}/${m.name}`;
    const timeoutMs = options.timeoutMs ?? flags.deadlineMs;
    const deadline = timeoutMs === undefined ? undefined : new Date(Date.now() + timeoutMs);
    const span = this.#options.tracing?.start(path);
    try {
      // Built once per call: every native retry attempt sends the same ids (spec §7.2).
      const headers = { ...this.#options.headers, ...normalizeHeaders(options.headers) };
      headers['x-request-id'] ??= randomUUID();
      headers['x-client-trace-id'] ??= randomUUID();
      if (kind === 'unary') {
        headers['idempotency-key'] =
          options.idempotencyKey ?? headers['idempotency-key'] ?? randomUUID();
      }
      const address = await this.#options.resolver.address(target.route, options.signal);
      span?.setAddress(address);
      if (!unauthenticated(path))
        headers.authorization = `Bearer ${await this.#token(options.signal)}`;
      span?.inject(headers);
      const metadata = new Metadata();
      for (const [key, value] of Object.entries(headers)) metadata.set(key, value);
      if (flags.waitForReady) metadata.setOptions({ waitForReady: true });
      this.assertOpen();
      // An abort during the awaits above: watch() would add a listener to an already aborted signal.
      options.signal?.throwIfAborted();
      const client = this.#options.channels.get(address, kind);
      return new Call(
        client,
        path,
        address,
        metadata,
        { deadline },
        headers['x-request-id'],
        options.signal,
        span,
        options,
      );
    } catch (err) {
      span?.end(err);
      // close() during discovery or a token refresh surfaces as their errors.
      if (this.#closed) this.assertOpen();
      throw err;
    }
  }

  async unary<Req, Res>(
    target: Target,
    m: MethodDefinition<Req, Res>,
    request: DeepPartial<Req>,
    options: CallOptions = {},
    flags: CallFlags = USER_UNARY,
  ): Promise<Res> {
    const call = await this.start(target, m, 'unary', options, flags);
    try {
      const response = await new Promise<Res>((resolve, reject) => {
        const grpcCall = call.client.makeUnaryRequest(
          call.path,
          serialize(m),
          deserialize(m),
          m.requestType.fromPartial(request),
          call.metadata,
          call.options,
          (err, value) => (err ? reject(err) : resolve(value as Res)),
        );
        call.watch(grpcCall);
      });
      call.check();
      call.done();
      return response;
    } catch (err) {
      const error = call.error(err);
      call.done(error);
      throw error;
    }
  }

  /** A call of the SDK itself (operation polling, JWT exchange): endpoint resolved, 30 s deadline. */
  async internal<Req, Res>(
    service: ServiceDefinition,
    m: MethodDefinition<Req, Res>,
    request: DeepPartial<Req>,
    options?: CallOptions,
  ): Promise<Res> {
    const target = {
      service: service.fullName,
      route: this.#options.resolver.require(service.fullName, m.name),
    };
    return this.unary(target, m, request, options, {
      waitForReady: true,
      deadlineMs: INTERNAL_TIMEOUT_MS,
    });
  }

  async #token(signal: AbortSignal | undefined): Promise<string> {
    try {
      return await this.#options.credentials.getToken(signal);
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      if (err instanceof YcCredentialsError) throw err;
      throw new YcCredentialsError(`cannot get an IAM token: ${String(err)}`, { cause: err });
    }
  }
}
