import { setTimeout } from 'node:timers/promises';
import type { Transport } from './call.js';
import type { CallOptions, MessageFns, YcOperation } from './client.js';
import { decodeDetails, YcOperationError } from './errors.js';
import type { Operation } from './gen/operation/operation.js';
import { OperationServiceDefinition } from './gen/operation/operation_service.js';

/** The fourth argument of `YcClient.operation`: codecs from `option (yandex.cloud.api.operation)`. */
export interface OperationTypes {
  metadata?: MessageFns<unknown>;
  response?: MessageFns<unknown>;
}

const { get, cancel } = OperationServiceDefinition.methods;

/**
 * `YcOperation` over an `Operation` message (spec §5.1). Without `types` (no annotation) metadata
 * and response stay raw `Any`; with `types` they are decoded, and a missing codec means `undefined`.
 */
export class OperationHandle<M, R> implements YcOperation<M, R> {
  readonly id: string;
  readonly description: string;
  readonly createdAt: Date | undefined;
  readonly done: boolean;
  readonly metadata: M;
  readonly #operation: Operation;
  readonly #transport: Transport;
  readonly #pollIntervalMs: number;
  readonly #types: OperationTypes | undefined;

  constructor(
    transport: Transport,
    pollIntervalMs: number,
    operation: Operation,
    types?: OperationTypes,
  ) {
    this.id = operation.id;
    this.description = operation.description;
    this.createdAt = operation.createdAt;
    this.done = operation.done;
    this.metadata = (
      types
        ? operation.metadata && types.metadata?.decode(operation.metadata.value)
        : operation.metadata
    ) as M;
    this.#operation = operation;
    this.#transport = transport;
    this.#pollIntervalMs = pollIntervalMs;
    this.#types = types;
  }

  async wait(options: { signal?: AbortSignal; pollIntervalMs?: number } = {}): Promise<R> {
    const { signal, pollIntervalMs = this.#pollIntervalMs } = options;
    this.#transport.assertOpen();
    let operation = this.#operation;
    while (!operation.done) {
      try {
        await setTimeout(pollIntervalMs, undefined, { signal });
      } catch (err) {
        signal?.throwIfAborted(); // signal.reason rather than the AbortError of timers/promises
        throw err;
      }
      operation = await this.#transport.internal(
        OperationServiceDefinition,
        get,
        { operationId: this.id },
        { signal },
      );
    }
    if (operation.error) {
      throw new YcOperationError({
        code: operation.error.code,
        message: operation.error.message,
        details: decodeDetails(operation.error.details),
        operationId: this.id,
      });
    }
    const { response } = operation;
    if (!this.#types) return response as R;
    return (response && this.#types.response?.decode(response.value)) as R;
  }

  async cancel(options?: CallOptions): Promise<YcOperation<M, R>> {
    const operation = await this.#transport.internal(
      OperationServiceDefinition,
      cancel,
      { operationId: this.id },
      options,
    );
    return new OperationHandle<M, R>(this.#transport, this.#pollIntervalMs, operation, this.#types);
  }
}
