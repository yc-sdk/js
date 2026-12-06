import { INTERNAL_TIMEOUT_MS } from './async.js';
import { normalizeHeaders, Transport } from './call.js';
import { Channels } from './channels.js';
import { defaultCredentials } from './credentials/default.js';
import { bindCredentials, type CredentialsProvider } from './credentials/provider.js';
import { DEFAULT_DISCOVERY_URL, Resolver } from './endpoints.js';
import { ApiEndpointServiceDefinition } from './gen/endpoint/api_endpoint_service.js';
import { IamTokenServiceDefinition } from './gen/iam/v1/iam_token_service.js';
import { type Logger, noopLogger } from './logger.js';
import { type RetryConfig, serviceConfig } from './retry.js';
import { Tracing } from './tracing.js';

/** Configuration of `YcSdk` (spec §3). */
export interface YcSdkConfig {
  /** Default: `defaultCredentials()`. */
  credentials?: CredentialsProvider;
  endpoints?: {
    /** Default: `'api.cloud.yandex.net:443'`. */
    discoveryUrl?: string;
    /** Proto prefix (`'yandex.cloud.compute'`, `'yandex.cloud.kms.v1.SymmetricCryptoService'`) → `host:port`. */
    overrides?: Record<string, string>;
  };
  /** Custom root certificates and/or mTLS; applies to every channel. */
  tls?: { rootCerts?: Buffer; privateKey?: Buffer; certChain?: Buffer };
  /**
   * grpc-js options for every channel, e.g. `'grpc.max_receive_message_length'` (grpc-js default:
   * 4 MiB) or `'grpc.keepalive_time_ms'`. Options the SDK sets itself (service config, retries)
   * throw `YcError`.
   */
  channelOptions?: Record<string, string | number>;
  /** Added to every call; keys are lower-cased, `authorization` is ignored. */
  headers?: Record<string, string>;
  retry?: RetryConfig;
  /** Default: no-op. The SDK writes only `warn`. */
  logger?: Logger;
  /** Client spans and trace context propagation; requires `@opentelemetry/api`. */
  tracing?: boolean;
  /** Polling interval of `YcOperation.wait()`. Default: 1000. */
  pollIntervalMs?: number;
}

/** Internal: what generated clients need from `YcSdk`. Not exported from the package root. */
export const kRuntime = Symbol('yc-sdk.runtime');

export interface Runtime {
  readonly transport: Transport;
  readonly resolver: Resolver;
  readonly pollIntervalMs: number;
}

/**
 * Entry point of the SDK: owns channels, endpoint discovery and credentials. The constructor does
 * no I/O; tokens and discovery are fetched lazily. Use one `YcSdk` per process.
 */
export class YcSdk {
  readonly #runtime: Runtime;

  constructor(config: YcSdkConfig = {}) {
    const logger = config.logger ?? noopLogger;
    const headers = normalizeHeaders(config.headers);
    const retry = serviceConfig(config.retry);
    const tracing = config.tracing ? new Tracing() : undefined;
    const discoveryUrl = config.endpoints?.discoveryUrl ?? DEFAULT_DISCOVERY_URL;
    const resolver = new Resolver({
      overrides: config.endpoints?.overrides,
      discoveryUrl,
      logger,
      discover: async (signal) => {
        const { endpoints } = await transport.unary(
          { service: ApiEndpointServiceDefinition.fullName, route: { address: discoveryUrl } },
          ApiEndpointServiceDefinition.methods.list,
          {},
          { signal },
          // No waitForReady: offline, discovery fails at once and the snapshot fallback kicks in.
          { waitForReady: false, deadlineMs: INTERNAL_TIMEOUT_MS },
        );
        return new Map(endpoints.map((e) => [e.id, e.address]));
      },
    });
    const credentials = bindCredentials(config.credentials ?? defaultCredentials(), {
      logger,
      exchangeJwt: async (jwt, signal) => {
        const { iamToken, expiresAt } = await transport.internal(
          IamTokenServiceDefinition,
          IamTokenServiceDefinition.methods.create,
          { jwt },
          { signal },
        );
        if (!expiresAt) throw new Error('IamTokenService.Create returned no expires_at');
        return { token: iamToken, expiresAt };
      },
    });
    const transport: Transport = new Transport({
      channels: new Channels(
        config.tls ?? {},
        retry.config,
        retry.maxAttempts,
        config.channelOptions,
      ),
      resolver,
      credentials,
      headers,
      tracing,
    });
    this.#runtime = { transport, resolver, pollIntervalMs: config.pollIntervalMs ?? 1000 };
  }

  get [kRuntime](): Runtime {
    return this.#runtime;
  }

  /** Closes every channel. Calls, `wait()`/`cancel()` and new clients then throw `YcError`. */
  async close(): Promise<void> {
    this.#runtime.transport.close();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}
