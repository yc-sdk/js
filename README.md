# yc-sdk/js

Evergreen Yandex Cloud SDK for Node.js: one npm package per service area, generated from
[yandex-cloud/cloudapi](https://github.com/yandex-cloud/cloudapi).

## Quickstart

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

In a project with `"type": "module"` (`npm pkg set type=module`), Node.js >= 22.18 runs this file as is:

```sh
YC_FOLDER_ID=<folder-id> YC_SERVICE_ACCOUNT_KEY_FILE=key.json node quickstart.ts
```

Operations, `resolveId` and cleanup: [examples/operations.ts](examples/operations.ts). Credentials,
errors, retries and tracing: the [@yc-sdk/core README](packages/core/README.md).

## Versioning

All packages share one version. A new minor `1.N.0` is published weekly when cloudapi, the endpoint
data or the SDK itself changes. As in the Go SDK, breaking changes that come from the protos (a
removed field, a renamed method) ship in minor releases; pin exact versions if that matters to you.

## Releasing

See [RELEASING.md](RELEASING.md).

## Development

Requires Node.js >= 22.12.

```sh
git clone --recurse-submodules https://github.com/yc-sdk/js.git
cd js
npm ci
npm run lint
npm test
```

Packages under `packages/` (except `core`) are generated from `cloudapi/` by `tools/codegen`. After
changing the generator or moving the `cloudapi` submodule, run `npm run generate` and commit the
result.

## License

MIT, see [LICENSE](LICENSE). Generated code includes material from cloudapi, see [NOTICE](NOTICE).
