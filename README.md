# OZ Modules

Build a Signal filter in its own repository. The example passes failed deployments and rollbacks at warning severity or higher. The release consists of one file, [module.json](module.json). A host can load it at runtime without installing this repository or running its JavaScript.

## Try it

Use Node.js 24 or newer. No OZ account, private checkout or access token is required.

```sh
git clone https://github.com/OpZero-sh/oz-modules.git
cd oz-modules
npm ci --ignore-scripts
npm test
npm run check
npm run evaluate -- '{"type":"deploy.failed","severity":"warning"}'
npm run evaluate -- '{"type":"deploy.succeeded","severity":"critical"}'
```

The two previews print `passed` and `filtered`. To build your own filter, fork this repository, change the module ID and rule, and update the example cases in [contract.test.js](contract.test.js). Keep the negative tests. Pull requests run a dependency audit, contract tests and manifest validation with read-only repository permissions.

## Runtime contract

| Field | Accepted value |
| --- | --- |
| `manifestVersion`, `kind`, `trust` | `1`, `runtime`, `third-party` |
| `id`, `version` | Lowercase slug up to 48 characters, numeric `major.minor.patch` |
| `capabilities` | Exactly `["signals.evaluate/v1"]` |
| `permissions`, `dependencies` | Empty arrays |
| `rule.eventTypes` | 1–16 distinct event types, exact match |
| `rule.minSeverity` | Inclusive floor, ordered debug, info, notice, warning, error, critical |

The host checks the event type and severity. It owns authentication, action policy and storage. A match alone authorizes no action. The module receives no payload, secrets or network access. The preview takes normalized events only.

The [validator](contract.js) requires UTF-8 JSON up to 8 KiB with the example's key order, two-space indentation and one final newline. It rejects unknown fields. The CLI prints the SHA-256 of the exact release bytes.

## Verify a release

Maintainers push a reviewed tag matching the manifest version, such as `v0.1.0`. A separate tag job attests the JSON and publishes a GitHub prerelease. Forks must explicitly choose their own publishing repository in the workflow. The release job never installs dependencies or runs author scripts.

With an authenticated GitHub CLI, supply the **independently reviewed** tag, full commit and SHA-256 as `TAG`, `COMMIT` and `DIGEST`. Run in an empty directory.

```sh
set -eu
repo=OpZero-sh/oz-modules
gh release download "$TAG" -R "$repo" -p module.json
printf '%s  module.json\n' "$DIGEST" | shasum -a 256 -c -
gh attestation verify module.json -R "$repo" \
  --signer-workflow "$repo/.github/workflows/module.yml" \
  --source-ref "refs/tags/$TAG" --source-digest "$COMMIT" \
  --deny-self-hosted-runners
```

The consumer must validate the bytes independently and test expected results in staging. Keep the approved pin in the consuming repository. Roll back by restoring the previous reviewed pin or removing the first one. Publishing a tag grants no installation or production access.

This prototype covers one declarative Signal capability. It includes no hosted registry, Launch deployment, general code execution or build-time package support.
