import { type ChannelCredentials, type ChannelOptions, Client, credentials } from '@grpc/grpc-js';
import { YcError } from './errors.js';
import type { ServiceConfig } from './retry.js';

export interface TlsConfig {
  rootCerts?: Buffer;
  privateKey?: Buffer;
  certChain?: Buffer;
}

/** Unary calls retry through the service config; streaming channels have retries off (spec §7.1). */
export type ChannelKind = 'unary' | 'stream';

/** Channel options the SDK sets itself; `channelOptions` must not contain them. */
const RESERVED_CHANNEL_OPTIONS = [
  'grpc.service_config',
  'grpc.service_config_disable_resolution',
  'grpc.enable_retries',
  'grpc-node.retry_max_attempts_limit',
];

/** One unary and one streaming channel per address, shared by every client of a `YcSdk`. */
export class Channels {
  readonly #clients = new Map<string, Client>();
  readonly #credentials: ChannelCredentials;
  readonly #options: Record<ChannelKind, ChannelOptions>;

  constructor(
    tls: TlsConfig,
    serviceConfig: ServiceConfig,
    maxAttempts: number,
    channelOptions: Record<string, string | number> = {},
  ) {
    for (const key of RESERVED_CHANNEL_OPTIONS) {
      if (Object.hasOwn(channelOptions, key)) {
        throw new YcError(
          `channelOptions: "${key}" is set by the SDK; configure retries with YcSdkConfig.retry`,
        );
      }
    }
    try {
      this.#credentials = credentials.createSsl(
        tls.rootCerts ?? null,
        tls.privateKey ?? null,
        tls.certChain ?? null,
      );
    } catch (err) {
      throw new YcError(`invalid tls config: ${String(err)}`, { cause: err });
    }
    // No service config from DNS TXT records: it would replace the retry policy below.
    const common = {
      ...channelOptions,
      'grpc.service_config_disable_resolution': 1,
      // Streams carry it too: grpc-js keeps the retry throttler per target address, and a channel
      // without retryThrottling would delete the throttler of the unary channel on resolution.
      'grpc.service_config': JSON.stringify(serviceConfig),
    };
    this.#options = {
      unary: {
        ...common,
        // grpc-js caps maxAttempts at this option, 5 by default.
        'grpc-node.retry_max_attempts_limit': maxAttempts,
      },
      stream: { ...common, 'grpc.enable_retries': 0 }, // the service config is inert without retries
    };
  }

  get(address: string, kind: ChannelKind): Client {
    const key = `${kind} ${address}`;
    let client = this.#clients.get(key);
    if (!client) {
      client = new Client(address, this.#credentials, this.#options[kind]);
      this.#clients.set(key, client);
    }
    return client;
  }

  close(): void {
    for (const client of this.#clients.values()) client.close();
    this.#clients.clear();
  }
}
