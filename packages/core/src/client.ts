import type { BinaryReader, BinaryWriter } from '@bufbuild/protobuf/wire';
import type { Target } from './call.js';
import type { Route } from './endpoints.js';
import type { Any } from './gen/google/protobuf/any.js';
import type { Operation } from './gen/operation/operation.js';
import { OperationHandle, type OperationTypes } from './operation.js';
import { type ListCall, paginate, resolveIdBy } from './paginate.js';
import { kRuntime, type Runtime, type YcSdk } from './sdk.js';
import { bidiStream, clientStream, serverStream } from './streams.js';

/** Per-call options (spec §4.2). */
export interface CallOptions {
  signal?: AbortSignal;
  /** Call deadline. */
  timeoutMs?: number;
  /** Added on top of the headers configured in `YcSdk`. */
  headers?: Record<string, string>;
  idempotencyKey?: string;
  /**
   * Response headers. Keys are lower case, repeated values are joined with a comma and a space,
   * binary (`-bin`) values are base64. An exception thrown here cancels the call and becomes its
   * error.
   */
  onHeader?: (headers: Record<string, string>) => void;
  /**
   * Response trailers, on success and on error, before the call settles or the response stream
   * ends; empty after a client-side cancellation. After native retries, the last attempt's. Same
   * format and exception rule as `onHeader`.
   */
  onTrailer?: (trailers: Record<string, string>) => void;
}

// biome-ignore lint/complexity/noBannedTypes: copy of ts-proto's DeepPartial, must stay identical.
type Builtin = Date | Function | Uint8Array | string | number | boolean | bigint | undefined;

/** What ts-proto's `fromPartial` accepts; a copy of the `DeepPartial` ts-proto emits. */
export type DeepPartial<T> = T extends bigint
  ? string | number | bigint
  : T extends Builtin
    ? T
    : T extends globalThis.Array<infer U>
      ? globalThis.Array<DeepPartial<U>>
      : T extends ReadonlyArray<infer U>
        ? ReadonlyArray<DeepPartial<U>>
        : // biome-ignore lint/complexity/noBannedTypes: same as above.
          T extends {}
          ? { [K in keyof T]?: DeepPartial<T[K]> }
          : Partial<T>;

/** The codec ts-proto emits for every message. */
export interface MessageFns<T> {
  encode(message: T, writer?: BinaryWriter): BinaryWriter;
  decode(input: BinaryReader | Uint8Array, length?: number): T;
  fromPartial(object: DeepPartial<T>): T;
}

/** A method of a ts-proto generic service definition. */
export interface MethodDefinition<Req, Res> {
  name: string;
  requestType: MessageFns<Req>;
  requestStream: boolean;
  responseType: MessageFns<Res>;
  responseStream: boolean;
  // biome-ignore lint/complexity/noBannedTypes: ts-proto emits arbitrary option objects here.
  options: {};
}

/** A ts-proto generic service definition (`XxxServiceDefinition`). */
export interface ServiceDefinition {
  name: string;
  fullName: string;
  // biome-ignore lint/suspicious/noExplicitAny: methods of one service have unrelated types.
  methods: Record<string, MethodDefinition<any, any>>;
}

/** Handle of a long-running operation (spec §5.1). */
export interface YcOperation<M, R> {
  readonly id: string;
  readonly description: string;
  readonly createdAt: Date | undefined;
  readonly done: boolean;
  readonly metadata: M;
  wait(options?: { signal?: AbortSignal; pollIntervalMs?: number }): Promise<R>;
  cancel(options?: CallOptions): Promise<YcOperation<M, R>>;
}

/**
 * Base class of generated clients. The constructor resolves the endpoint of every method in memory
 * (spec §6.1, steps 1–2) and throws `YcError` if one does not resolve; no network.
 */
export abstract class YcClient {
  readonly #runtime: Runtime;
  readonly #service: ServiceDefinition;
  readonly #routes = new Map<string, Route>();

  protected constructor(sdk: YcSdk, service: ServiceDefinition) {
    this.#runtime = sdk[kRuntime];
    this.#runtime.transport.assertOpen();
    this.#service = service;
    for (const m of Object.values(service.methods)) {
      this.#routes.set(m.name, this.#runtime.resolver.require(service.fullName, m.name));
    }
  }

  protected unary<Req, Res>(
    method: MethodDefinition<Req, Res>,
    request: DeepPartial<Req>,
    options?: CallOptions,
  ): Promise<Res> {
    return this.#runtime.transport.unary(this.#target(method), method, request, options);
  }

  protected serverStream<Req, Res>(
    method: MethodDefinition<Req, Res>,
    request: DeepPartial<Req>,
    options?: CallOptions,
  ): AsyncIterable<Res> {
    return serverStream(this.#runtime.transport, this.#target(method), method, request, options);
  }

  protected clientStream<Req, Res>(
    method: MethodDefinition<Req, Res>,
    requests: AsyncIterable<DeepPartial<Req>>,
    options?: CallOptions,
  ): Promise<Res> {
    return clientStream(this.#runtime.transport, this.#target(method), method, requests, options);
  }

  protected bidiStream<Req, Res>(
    method: MethodDefinition<Req, Res>,
    requests: AsyncIterable<DeepPartial<Req>>,
    options?: CallOptions,
  ): AsyncIterable<Res> {
    return bidiStream(this.#runtime.transport, this.#target(method), method, requests, options);
  }

  protected operation<Req>(
    method: MethodDefinition<Req, Operation>,
    request: DeepPartial<Req>,
    options?: CallOptions,
  ): Promise<YcOperation<Any, Any>>;
  protected operation<Req, M = undefined, R = void>(
    method: MethodDefinition<Req, Operation>,
    request: DeepPartial<Req>,
    options: CallOptions | undefined,
    types: { metadata?: MessageFns<M>; response?: MessageFns<R> },
  ): Promise<YcOperation<M, R>>;
  protected async operation<Req>(
    method: MethodDefinition<Req, Operation>,
    request: DeepPartial<Req>,
    options?: CallOptions,
    types?: OperationTypes,
  ): Promise<YcOperation<unknown, unknown>> {
    const { transport, pollIntervalMs } = this.#runtime;
    const operation = await transport.unary(this.#target(method), method, request, options);
    return new OperationHandle(transport, pollIntervalMs, operation, types);
  }

  protected paginate<Req, Res, K extends keyof Res>(
    method: MethodDefinition<Req, Res>,
    request: DeepPartial<Req>,
    options: CallOptions | undefined,
    itemsField: K,
  ): AsyncIterable<Res[K] extends (infer I)[] ? I : never> {
    return paginate(this.#list(method), request as object, options, itemsField);
  }

  protected resolveIdBy<Req, Res, K extends keyof Res>(
    method: MethodDefinition<Req, Res>,
    query: DeepPartial<Req> & { name: string },
    options: CallOptions | undefined,
    itemsField: K,
  ): Promise<string> {
    const path = `/${this.#service.fullName}/${method.name}`;
    return resolveIdBy(this.#list(method), path, query, options, itemsField);
  }

  #target(method: { name: string }): Target {
    return { service: this.#service.fullName, route: this.#routes.get(method.name) as Route };
  }

  #list<Req, Res>(method: MethodDefinition<Req, Res>): ListCall {
    return (request, options) =>
      this.#runtime.transport.unary(
        this.#target(method),
        method,
        request as DeepPartial<Req>,
        options,
      ) as Promise<Record<PropertyKey, unknown>>;
  }
}
