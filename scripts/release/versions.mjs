import fs from "node:fs";
import path from "node:path";
import {
  listWorkspacePackageJsonPaths,
  readJson,
  readTargetPackageJson,
  repoRoot,
  writeJson,
} from "./manifest.mjs";
import { run } from "./runner.mjs";

const stdPath = path.join(repoRoot, "packages/std/src/version.voyd");

export function versionSelectedTargets({ targetNames, bump, version }) {
  const versions = new Map(
    targetNames.map((name) => [
      name,
      nextVersion({
        current: readTargetPackageJson(name).version,
        bump,
        version,
      }),
    ]),
  );
  const updates = listWorkspacePackageJsonPaths().flatMap((file) => {
    const pkg = readJson(file);
    const before = JSON.stringify(pkg);
    if (versions.has(pkg.name)) pkg.version = versions.get(pkg.name);
    for (const group of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const dependency of Object.keys(pkg[group] ?? {})) {
        if (versions.has(dependency))
          pkg[group][dependency] = "^" + versions.get(dependency);
      }
    }
    return JSON.stringify(pkg) === before ? [] : [{ file, pkg }];
  });
  const stdVersion = versions.get("@voyd-lang/std");
  if (stdVersion) {
    const source = fs.readFileSync(stdPath, "utf8");
    const updated = replaceStdSourceVersion(source, stdVersion);
    if (source !== updated) fs.writeFileSync(stdPath, updated);
  }
  for (const { file, pkg } of updates) writeJson(file, pkg);
  run("npm", ["install", "--package-lock-only", "--ignore-scripts"]);
  return [...new Set(versions.values())];
}

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const prerelease = "(?:0|[1-9]\\d*|[\\dA-Za-z-]*[A-Za-z-][\\dA-Za-z-]*)";
const exact = new RegExp(
  stable.source.slice(0, -1) +
    "(?:-" +
    prerelease +
    "(?:\\." +
    prerelease +
    ")*)?(?:\\+[\\dA-Za-z-]+(?:\\.[\\dA-Za-z-]+)*)?$",
);

export function nextVersion({ current, bump, version }) {
  if (Boolean(bump) === Boolean(version)) {
    throw new Error("Choose --bump patch|minor|major or --version <x.y.z>.");
  }
  if (version) {
    if (!exact.test(version))
      throw new Error("Invalid semantic version " + version);
    return version;
  }
  if (!stable.test(current))
    throw new Error("Supply an exact version for a prerelease.");
  const [major, minor, patch] = current.split(".").map(Number);
  if (bump === "patch") return [major, minor, patch + 1].join(".");
  if (bump === "minor") return [major, minor + 1, 0].join(".");
  if (bump === "major") return [major + 1, 0, 0].join(".");
  throw new Error("Unexpected version bump " + bump);
}

export function replaceStdSourceVersion(source, version) {
  for (const name of ["std_version", "language_version"]) {
    const declaration = new RegExp(
      "^(pub fn " +
        name +
        '\\(\\) -> String(?:[ \\t]*=[ \\t]*|\\r?\\n +))"[^"]+"',
      "gm",
    );
    if (source.match(declaration)?.length !== 1) {
      throw new Error("Expected one std version definition for " + name);
    }
    source = source.replace(
      declaration,
      (_, prefix) => prefix + JSON.stringify(version),
    );
  }
  return source;
}

export function versionedFiles(raw) {
  const changes = raw.split("\0").filter(Boolean);
  if (!changes.length) throw new Error("The release plan changed no files.");
  for (const file of changes) {
    if (
      !/^(?:(?:apps|packages|tests)\/[^/]+\/package\.json|package-lock\.json|packages\/std\/src\/version\.voyd)$/.test(
        file,
      )
    ) {
      throw new Error("Unexpected release change in " + file);
    }
  }
  return changes;
}
