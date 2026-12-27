// Compile with the same SDK as the other conformance lanes. Never instantiate
// or run a Voyd export here. The native driver consumes only files on disk.
import { globSync, writeFileSync } from "node:fs";
import { fixtureCompiler } from "../selfhost/fixture-compiler.mjs";
import { join } from "node:path";
import {
  loadConformanceManifest,
  resolveConformanceEntry,
} from "../../tests/conformance/src/manifest.js";

const dir = process.argv[2];
const sdk = await fixtureCompiler();
const builds = [];
for (const suite of loadConformanceManifest().suites) {
  const cases = suite.cases.filter(({ expect }) =>
    ["equals", "panic", "cancelled"].includes(expect.kind),
  );
  if (!cases.length) continue;
  for (const mode of suite.modes) {
    await compile({
      id: suite.id,
      entryPath: resolveConformanceEntry(suite.entry),
      mode,
      cases,
    });
  }
}
const native = [
  "tests/conformance/acceptance/language.voyd",
  ...globSync("packages/*/src/**/*.test.voyd").sort(),
];
for (const entryPath of native) {
  const id = entryPath.replaceAll(/[\\/]/g, ".");
  for (const mode of ["debug", "optimized"]) {
    await compile({ id, entryPath, mode });
  }
}
for (const mode of ["debug", "optimized"]) {
  await compile({
    id: "adapter",
    mode,
    entryPath: "tests/integration/fixtures/runtime/src/main.voyd",
    adapter: true,
  });
}
writeFileSync(join(dir, "builds.json"), JSON.stringify(builds));

async function compile({ id, entryPath, mode, cases, adapter = false }) {
  const result = await sdk.compile({
    entryPath,
    optimize: mode === "optimized",
    includeTests: !cases && !adapter,
    instrument: adapter,
  });
  if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
  const file = `${id}.${mode}.wasm`;
  writeFileSync(join(dir, file), result.wasm);
  builds.push({ file, mode, cases, adapter });
}
