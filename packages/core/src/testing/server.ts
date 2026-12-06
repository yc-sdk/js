import { readFileSync } from 'node:fs';
import {
  type ServiceDefinition as GrpcServiceDefinition,
  type handleUnaryCall,
  Server,
  ServerCredentials,
  type ServerUnaryCall,
  type UntypedServiceImplementation,
} from '@grpc/grpc-js';
import { normalizeHeaders, Transport } from '../call.js';
import { Channels, type TlsConfig } from '../channels.js';
import {
  type CallOptions,
  type DeepPartial,
  type MethodDefinition,
  type ServiceDefinition,
  YcClient,
} from '../client.js';
import { iamToken } from '../credentials/iam-token.js';
import type { CredentialsProvider } from '../credentials/provider.js';
import { Resolver } from '../endpoints.js';
import { ApiEndpoint } from '../gen/endpoint/api_endpoint.js';
import { noopLogger } from '../logger.js';
import { type RetryConfig, serviceConfig } from '../retry.js';
import { YcSdk, type YcSdkConfig } from '../sdk.js';
import type { Tracing } from '../tracing.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/tls/${name}`, import.meta.url));

/** Test PKI from `fixtures/tls`: the CA and a client certificate for mTLS. */
export const certs = {
  ca: fixture('ca.crt'),
  clientKey: fixture('client.key'),
  clientCert: fixture('client.crt'),
};

export interface TestServer {
  /** `localhost:<port>`. */
  address: string;
  close(): void;
}

/** A gRPC server over TLS (certificate for `localhost`), with services given by ts-proto definitions. */
export async function startServer(
  services: [ServiceDefinition, UntypedServiceImplementation][],
  options: { mtls?: boolean; port?: number } = {},
): Promise<TestServer> {
  const server = new Server();
  for (const [service, handlers] of services) server.addService(toGrpc(service), handlers);
  const credentials = ServerCredentials.createSsl(
    options.mtls ? certs.ca : null,
    [{ private_key: fixture('server.key'), cert_chain: fixture('server.crt') }],
    options.mtls ?? false,
  );
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync(`localhost:${options.port ?? 0}`, credentials, (err, port) =>
      err ? reject(err) : resolve(port),
    ),
  );
  return { address: `localhost:${port}`, close: () => server.forceShutdown() };
}

function toGrpc(service: ServiceDefinition): GrpcServiceDefinition {
  return Object.fromEntries(
    Object.entries(service.methods).map(([key, m]) => [
      key,
      {
        path: `/${service.fullName}/${m.name}`,
        originalName: key,
        requestStream: m.requestStream,
        responseStream: m.responseStream,
        requestSerialize: (value: unknown) => Buffer.from(m.requestType.encode(value).finish()),
        requestDeserialize: (bytes: Buffer) => m.requestType.decode(bytes),
        responseSerialize: (value: unknown) =>
          Buffer.from(m.responseType.encode(m.responseType.fromPartial(value)).finish()),
        responseDeserialize: (bytes: Buffer) => m.responseType.decode(bytes),
      },
    ]),
  );
}

/** A unary handler; a thrown `{ code, details, metadata }` becomes the call status. */
export function unary<Req, Res>(
  fn: (
    request: Req,
    call: ServerUnaryCall<Req, Res>,
  ) => DeepPartial<Res> | Promise<DeepPartial<Res>>,
): handleUnaryCall<Req, Res> {
  return (call, callback) => {
    Promise.resolve()
      .then(() => fn(call.request, call))
      .then(
        (response) => callback(null, response as Res),
        (err) => callback(err),
      );
  };
}

const echo = (
  name: string,
  requestStream: boolean,
  responseStream: boolean,
): MethodDefinition<ApiEndpoint, ApiEndpoint> => ({
  name,
  requestType: ApiEndpoint,
  requestStream,
  responseType: ApiEndpoint,
  responseStream,
  options: {},
});

/** `test.Echo`: the four kinds of calls over the `ApiEndpoint` message (`id`, `address`). */
export const EchoService = {
  name: 'Echo',
  fullName: 'test.Echo',
  methods: {
    unary: echo('Unary', false, false),
    serverStream: echo('ServerStream', false, true),
    clientStream: echo('ClientStream', true, false),
    bidiStream: echo('BidiStream', true, true),
  },
};

/** A `Transport` that sends `test.*` and `yandex.cloud.*` to `server`; no discovery. */
export function testTransport(
  server: TestServer,
  options: {
    retry?: RetryConfig;
    headers?: Record<string, string>;
    credentials?: CredentialsProvider;
    tls?: TlsConfig;
    tracing?: Tracing;
  } = {},
): Transport {
  const { config, maxAttempts } = serviceConfig(options.retry);
  return new Transport({
    channels: new Channels(options.tls ?? { rootCerts: certs.ca }, config, maxAttempts),
    resolver: new Resolver({
      overrides: { test: server.address, 'yandex.cloud': server.address },
      discoveryUrl: server.address,
      logger: noopLogger,
      discover: () => Promise.reject(new Error('no discovery in transport tests')),
    }),
    credentials: options.credentials ?? iamToken('test-token'),
    headers: normalizeHeaders(options.headers),
    tracing: options.tracing,
  });
}

/** A `YcSdk` with a static token and the test CA; `test.*` and `yandex.cloud.*` go to `server`. */
export function testSdk(server: TestServer, config: YcSdkConfig = {}): YcSdk {
  return new YcSdk({
    credentials: iamToken('test-token'),
    tls: { rootCerts: certs.ca },
    pollIntervalMs: 1,
    ...config,
    endpoints: {
      discoveryUrl: server.address,
      ...config.endpoints,
      overrides: {
        test: server.address,
        'yandex.cloud': server.address,
        ...config.endpoints?.overrides,
      },
    },
  });
}

/** A client of `test.Echo`, shaped like a generated one. */
export class EchoClient extends YcClient {
  constructor(sdk: YcSdk) {
    super(sdk, EchoService);
  }

  echo(request: DeepPartial<ApiEndpoint>, options?: CallOptions): Promise<ApiEndpoint> {
    return this.unary(EchoService.methods.unary, request, options);
  }

  serverEcho(request: DeepPartial<ApiEndpoint>, options?: CallOptions): AsyncIterable<ApiEndpoint> {
    return this.serverStream(EchoService.methods.serverStream, request, options);
  }

  clientEcho(
    requests: AsyncIterable<DeepPartial<ApiEndpoint>>,
    options?: CallOptions,
  ): Promise<ApiEndpoint> {
    return this.clientStream(EchoService.methods.clientStream, requests, options);
  }

  bidiEcho(
    requests: AsyncIterable<DeepPartial<ApiEndpoint>>,
    options?: CallOptions,
  ): AsyncIterable<ApiEndpoint> {
    return this.bidiStream(EchoService.methods.bidiStream, requests, options);
  }
}
