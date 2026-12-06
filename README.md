# yc-sdk/js

Evergreen Yandex Cloud SDK for Node.js: one npm package per service area, generated from
[yandex-cloud/cloudapi](https://github.com/yandex-cloud/cloudapi). Work in progress, not published yet.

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
