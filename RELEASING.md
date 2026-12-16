# Releasing

All packages share one version, which the generator takes from `packages/core/package.json`. The
Release workflow (`.github/workflows/release.yml`) runs on Tuesdays at 06:17 and 07:17 UTC and on
demand. Every run does exactly one step, chosen from `main` (the mode is shown as
`### Release: <mode>` in the run summary):

1. `publish`: the current version is not fully released (some package is missing on npm at that
   version, or the tag `v<version>` is missing). The run checks and publishes the current commit
   with provenance and creates the GitHub Release and tag. Packages already on npm are skipped.
2. `land`: the version is fully released. The run updates cloudapi to its latest tag, runs
   `npm run harvest` and `npm run generate`; if the shipped code (`packages/`, without tests)
   differs from the tag `v<version>`, it bumps the minor, commits `chore(release): <version>`,
   checks it, runs the live smoke and pushes the commit to `main`.
3. `none`: nothing shipped changed. Nothing is committed or published.

A landed commit is published by the next run, so that npm provenance points at the release commit
itself. That is why the 07:17 run only publishes: it ships what the 06:17 run landed.

## Release now

Actions → Release → Run workflow on `main`. If the run landed a release commit (`Release: land`),
run it again, or wait for the next scheduled run, to publish it. Start the second run after the
first one has finished: a run dispatched while another is still running is queued with the old
`main` SHA, rebuilds the land and its push is rejected. If a `land` run is not followed by a
`publish` run (for example the 07:17 run started before the land finished and ended as `none`),
Run workflow once more.

## Dry run

The `dry_run` input runs the checks and the live smoke on any branch, and never lands or publishes:

```sh
gh workflow run release.yml --ref <branch> -f dry_run=true
```

## Major versions and prereleases

The pipeline only bumps the minor. For a major version or a prerelease, bump in a pull request:

```sh
npm pkg set version=<version> -w packages/core
npm run generate
```

The generator writes the version into every package and its `@yc-sdk/*` dependencies; CI checks
that the committed result matches a fresh run. Merge, then Run workflow: the run sees an
unreleased version and publishes it (dist-tag `next` for a prerelease such as `2.0.0-rc.0`,
`latest` otherwise). In a prerelease the pipeline raises the rc number and never leaves the
prerelease by itself: leave it with another bump pull request.

## When a run is red

| Cause                           | Job         | What to do                                                                                                                                                                         |
| ------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resolve gate or probe `FAIL`    | `prepare`   | Fix `tools/codegen/endpoints/overrides.json` by the candidates in the output (PR); the next run releases                                                                           |
| Package missing on npm          | `prepare`   | See "A release that adds a package"                                                                                                                                                |
| lint, test, examples            | `prepare`   | Investigate; usually a new construct in the protos, fix the generator in a PR                                                                                                      |
| Smoke                           | `smoke`     | Investigate; for a leaked network see "A leaked network"                                                                                                                           |
| Push rejected (`main` moved on) | `land`      | Nothing: the next run rebuilds                                                                                                                                                     |
| Publish failed midway           | `publish`   | Rerun Release (published packages are skipped), or wait for the next run                                                                                                           |
| Probe `STALE` or `MISSING`      | `attention` | Fix `overrides.json` as printed (PR); for `MISSING` (usually protos published before the service), an `unreachable` entry or a rule by the candidates. The release itself went out |

GitHub emails scheduled-run failures to the user who last changed the `cron` lines of the
workflow. GitHub also disables scheduled workflows in a public repository after 60 days without
repository activity; release commits keep it active.

## A release that adds a package

A new folder in cloudapi makes a new package. Trusted publishing can be configured only for a
package that already exists on npm, so the run fails before smoke with `<name> is not on npm yet`,
and nothing is landed or published until you do this, for each new name:

```sh
dir=$(mktemp -d) && cd "$dir"
npm init -y >/dev/null && npm pkg set name=<name> version=0.0.0
npm publish --access public   # asks for a one-time password
# wait until https://registry.npmjs.org/<name> answers 200: a new package goes through npm checks, up to ~15 minutes
npm trust github <name> --file release.yml --repo yc-sdk/js --allow-publish --yes
npm access set mfa=publish <name>
```

Then, within two days (a trusted publisher configuration expires if it is not used for a
successful publish), run Actions → Release → Run workflow twice: the first run lands the release,
the second, started after the first one finishes, publishes it. The `0.0.0` placeholder exists so that every real version is published
from CI with provenance. An expired configuration cannot be used or edited: list it with
`npm trust list <name>`, revoke it with `npm trust revoke <name> --id=<trust-id>` and create it
again.

## One-time setup

### npm

Enable two-factor authentication on the npm account that owns the `yc-sdk` organization. The
workflow publishes through trusted publishing (OIDC) and needs no token.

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

## A leaked network

If a smoke run is killed in the middle of `operations.ts`, its network stays in the folder (name
`yc-sdk-example-<timestamp>`, label `yc-sdk-example=true`) and takes one slot of the quota:

```sh
yc vpc network list --folder-id <folder-id>
yc vpc network delete <network-id>
```
