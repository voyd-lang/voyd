import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fingerprint, readBuild, runtimeInputs } from "./inputs.mjs";
import { strict as assert } from "node:assert";
import {
  compilerModule,
  validateRuntimeObjects,
} from "@voyd-lang/lib/compiler-assets.js";
import { buildRoot, compilerSources, compile, diagnostics } from "./driver.mjs";

const { values } = parseArgs({
  options: {
    from: { type: "string" },
    out: { type: "string", default: buildRoot },
    install: { type: "boolean" },
  },
});
const out = resolve(values.out);
const request = compilerSources();
const { seed, runtime, instrumented, inputs } = await bootstrap();
validateRuntimeObjects(runtime, instrumented);
const first = compilerModule(seed);
report(values.from ? "seed" : "stage1", seed);
const second = await rebuild(first, "stage2");
const third = await rebuild(second.module, "stage3");
assert.ok(Buffer.from(second.wasm).equals(third.wasm), "Stage 2 and 3 differ");
console.log("Stage 2 and stage 3 are byte-identical.");

// Keep the previous working compiler intact if a stage fails. Installed
// packages only need the fixed point and its runtime objects.
mkdirSync(out, { recursive: true });
if (!values.install) {
  if (!values.from) persist("stage1", seed);
  persist("stage2", second.wasm);
} else {
  // Consumers can feed this file straight to sdk.compile. Keep it out
  // of the compiler binary and off the normal browser execution path.
  // Rebuilds use the compiler's own output as the canonical fixed point.
  persist(
    "sources",
    JSON.stringify({ ...compilerOptions(), optimizationLevel: "voyd" }),
    ".json",
  );
}
persist("runtime", runtime);
if (instrumented) persist("runtime-instrumented", instrumented);
persist(values.install ? "compiler" : "stage3", third.wasm);
persist(
  "build",
  JSON.stringify(
    {
      inputs,
      sources: fingerprint(JSON.stringify(request)),
      compiler: fingerprint(third.wasm),
      runtime: fingerprint(runtime),
      instrumented: instrumented ? fingerprint(instrumented) : null,
    },
    null,
    2,
  ) + "\n",
  ".json",
);

async function bootstrap() {
  if (values.from) {
    const root = dirname(resolve(values.from));
    const runtime = readFileSync(join(root, "runtime.wasm"));
    const path = join(root, "runtime-instrumented.wasm");
    const previous = readBuild(values.from);
    const seed = readFileSync(values.from);
    const sameBuild = previous.compiler === fingerprint(seed);
    const instrumented =
      existsSync(path) && !(sameBuild && previous.instrumented === null)
        ? readFileSync(path)
        : undefined;
    if (sameBuild) {
      assert.equal(
        fingerprint(runtime),
        previous.runtime,
        "The selected compiler's runtime has changed",
      );
      if (instrumented)
        assert.equal(
          fingerprint(instrumented),
          previous.instrumented,
          "The selected compiler's instrumented runtime has changed",
        );
    }
    // Never load seed sources on this path. A copied runtime can carry
    // its input fingerprint forward only if both objects still match.
    const known =
      previous.runtime === fingerprint(runtime) &&
      previous.instrumented ===
        (instrumented ? fingerprint(instrumented) : null);
    return {
      seed,
      runtime,
      instrumented,
      inputs: known ? previous.inputs : undefined,
    };
  }
  const { createSdk } = await import("@voyd-lang/sdk/browser");
  const { assembleRuntime } = await import("./runtime.mjs");
  const result = await createSdk().compile(compilerOptions());
  if (!result.success) throw new Error(diagnostics(request, result));
  return {
    seed: result.wasm,
    inputs: runtimeInputs(),
    runtime: assembleRuntime(),
    instrumented: assembleRuntime({ instrument: true }),
  };
}

function compilerOptions() {
  return {
    entryPath: request.entry,
    files: Object.fromEntries(
      request.files.map(({ file, source }) => [file, source]),
    ),
    optimize: request.optimize,
  };
}

async function rebuild(compiler, name) {
  const result = await compile({ compiler, runtime, request });
  if (!result.success) throw new Error(diagnostics(request, result));
  const module = compilerModule(result.wasm);
  report(name, result.wasm);
  return { module, wasm: result.wasm };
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
