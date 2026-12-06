# yc-sdk/js — agent and contributor rules

Evergreen Yandex Cloud SDK for Node.js (`@yc-sdk/*`). The master spec is
[docs/spec/2026-12-06-yc-sdk-1.0-design.md](docs/spec/2026-12-06-yc-sdk-1.0-design.md) (in Russian),
the single source of requirements. Each subproject (spec §11) gets its own design and plan that
reference it. Designs and plans live in `docs/superpowers/` and are local only (gitignored);
`docs/spec/` holds the master spec, and that is the copy to edit.

## White room (mandatory)

This SDK is a clean-room implementation. You may use ONLY:

- the master spec (`docs/spec/`) and subproject designs/plans written in this repo;
- the protos in the `cloudapi/` submodule (github.com/yandex-cloud/cloudapi);
- public Yandex Cloud documentation (https://yandex.cloud/docs);
- `services/endpoints/dynamic_endpoints.go` from github.com/yandex-cloud/go-sdk (branch `v2`),
  as data only, for harvesting the endpoint map;
- documentation of npm dependencies and of specifications (gRPC, protobuf, OpenTelemetry semconv,
  JWT RFC 7519/7518).

FORBIDDEN: the `yandex-cloud/nodejs-sdk` repository and any of its forks; the source code of any
`@yandex-cloud/*` npm package. Do not open, search, fetch, install or quote them, not even to
"just check". If a task seems to need them, stop and ask the owner.

Every implementer and reviewer subagent prompt MUST include this section verbatim.

## Commands

- `npm ci`: install (clone with `--recurse-submodules` to get `cloudapi/`)
- `npm run build`: `tsc -b` (project references; the root `tsconfig.json` lists every package)
- `npm test`: build, then `node --test` over `packages/*/dist/**/*.test.js`
- `npm run lint` / `npm run lint:fix`: Biome lint + format, check / apply
- `npm run clean`: delete every package's `dist` and `tsconfig.tsbuildinfo`; run it after deleting or
  renaming source files (`tsc -b --clean` leaves outputs of deleted sources, which would still be
  tested and packed)

## Conventions

- ESM only, Node.js >= 22.12. Relative imports carry the `.js` extension.
- Tests: `node:test` + `node:assert/strict`, colocated as `src/**/*.test.ts`, compiled with the
  package and run from `dist`. Import the public API by package name (`@yc-sdk/core`) and internals
  by relative path.
- New package `packages/<x>`: a `package.json` modeled on `packages/core/package.json` (spec §2
  fields), a `README.md`, copies of the root `LICENSE` and `NOTICE`, a `tsconfig.json` extending
  `../../tsconfig.base.json` with `references` to every `@yc-sdk/*` package it imports (without
  them `tsc -b` can build it before its dependencies), and a reference in the root `tsconfig.json`.
- `files` in every package is `["dist", "!dist/**/*.test.*", "NOTICE"]`: npm does not ship
  `NOTICE` on its own, and tests must stay out of the tarball.
- Runtime dependencies are limited by spec §8.1; do not add others.
- Commit messages follow Conventional Commits.
