// Fingerprints are for source-CLI cache invalidation. In particular, a
// deletion or a checkout that resets mtimes must invalidate the result.
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");

export function fingerprint(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

export function runtimeInputs() {
  const patterns = [
    "packages/compiler/src/codegen/{wasm,continuations}/*.ts",
    "packages/compiler/src/library.generated.ts",
    "packages/lib/src/lib/{binaryen-features,compiler-assets,wasm-exports}.ts",
    "scripts/selfhost/{bootstrap,driver,inputs,runtime}.mjs",
  ];
  const files = globSync(patterns, { cwd: root })
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
  const hashes = files.map((file) => [
    file,
    fingerprint(readFileSync(join(root, file))),
  ]);
  // The assembler version is part of the object format. Read the lock
  // without loading the assembler on the warm path.
  const lock = JSON.parse(
    readFileSync(join(root, "package-lock.json"), "utf8"),
  );
  return fingerprint(
    JSON.stringify([lock.packages["node_modules/binaryen"]?.version, hashes]),
  );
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
