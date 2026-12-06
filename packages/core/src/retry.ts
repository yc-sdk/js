import { YcError } from './errors.js';

const CODES = [
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
] as const;

/** Name of a gRPC status code other than OK. */
export type GrpcStatus = (typeof CODES)[number];

interface MethodRetry {
  /** Attempts in total, the first one included; `1` disables retries. */
  maxAttempts?: number;
  /** Status codes to retry on. */
  codes?: GrpcStatus[];
  initialBackoffMs?: number;
  maxBackoffMs?: number;
}

/** `retry` of `YcSdkConfig` (spec §7.1). */
export interface RetryConfig {
  /**
   * Retry budget: `'temporary'` (default) for CLIs and scripts, `'persistent'` for servers. grpc-js
   * keeps it per endpoint address for the whole process.
   */
  throttling?: 'temporary' | 'persistent';
  /** Keys are `'package.Service'` or `'package.Service/Method'`; the more specific key wins. */
  methods?: Record<string, MethodRetry>;
}

interface MethodConfig {
  name: { service?: string; method?: string }[];
  retryPolicy?: {
    maxAttempts: number;
    initialBackoff: string;
    maxBackoff: string;
    backoffMultiplier: number;
    retryableStatusCodes: GrpcStatus[];
  };
}

/** A grpc-js service config: method retry policies and the retry budget. */
export interface ServiceConfig {
  methodConfig: MethodConfig[];
  retryThrottling: { maxTokens: number; tokenRatio: number };
}

const DEFAULT: Required<MethodRetry> = {
  maxAttempts: 4,
  codes: ['UNAVAILABLE'],
  initialBackoffMs: 100,
  maxBackoffMs: 20_000,
};
const KEY = /^\w+(\.\w+)+(\/\w+)?$/;

/**
 * Builds the service config of the unary channels and the largest `maxAttempts` in it. grpc-js
 * applies the single most specific `methodConfig` entry without merging it with the others, so
 * each entry here is already merged: default ← service ← method.
 */
export function serviceConfig(retry: RetryConfig = {}): {
  config: ServiceConfig;
  maxAttempts: number;
} {
  const { throttling = 'temporary', methods = {} } = retry;
  if (throttling !== 'temporary' && throttling !== 'persistent') {
    throw new YcError(`retry.throttling must be 'temporary' or 'persistent', got ${throttling}`);
  }
  const methodConfig = [entry({}, DEFAULT)];
  let maxAttempts = DEFAULT.maxAttempts;
  for (const [key, own] of Object.entries(methods)) {
    if (!KEY.test(key)) {
      throw new YcError(
        `retry.methods: "${key}" is not 'package.Service' or 'package.Service/Method'`,
      );
    }
    const [service, method] = key.split('/');
    const policy = { ...DEFAULT, ...defined(method && methods[service]), ...defined(own) };
    validate(key, policy);
    maxAttempts = Math.max(maxAttempts, policy.maxAttempts);
    methodConfig.push(entry(method ? { service, method } : { service }, policy));
  }
  return {
    config: {
      methodConfig,
      retryThrottling: { maxTokens: throttling === 'temporary' ? 6 : 100, tokenRatio: 0.1 },
    },
    maxAttempts,
  };
}

function defined(policy: MethodRetry | '' | undefined): MethodRetry {
  return Object.fromEntries(Object.entries(policy || {}).filter(([, v]) => v !== undefined));
}

function validate(key: string, p: Required<MethodRetry>): void {
  const fail = (what: string) => {
    throw new YcError(`retry.methods["${key}"]: ${what}`);
  };
  if (!Number.isInteger(p.maxAttempts) || p.maxAttempts < 1)
    fail('maxAttempts must be an integer >= 1');
  if (!Array.isArray(p.codes) || p.codes.length === 0) fail('codes must be a non-empty array');
  for (const code of p.codes) if (!CODES.includes(code)) fail(`unknown status code ${code}`);
  for (const ms of [p.initialBackoffMs, p.maxBackoffMs]) {
    if (!Number.isInteger(ms) || ms <= 0) fail('backoffs must be positive integers (ms)');
  }
  if (p.initialBackoffMs > p.maxBackoffMs) fail('initialBackoffMs must not exceed maxBackoffMs');
}

function entry(name: MethodConfig['name'][number], p: Required<MethodRetry>): MethodConfig {
  if (p.maxAttempts === 1) return { name: [name] };
  return {
    name: [name],
    retryPolicy: {
      maxAttempts: p.maxAttempts,
      initialBackoff: `${p.initialBackoffMs / 1000}s`,
      maxBackoff: `${p.maxBackoffMs / 1000}s`,
      backoffMultiplier: 2,
      retryableStatusCodes: p.codes,
    },
  };
}
