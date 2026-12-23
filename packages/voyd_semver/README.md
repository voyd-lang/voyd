# voyd_semver

A pure Voyd library for the numeric core of a release version. It accepts exactly
three decimal components such as `1.10.0`. Each component fits in a nonnegative
`i32` and has no leading zeroes unless it is zero. Signs, whitespace, a leading
`v`, prerelease suffixes and build metadata are outside this format.

## Try it

Run `npm ci` at the repository root to link this private workspace into
`node_modules`. A Voyd application in the checkout can then import its public
names from `pkg::voyd_semver`.

```voyd
use pkg::voyd_semver::{ Version, parse }

pub fn main() -> String
  let minimum = Version { major: 1, minor: 10, patch: 0 }
  match parse("1.9.7")
    Some { value }:
      if value < minimum:
        "Upgrade to ${minimum.to_string()}"
      else:
        "Current"
    None: "Invalid version"
```

This returns `Upgrade to 1.10.0`. Save it as `release.voyd` at the repository
root and run `node apps/cli/bin/vt.js --run release.voyd`.

## API

- `parse(text)` accepts a `String` or `StringSlice`. It returns
  `Optional<Version>` and gives `None` for malformed or oversized input.
- `Version` exposes `major`, `minor` and `patch`. If you construct one directly,
  supply nonnegative components.
- Compare versions with `==`, `!=`, `<`, `<=`, `>` or `>=`. Import
  `compare` for a three-way comparison that returns `-1`, `0` or `1`.
- `bump_major()`, `bump_minor()` and `bump_patch()` return new versions,
  resetting less significant components to zero. Incrementing an
  `i32` at its maximum causes a checked overflow panic.
- `to_string()` formats the three components with dots between them.

## Native tests

From the repository root, run the same tests with and without optimization.

```sh
node apps/cli/bin/vt.js test packages/voyd_semver/src --fail-empty-tests
node apps/cli/bin/vt.js test packages/voyd_semver/src --fail-empty-tests --opt
```
