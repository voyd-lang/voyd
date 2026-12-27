// The build host supplies sources and checks the published host boundary.
// Both the assembler and the Wasm definitions live in the Voyd project.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  adapterExports,
  callbackExports,
  cleanupExports,
  outcomeExports,
  panicExports,
  unsignedExports,
  valueExports,
} from "@voyd-lang/lib/wasm-exports.js";
import { runWasm } from "@voyd-lang/sdk/js-host";
import { librarySources } from "../library-sources.mjs";
import { runtimeFiles, sourceRoot } from "./inputs.mjs";

export function runtimeSources() {
  return {
    entry: "/src/runtime/builder.voyd",
    root: "/src",
    files: runtimeFiles().map((name) => ({
      file: "/src/" + name,
      source: readFileSync(join(sourceRoot, name), "utf8"),
    })),
    packages: [],
    include_tests: false,
    optimize: true,
  };
}

export async function assembleRuntime(wasm) {
  const library = Object.entries(librarySources()).map(([file, source]) => ({
    file,
    source,
  }));
  const build = async (instrument) => {
    const bytes = await runWasm({
      wasm,
      entryName: "runtime",
      args: [library, instrument],
    });
    const module = new WebAssembly.Module(bytes);
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const groups = {
      "": panicExports,
      values: valueExports,
      unsigned: unsignedExports,
      adapters: adapterExports,
      callbacks: callbackExports,
      cleanup: cleanupExports,
      outcomes: outcomeExports,
    };
    const expected = Object.entries(groups).flatMap(([group, entries]) =>
      Object.keys(entries).map((key) => (group ? key + ":" + group : key)),
    );
    const actual = WebAssembly.Module.exports(module)
      .map((e) => e.name)
      .filter((name) => name.startsWith("$") && !name.startsWith("$metric."));
    assert.deepEqual(
      actual.sort(),
      expected.sort(),
      "Runtime host exports changed",
    );
    return bytes;
  };
  return { runtime: await build(false), instrumented: await build(true) };
}
