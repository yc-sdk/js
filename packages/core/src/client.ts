import type { BinaryReader, BinaryWriter } from '@bufbuild/protobuf/wire';
import { YcError } from './errors.js';
import type { Any } from './gen/google/protobuf/index.js';
import type { Operation } from './gen/operation/index.js';

/** Per-call options (spec §4.2). */
export interface CallOptions {
  signal?: AbortSignal;
  /** Call deadline. */
  timeoutMs?: number;
  /** Added on top of the headers configured in `YcSdk`. */
  headers?: Record<string, string>;
  idempotencyKey?: string;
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

/** SDK entry point. Stub: configuration, `close()` and disposal come with the runtime. */
export class YcSdk {}

function notImplemented(): YcError {
  return new YcError('not implemented');
}

/** Base class of generated clients. Stub: the runtime implements these signatures as is. */
export abstract class YcClient {
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: read by the runtime (subproject 3).
  readonly #sdk: YcSdk;
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: read by the runtime (subproject 3).
  readonly #service: ServiceDefinition;

  protected constructor(sdk: YcSdk, service: ServiceDefinition) {
    this.#sdk = sdk;
    this.#service = service;
  }

  protected unary<Req, Res>(
    _method: MethodDefinition<Req, Res>,
    _request: DeepPartial<Req>,
    _options?: CallOptions,
  ): Promise<Res> {
    throw notImplemented();
  }

  protected serverStream<Req, Res>(
    _method: MethodDefinition<Req, Res>,
    _request: DeepPartial<Req>,
    _options?: CallOptions,
  ): AsyncIterable<Res> {
    throw notImplemented();
  }

  protected clientStream<Req, Res>(
    _method: MethodDefinition<Req, Res>,
    _requests: AsyncIterable<DeepPartial<Req>>,
    _options?: CallOptions,
  ): Promise<Res> {
    throw notImplemented();
  }

  protected bidiStream<Req, Res>(
    _method: MethodDefinition<Req, Res>,
    _requests: AsyncIterable<DeepPartial<Req>>,
    _options?: CallOptions,
  ): AsyncIterable<Res> {
    throw notImplemented();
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
  protected operation(): Promise<YcOperation<unknown, unknown>> {
    throw notImplemented();
  }

  protected paginate<Req, Res, K extends keyof Res>(
    _method: MethodDefinition<Req, Res>,
    _request: DeepPartial<Req>,
    _options: CallOptions | undefined,
    _itemsField: K,
  ): AsyncIterable<Res[K] extends (infer I)[] ? I : never> {
    throw notImplemented();
  }

  protected resolveIdBy<Req, Res, K extends keyof Res>(
    _method: MethodDefinition<Req, Res>,
    _query: DeepPartial<Req> & { name: string },
    _options: CallOptions | undefined,
    _itemsField: K,
  ): Promise<string> {
    throw notImplemented();
  }
}
