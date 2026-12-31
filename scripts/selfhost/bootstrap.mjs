import { mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { fingerprint, runtimeInputs } from "./inputs.mjs";
import { strict as assert } from "node:assert";
import { blob, concat, section, utf8 } from "@voyd-lang/lib/wasm-sections.js";
import {
  compilerModule,
  runtimeObjectVersion,
  validateRuntimeObjects,
} from "@voyd-lang/lib/compiler-assets.js";
import { readSeed, seedRoot, checkSources, checkFeatures } from "./seed.mjs";
import { runtimeSources, assembleRuntime } from "./runtime.mjs";
import { buildRoot, compilerSources, compile, diagnostics } from "./driver.mjs";

const { values } = parseArgs({
  options: {
    from: { type: "string" },
    out: { type: "string", default: buildRoot },
    install: { type: "boolean" },
  },
});
const out = resolve(values.out);
if (out === seedRoot || out.startsWith(seedRoot + sep))
  throw new Error(
    "Keep the pinned seeds intact. Use a separate --out directory and verify the replacement before pinning.",
  );
const request = compilerSources();
const builder = runtimeSources();
const previous = await readSeed(values.from && resolve(values.from));
console.log("Verified bootstrap compiler " + previous.hash);
await checkFeatures(previous);
await checkSources(previous.compiler, [request, builder]);
// The old compiler must see its own matching runtime for both translations.
// Even a byte-identical source tree is translated from scratch.
const translate = async (project) =>
  buildWith(previous.compiler, previous.runtime, project);
const seed = await translate(request);
const assembler = await translate(builder);
const { runtime, instrumented } = await assembleRuntime(assembler);
const inputs = runtimeInputs();
validateRuntimeObjects(runtime, instrumented);
const first = compilerModule(seed);
report("stage1", seed);
const second = await rebuild(first, "stage2");
const third = await rebuild(second.module, "stage3");
assert.ok(Buffer.from(second.wasm).equals(third.wasm), "Stage 2 and 3 differ");
console.log("Stage 2 and stage 3 are byte-identical.");

// A working compiler must also reproduce its own runtime, including
// the measurement build. Verify this before publishing any new files.
const rebuilt = await buildWith(third.module, runtime, builder);
const checked = await assembleRuntime(rebuilt);
assert.ok(
  Buffer.from(runtime).equals(checked.runtime),
  "Runtime rebuild differs",
);
assert.ok(
  Buffer.from(instrumented).equals(checked.instrumented),
  "Instrumented runtime rebuild differs",
);
console.log("Both Voyd runtime objects are byte-identical after self-hosting.");
await checkFeatures({ compiler: third.module, runtime, instrumented });

// Link only the front end for editor clients. Copy the trusted source
// section, without shipping a runtime object or the backend to the editor.
const editor = { ...request, entry: "/src/analysis.voyd" };
const analysis = await buildWith(third.module, runtime, editor);
const comparison = await buildWith(second.module, runtime, editor);
assert(Buffer.from(analysis).equals(comparison), "Analyzer rebuild differs");
const [library] = WebAssembly.Module.customSections(
  new WebAssembly.Module(runtime),
  "voyd.library",
);
const analyzer = concat([
  analysis,
  section(0, [blob(utf8("voyd.library")), new Uint8Array(library)]),
]);
const module = new WebAssembly.Module(analyzer);
assert.deepEqual(WebAssembly.Module.imports(module), []);
const names = new Set(
  WebAssembly.Module.exports(module).map(({ name }) => name),
);
for (const name of ["init_library", "parse_file", "analyze_project"])
  assert(names.has(name), "Missing analyzer entry " + name);
assert(!names.has("compile"), "Analyzer unexpectedly exports the compiler");
report("analysis", analyzer);

// Keep the previous working compiler intact if a stage fails. Installed
// packages only need the fixed point and its runtime objects.
mkdirSync(out, { recursive: true });
if (!values.install) {
  persist("stage1", seed);
  persist("stage2", second.wasm);
} else {
  // Consumers can feed this file straight to sdk.compile. Keep it out
  // of the compiler binary and off the normal browser execution path.
  // Rebuilds use the compiler's own output as the canonical fixed point.
  persist(
    "sources",
    JSON.stringify({
      entryPath: request.entry,
      files: Object.fromEntries(request.files.map((f) => [f.file, f.source])),
      optimizationLevel: "voyd",
    }),
    ".json",
  );
}
persist("analysis", analyzer);
persist("runtime", runtime);
persist("runtime-instrumented", instrumented);
persist(values.install ? "compiler" : "stage3", third.wasm);
persist(
  "build",
  JSON.stringify(
    {
      inputs,
      seed: previous.hash,
      stage1: fingerprint(seed),
      sources: fingerprint(JSON.stringify(request)),
      compiler: fingerprint(third.wasm),
      analysis: fingerprint(analyzer),
      runtimeObjectVersion,
      runtime: fingerprint(runtime),
      instrumented: fingerprint(instrumented),
    },
    null,
    2,
  ) + "\n",
  ".json",
);

async function buildWith(compiler, runtime, project) {
  const result = await compile({ compiler, runtime, request: project });
  if (!result.success)
    throw new Error(
      "Could not translate " +
        project.entry +
        ". Check source compatibility with the verified seed.\n" +
        diagnostics(project, result),
    );
  return result.wasm;
}

async function rebuild(compiler, name) {
  const wasm = await buildWith(compiler, runtime, request);
  const module = compilerModule(wasm);
  report(name, wasm);
  return { module, wasm };
}

function report(name, wasm) {
  const digest = fingerprint(wasm);
  console.log(`${name}  ${wasm.byteLength} bytes  ${digest}`);
}

function persist(name, content, extension = ".wasm") {
  const path = join(out, name + extension);
  const temporary = path + "." + process.pid + ".tmp";
  writeFileSync(temporary, content, { flag: "wx" });
  renameSync(temporary, path);
}
