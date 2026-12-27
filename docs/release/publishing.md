# Release checks and publishing

Use Node 26, npm 11.21.3 and the repository root. The extension audit also uses
`unzip`. All package and VS Code extension names come from the
[release manifest](../../scripts/release/manifest.mjs).

## Local validation

From a clean checkout, install dependencies and run all release gates.

```sh
npm ci --include=optional
npm run release:list
npm run release:check -- --all
```

The check cleans the build directories, forces a full build, runs
`npm run check` and `npm run test:uncached`, packages the VSIX and inspects
the resulting files. The built CLI regenerates package adapter bindings in a
temporary directory for a byte-for-byte comparison. The full test suite covers the same compiler across
consumers, including native tests, the acceptance suite and CLI distribution
tests. The opt-in measurements run separately with
`npm run test:acceptance:measure`. These commands leave package versions, tags
and registries unchanged.

For a quick audit of an existing build, use the standalone inspector.

```sh
npm run release:inspect -- --targets @voyd-lang/cli,@voyd-lang/sdk
npm run --workspace voyd-vscode package
npm run release:inspect -- --all
```

The inspector uses offline `npm pack --dry-run --ignore-scripts` and reads the
VSIX directly. It checks installed exports and executables, the SDK's
compiler, analyzer and runtime assets, the Markdown adapter's generated contract, the
extension's grammars and server, and every distributable Voyd module. It
rejects stray tests, placeholder artifacts, and TypeScript output whose
source disappeared. A full clean build also refreshes generated bundles.

## Preparing a release

Use a clean branch separate from `main`. Set `VERSION` to the chosen new
version before running this command.

```sh
npm run release:prepare -- --all --version "$VERSION" --no-commit
```

Preparation updates selected package versions, internal ranges, the lockfile
and, when selected, the two version functions in `packages/std/src/version.voyd`.
It runs release checks and stages only the expected release files. Omitting
`--no-commit` creates the release commit. Use `--bump patch`, `--bump minor`
or `--bump major` for an ordinary increment from a stable version. Use
`--targets @voyd-lang/std,@voyd-lang/sdk` to prepare a subset.
The SDK ships the verified compiler. The code generation workspace under
`packages/compiler` is private and has no release target.

Review the version changes and merge through the normal pull request flow.
Keep optional release notes under `docs/release/v<version>-notes.md`.

## Dispatching the release workflow

These commands contact GitHub. Use a clean `main` matching `origin/main`.
The first command dispatches a remote dry run. The second publishes publicly.

```sh
npm run release:publish -- --all --dry-run
npm run release:publish -- --all
```

The [workflow](../../.github/workflows/release.yml) validates the checkout,
builds and tests before the publishing step, and rechecks package contents.
npm packages publish in dependency order. The extension uses the inspected
VSIX by default. Release creation follows successful publication. Supply
`--skip-github-release` to omit it. Mixed package versions need an explicit
`--github-tag` for a GitHub release. An optional `--notes-file` must point to
a file inside the repository. `--tag next` selects the npm distribution tag.

The workflow expects npm packages to exist already and uses the repository
trusted publisher for `voyd-lang/voyd`, workflow `release.yml`. Each npm target
must declare the repository URL and the shared `prepublishOnly` guard.
For an extension release configure the `VSCE_PAT` Actions secret. The workflow
requests `id-token: write` for npm and `contents: write` for GitHub releases.
Only the publishing step receives the Marketplace and GitHub tokens explicitly.
