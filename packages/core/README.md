# @yc-sdk/core

Runtime for the Yandex Cloud SDK for Node.js (`@yc-sdk/*`): `YcSdk`, credentials, transport,
errors, and the types shared by all service packages.

## Usage

```sh
npm i @yc-sdk/core @yc-sdk/vpc
```

```ts
import { YcSdk } from '@yc-sdk/core';
import { NetworkClient } from '@yc-sdk/vpc/v1';

const folderId = process.env.YC_FOLDER_ID;
if (!folderId) throw new Error('Set YC_FOLDER_ID');

const sdk = new YcSdk(); // defaultCredentials(): YC_IAM_TOKEN, YC_SERVICE_ACCOUNT_KEY_FILE, metadata
const networks = new NetworkClient(sdk);
for await (const network of networks.listAll({ folderId }, { timeoutMs: 10_000 })) {
  console.log(network.id, network.name);
}
await sdk.close();
```

**Use one `YcSdk` per process.** It caches gRPC channels, endpoint discovery and the IAM token.
Creating a `YcSdk` per request, a common mistake in serverless function handlers, costs a discovery
request and a token exchange on every call. Create it once, outside the handler.

**Set a deadline.** A unary call without `timeoutMs` or `signal` to an endpoint that cannot be reached
waits until it can (gRPC `waitForReady`). Pass `timeoutMs` or `signal: AbortSignal.timeout(ms)`
where waiting forever is not acceptable.

## Credentials

- `defaultCredentials()`, the default: `YC_IAM_TOKEN`, then `YC_SERVICE_ACCOUNT_KEY_FILE`, then the
  metadata service of the VM, function or container.
- `iamToken(token)`, `serviceAccountKey(pathOrKey)`, `metadataService({ url })`.
- Any object with `getToken(signal?): Promise<string>`.

## Errors

`YcApiError` (a failed RPC: `code`, `codeName`, `details`, `requestId`, `serverTraceId`, `method`,
`endpoint`), `YcCredentialsError`, `YcOperationError`; all extend `YcError`. A call aborted through
`signal` rejects with `signal.reason`.

## Retries and tracing

Unary calls retry `UNAVAILABLE`, 4 attempts in total. `retry.methods` changes this per service or
method; `retry.throttling` picks the retry budget: `'temporary'` (default) or `'persistent'` for
long-running servers. grpc-js keeps the budget per endpoint address for the whole process.

`tracing: true` creates an OpenTelemetry client span per call; install `@opentelemetry/api`.

## Channel options and response metadata

`channelOptions` passes grpc-js options to every channel, for example
`{ 'grpc.max_receive_message_length': 64 << 20 }` for responses over the grpc-js default of 4 MiB.
Options that control retries and the service config are rejected.

`onHeader` and `onTrailer` in call options receive the response headers and trailers, for example
the `x-server-trace-id` of a successful call.

## License

MIT, see LICENSE. Generated code includes material from cloudapi, see NOTICE.
