// Fingerprints are for source-CLI cache invalidation. In particular, a
// deletion or a checkout that resets mtimes must invalidate the result.
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");

export function fingerprint(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

export const sourceRoot = join(root, "packages/compiler/selfhost/src");

export function runtimeFiles() {
  return globSync(
    [
      "runtime/**/*.voyd",
      "{source,binary,float_literal,runtime_schema,runtime_symbols}.voyd",
    ],
    { cwd: sourceRoot },
  )
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
}

export function runtimeInputs() {
  const patterns = [
    ...runtimeFiles().map((name) => "packages/compiler/selfhost/src/" + name),
    "scripts/library-sources.mjs",
    "packages/{std,web}/src/**/*.voyd",
    "packages/lib/src/lib/{compiler-assets,compiler-files,wasm-exports}.ts",
    "packages/compiler/selfhost/seed/current.json",
    "packages/compiler/selfhost/seed/**/{build.json,*.wasm}",
    "scripts/selfhost/{bootstrap,driver,inputs,runtime,seed}.mjs",
  ];
  const files = globSync(patterns, { cwd: root })
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
  const hashes = files.map((file) => [
    file,
    fingerprint(readFileSync(join(root, file))),
  ]);
  return fingerprint(JSON.stringify(hashes));
}

export function readBuild(path) {
  try {
    const value = JSON.parse(
      readFileSync(join(dirname(path), "build.json"), "utf8"),
    );
    return value && typeof value === "object" ? value : {};
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return {};
    throw error;
  }
}
