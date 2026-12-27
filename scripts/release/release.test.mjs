import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { validateArchive } from "./archive.mjs";
import { includeDependency } from "./local-packages.mjs";
import {
  parseReleaseArgs,
  readTargetPackageJson,
  repoRoot,
  sortNpmTargetsForPublish,
} from "./manifest.mjs";
import { releaseRequest } from "./request.mjs";
import {
  nextVersion,
  replaceStdSourceVersion,
  versionedFiles,
} from "./versions.mjs";

it("selects optional native packages for the consumer's libc and enforces required dependencies", () => {
  const binary = {
    name: "binary",
    parent: { name: "host", optionalDependencies: { binary: "1" } },
    manifest: { os: ["linux"], cpu: ["x64"], libc: ["musl"] },
    environment: { os: "linux", cpu: "x64", libc: "glibc" },
  };
  expect(includeDependency(binary)).toBe(false);
  expect(
    includeDependency({
      ...binary,
      environment: { ...binary.environment, libc: "musl" },
    }),
  ).toBe(true);
  expect(includeDependency({ ...binary, manifest: undefined })).toBe(false);
  const required = { ...binary, parent: { name: "host" } };
  expect(() => includeDependency(required)).toThrow(/Unsupported platform/);
  expect(() => includeDependency({ ...required, manifest: undefined })).toThrow(
    /Missing installed dependency binary for host/,
  );
});

it("selects only registered release targets and rejects malformed options", () => {
  const name = "@voyd-lang/sdk";
  expect(
    parseReleaseArgs(["--target", name, "--targets", name]).targetNames,
  ).toEqual([name]);
  for (const args of [
    [],
    ["--all", "--target", name],
    ["--target", "__proto__"],
    ["--target", "@voyd-lang/compiler"],
    ["--targets", name + ","],
    ["--all", "--dry-rnu"],
  ]) {
    expect(() => parseReleaseArgs(args)).toThrow();
  }
});

it("publishes selected npm dependencies before dependents while keeping VSIX separate", () => {
  const { targetNames } = parseReleaseArgs(["--all"]);
  expect(targetNames).toContain("voyd-vscode");
  const order = sortNpmTargetsForPublish([...targetNames].reverse());
  expect(order).not.toContain("voyd-vscode");
  for (const name of order) {
    const deps = Object.keys(readTargetPackageJson(name).dependencies ?? {});
    for (const dependency of deps.filter((dep) =>
      dep.startsWith("@voyd-lang/"),
    )) {
      expect(order).toContain(dependency);
      expect(order.indexOf(dependency)).toBeLessThan(order.indexOf(name));
    }
  }
});

it("accepts only explicit manifest, lockfile and std version edits in preparation", () => {
  const files = [
    "packages/sdk/package.json",
    "package-lock.json",
    "packages/std/src/version.voyd",
  ];
  expect(versionedFiles(files.join("\0") + "\0")).toEqual(files);
  expect(() => versionedFiles("")).toThrow(/no files/);
  expect(() =>
    versionedFiles(
      'apps/cli/package.json\0release files/package "notes".json\0',
    ),
  ).toThrow(/Unexpected release change/);
});

it("requires each standard library version exactly once and detects source drift", () => {
  const file = path.join(repoRoot, "packages/std/src/version.voyd");
  const source = fs.readFileSync(file, "utf8");
  const { version } = readTargetPackageJson("@voyd-lang/std");
  expect(replaceStdSourceVersion(source, version)).toBe(source);
  const short = 'pub fn std_version() -> String = "1.0.1"\n';
  const block = 'pub fn language_version() -> String\n  "1.0.1"\n';
  expect(replaceStdSourceVersion(short + block, "2.0.0")).toBe(
    (short + block).replaceAll("1.0.1", "2.0.0"),
  );
  expect(() => replaceStdSourceVersion(short, version)).toThrow(
    /language_version/,
  );
  expect(() => replaceStdSourceVersion(source + block, version)).toThrow(
    /language_version/,
  );
});

it("distinguishes exact versions and ordinary version increments", () => {
  const current = "4.2.1";
  expect(nextVersion({ current, bump: "minor" })).toBe("4.3.0");
  expect(nextVersion({ version: "1.0.0-rc.2+build.4" })).toBe(
    "1.0.0-rc.2+build.4",
  );
  expect(() =>
    nextVersion({ current, bump: "major", version: current }),
  ).toThrow();
  expect(() => nextVersion({ current: "1.0.0-rc.2", bump: "patch" })).toThrow();
  for (const version of ["2.01.1", "abc", "1.2.3-01", "1.2.3-.bad"]) {
    expect(() => nextVersion({ version })).toThrow();
  }
});

it("checks installed entry points, catches stale builds, and ignores workspace conditions", () => {
  const name = "@voyd-lang/package-adapter";
  const { version } = readTargetPackageJson(name);
  const entries = [
    "package.json",
    "dist/index.js",
    "dist/index.d.ts",
    "dist/runtime.js",
    "dist/runtime.d.ts",
  ];
  const verify = (files) =>
    validateArchive({
      name,
      version,
      files: files.map((file) => ({ path: file })),
    });
  expect(() => verify(entries)).not.toThrow();
  expect(() => verify(entries.slice(0, 2))).toThrow(/index.d.ts/);
  expect(() => verify(entries.slice(0, 3))).toThrow(/runtime.js/);
  expect(() => verify([...entries, "src/index.ts"])).toThrow(/repository-only/);
  expect(() => verify([...entries, "dist/removed.js"])).toThrow(/stale output/);
  expect(() => verify([...entries, "dist/example.test.js"])).toThrow(
    /repository-only/,
  );
});

it("requires the full source-only library and rejects compiled leftovers", () => {
  const name = "@voyd-lang/std";
  const { version } = readTargetPackageJson(name);
  const files = [
    "package.json",
    ...fs.globSync("src/**/*.voyd", {
      cwd: path.join(repoRoot, "packages/std"),
    }),
  ]
    .filter((file) => !file.endsWith(".test.voyd"))
    .map((file) => ({ path: file.replaceAll("\\", "/") }));
  expect(() => validateArchive({ name, version, files })).not.toThrow();
  expect(() =>
    validateArchive({
      name,
      version,
      files: files.filter((file) => file.path !== "src/array.voyd"),
    }),
  ).toThrow(/array.voyd/);
  expect(() =>
    validateArchive({
      name,
      version,
      files: [...files, { path: "dist/index.js" }],
    }),
  ).toThrow(/repository-only/);
});

it("keeps dry runs inert and rejects unsafe or ambiguous workflow input", () => {
  const valid = {
    targets: "@voyd-lang/cli",
    dry_run: false,
    github_release: true,
    npm_tag: "next",
    github_release_notes_file: "README.md",
  };
  expect(releaseRequest(valid).github.args).toEqual([
    "--notes-file",
    "README.md",
  ]);
  expect(releaseRequest({ ...valid, dry_run: true }).github).toBeUndefined();
  for (const change of [
    { dry_run: "false" },
    { github_tag: "--wrong" },
    { npm_tag: "--otp" },
    { vscode_release: "minor" },
    { github_release_notes_file: path.join(repoRoot, "README.md") },
  ]) {
    expect(() => releaseRequest({ ...valid, ...change })).toThrow();
  }
});
