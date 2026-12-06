# Releasing

All packages share one version, which the generator takes from `packages/core/package.json`. The
Release workflow (`.github/workflows/release.yml`) publishes the version committed on `main`; it
never bumps versions itself. Weekly automated releases are not set up yet.

## One-time setup

### npm

1. Enable two-factor authentication on the npm account that owns the `yc-sdk` organization.
2. Create a granular access token: packages and scopes, read and write, scope `@yc-sdk`; enable
   "Bypass two-factor authentication"; expiration 7 days. Save it as the repository secret
   `NPM_TOKEN`. It is needed for the first release only: trusted publishing can be configured only
   for a package that already exists on npm.

### Yandex Cloud (live smoke)

1. Use a dedicated cloud, or a folder in a cloud with room under the `vpc.networks.count` quota
   (2 networks per cloud by default): each smoke run creates one network.
2. Create a service account with the `vpc.privateAdmin` role on the folder. No other role is
   needed: a service account gets an IAM token for its own key without roles, endpoint discovery
   needs no authorization, and operations are authorized by their resource.
3. Create an authorized key: `yc iam key create --service-account-name <name> -o key.json`. Save
   the whole JSON as the repository secret `YC_SA_KEY`, then delete the file.
4. Save the folder ID as the repository variable `YC_FOLDER_ID`.
5. Run the Smoke workflow (Actions → Smoke → Run workflow) and check that it passes.

## Releasing a version

1. Bump the version in a pull request:

   ```sh
   npm pkg set version=<version> -w packages/core
   npm run generate
   ```

   The generator writes the version into every package and its `@yc-sdk/*` dependencies; CI checks
   that the committed result matches a fresh run.
2. Merge, then run the Release workflow on `main` (Actions → Release → Run workflow). It runs the
   checks and the live smoke, publishes every package not yet on npm with provenance (dist-tag
   `next` for a prerelease such as `1.0.0-rc.0`, `latest` otherwise) and pushes the tag
   `v<version>`.
3. If publishing fails midway, run the workflow again: packages already published are skipped. A
   published version cannot be republished; fix a broken release with a new version.

## First release: 1.0.0-rc.0, 1.0.0-rc.1, 1.0.0

1. Release `1.0.0-rc.0` as above. While the `NPM_TOKEN` secret exists, the workflow publishes with
   it. npm sets `latest` on the first version of a new package even with `--tag next`, so
   `1.0.0-rc.0` is also `latest` until `1.0.0`.
2. Open the pull request that bumps the version to `1.0.0-rc.1` and get CI green, but do not merge
   it yet.
3. In one sitting: a new trusted publisher configuration expires if it is not used for a
   successful publish within 2 days of creation, and the rest of the steps depend on it.
   - Configure trusted publishing for every package (npm >= 11.15, `npm login`; the first call asks
     for a one-time password, then npm offers to skip it for 5 minutes):

     ```sh
     for d in packages/*/; do
       npm trust github "$(node -p "require('./${d}package.json').name")" \
         --file release.yml --repo yc-sdk/js --allow-publish --yes
       sleep 2
     done
     ```

   - Delete the `NPM_TOKEN` repository secret, so that the workflow must use OIDC. Do not revoke
     the token on npmjs.com yet.
   - Merge the `1.0.0-rc.1` pull request and run the Release workflow: the first publish through
     OIDC. If it fails on authentication, put the secret back to recover and investigate.

   An expired configuration cannot be used or edited: list it with `npm trust list <package>`,
   revoke it with `npm trust revoke <package> --id=<trust-id>` and create it again.
4. Only after `1.0.0-rc.1` is published through OIDC: revoke the token on npmjs.com and disallow
   token publishing:

   ```sh
   for d in packages/*/; do
     npm access set mfa=publish "$(node -p "require('./${d}package.json').name")"
   done
   ```

   After the first package, check on npmjs.com (package → Settings → Publishing access) that
   "Require two-factor authentication and disallow tokens" is selected. The same page is the
   fallback if the CLI asks for a one-time password per package or fails.
5. Release `1.0.0` as above. The workflow publishes through OIDC, the path weekly releases will
   use.
6. Check in an empty directory:

   ```sh
   npm init -y && npm pkg set type=module && npm i @yc-sdk/core @yc-sdk/serverless
   npm ls --omit=dev --all   # no axios, luxon, lodash, log4js, jsonwebtoken
   npm audit signatures      # attestations verified
   ```

   The npm page of every package shows the provenance badge. Copy the quickstart from the README,
   run `npm i @yc-sdk/core @yc-sdk/vpc` and run it against the test folder.

## A release that adds a package

Trusted publishing can be configured only for a package that already exists on npm. When
`npm run generate` adds a package (a new folder in cloudapi), a Release without a token would
publish the packages that sort before it and fail on the new one. Before running Release for such a
version, create a granular token as in One-time setup and save it as `NPM_TOKEN` again. Packages
with a trusted publisher publish through OIDC, the new one with the token, still with provenance
(npm tries OIDC first and falls back to the token). Then configure the new package and delete the
secret and revoke the token:

```sh
npm trust github <name> --file release.yml --repo yc-sdk/js --allow-publish --yes
npm access set mfa=publish <name>
```

## A leaked network

If a smoke run is killed in the middle of `operations.ts`, its network stays in the folder (name
`yc-sdk-example-<timestamp>`, label `yc-sdk-example=true`) and takes one slot of the quota:

```sh
yc vpc network list --folder-id <folder-id>
yc vpc network delete <network-id>
```
