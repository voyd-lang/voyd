// Prepare a new, reviewable trio outside the active seed directory.
// Run after a clean bootstrap of the committed bridge revision.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { runtimeObjectVersion } from "@voyd-lang/lib/compiler-assets.js";
import { librarySources } from "../library-sources.mjs";
import { buildRoot, compilerSources } from "./driver.mjs";
import { fingerprint, readBuild, runtimeInputs } from "./inputs.mjs";
import { runtimeSources } from "./runtime.mjs";
import { checkFeatures, readSeed } from "./seed.mjs";

const [version] = process.argv.slice(2);
if (!/^v[1-9][0-9]*$/.test(version))
  throw new Error("Specify a new seed version, for example v2");
const stage = join(buildRoot, "stage3.wasm");
const build = readBuild(stage);
const hash = (value) => fingerprint(JSON.stringify(value));
assert.equal(
  build.inputs,
  runtimeInputs(),
  "Run npm run bootstrap:selfhost after changing build inputs",
);
assert.equal(
  build.sources,
  hash(compilerSources()),
  "Rebuild after changing compiler sources",
);
const seed = await readSeed(stage);
const compiler = readFileSync(stage);
assert(
  compiler.equals(readFileSync(join(buildRoot, "stage2.wasm"))),
  "Stage 2 differs from stage 3",
);
await checkFeatures(seed);

const command = (name, ...args) =>
  execFileSync(name, args, { encoding: "utf8" }).trim();
const manifest =
  JSON.stringify(
    {
      version,
      origin: {
        revision: command("git", "rev-parse", "HEAD"),
        node: process.version,
        npm: command("npm", "--version"),
        builder: hash(runtimeSources()),
        library: hash(librarySources()),
      },
      abi: ABI_SECTION,
      runtimeObjectVersion,
      ...build,
    },
    null,
    2,
  ) + "\n";
const out = join(buildRoot, "candidate-" + version);
mkdirSync(out);
for (const [name, bytes] of Object.entries({
  "compiler.wasm": compiler,
  "runtime.wasm": seed.runtime,
  "runtime-instrumented.wasm": seed.instrumented,
  "build.json": manifest,
}))
  writeFileSync(join(out, name), bytes, { flag: "wx" });
console.log(out);
console.log("Manifest SHA-256 " + fingerprint(manifest));
