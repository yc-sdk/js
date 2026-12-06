import { type ServiceError, status } from '@grpc/grpc-js';
import type { Any } from './gen/google/protobuf/any.js';
import {
  BadRequest,
  DebugInfo,
  ErrorInfo,
  Help,
  LocalizedMessage,
  PreconditionFailure,
  QuotaFailure,
  RequestInfo,
  ResourceInfo,
  RetryInfo,
} from './gen/google/rpc/error_details.js';
import { Status } from './gen/google/rpc/status.js';

/** Base SDK error; also thrown for SDK misuse (spec §4.4). */
export class YcError extends Error {
  override name = 'YcError';
}

/** An element of `google.rpc.Status.details`; `decoded` is set for `google/rpc/error_details.proto` types. */
export interface ErrorDetail {
  typeUrl: string;
  value: Uint8Array;
  decoded?: unknown;
}

/** A failed RPC (spec §4.4). */
export class YcApiError extends YcError {
  override name = 'YcApiError';
  /** gRPC status code. */
  readonly code: number;
  /** gRPC status name, e.g. `'NOT_FOUND'`. */
  readonly codeName: string;
  readonly details: ErrorDetail[];
  /** `x-request-id` the SDK sent. */
  readonly requestId: string;
  /** `x-server-trace-id` from the response headers or trailers. */
  readonly serverTraceId: string | undefined;
  /** `/package.Service/Method`. */
  readonly method: string;
  /** `host:port` of the call. */
  readonly endpoint: string;

  constructor(fields: {
    code: number;
    message: string;
    details: ErrorDetail[];
    requestId: string;
    serverTraceId: string | undefined;
    method: string;
    endpoint: string;
  }) {
    super(fields.message);
    this.code = fields.code;
    this.codeName = status[fields.code] ?? 'UNKNOWN';
    this.details = fields.details;
    this.requestId = fields.requestId;
    this.serverTraceId = fields.serverTraceId;
    this.method = fields.method;
    this.endpoint = fields.endpoint;
  }
}

/** A credentials provider failed to produce a token; the original error is in `cause`. */
export class YcCredentialsError extends YcError {
  override name = 'YcCredentialsError';
}

/** An operation finished with `error` (spec §5.1). */
export class YcOperationError extends YcError {
  override name = 'YcOperationError';
  readonly code: number;
  readonly details: ErrorDetail[];
  readonly operationId: string;

  constructor(fields: {
    code: number;
    message: string;
    details: ErrorDetail[];
    operationId: string;
  }) {
    super(fields.message);
    this.code = fields.code;
    this.details = fields.details;
    this.operationId = fields.operationId;
  }
}

const KNOWN: Record<string, { decode(input: Uint8Array): unknown }> = {
  'google.rpc.ErrorInfo': ErrorInfo,
  'google.rpc.RetryInfo': RetryInfo,
  'google.rpc.DebugInfo': DebugInfo,
  'google.rpc.QuotaFailure': QuotaFailure,
  'google.rpc.PreconditionFailure': PreconditionFailure,
  'google.rpc.BadRequest': BadRequest,
  'google.rpc.RequestInfo': RequestInfo,
  'google.rpc.ResourceInfo': ResourceInfo,
  'google.rpc.Help': Help,
  'google.rpc.LocalizedMessage': LocalizedMessage,
};

/** `Any` details → `ErrorDetail`s; a detail that fails to decode stays without `decoded`. */
export function decodeDetails(details: Any[]): ErrorDetail[] {
  return details.map(({ typeUrl, value }) => {
    const type = typeUrl.slice(typeUrl.lastIndexOf('/') + 1);
    if (!Object.hasOwn(KNOWN, type)) return { typeUrl, value };
    try {
      return { typeUrl, value, decoded: KNOWN[type].decode(value) };
    } catch {
      return { typeUrl, value };
    }
  });
}

/** A grpc-js call error → `YcApiError`. `serverTraceId` comes from the response headers, if any. */
export function toApiError(
  err: ServiceError,
  call: { requestId: string; method: string; endpoint: string; serverTraceId?: string },
): YcApiError {
  let details: ErrorDetail[] = [];
  const [bin] = err.metadata.get('grpc-status-details-bin');
  if (bin instanceof Buffer) {
    try {
      details = decodeDetails(Status.decode(bin).details);
    } catch {
      // A broken trailer must not hide the error itself.
    }
  }
  const [trailerTraceId] = err.metadata.get('x-server-trace-id');
  return new YcApiError({
    code: err.code,
    message: err.details,
    details,
    requestId: call.requestId,
    serverTraceId:
      call.serverTraceId ?? (trailerTraceId === undefined ? undefined : String(trailerTraceId)),
    method: call.method,
    endpoint: call.endpoint,
  });
}
