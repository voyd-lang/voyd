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
const request = compilerSources();
const builder = runtimeSources();
const { seed, runtime, instrumented, inputs } = await bootstrap();
validateRuntimeObjects(runtime, instrumented);
const first = compilerModule(seed);
report(values.from ? "seed" : "stage1", seed);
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
persist("runtime-instrumented", instrumented);
persist(values.install ? "compiler" : "stage3", third.wasm);
persist(
  "build",
  JSON.stringify(
    {
      inputs,
      sources: fingerprint(JSON.stringify(request)),
      compiler: fingerprint(third.wasm),
      runtime: fingerprint(runtime),
      instrumented: fingerprint(instrumented),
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
    if (sameBuild) {
      assert.equal(
        fingerprint(runtime),
        previous.runtime,
        "The selected compiler's runtime has changed",
      );
      if (previous.instrumented && existsSync(path))
        assert.equal(
          fingerprint(readFileSync(path)),
          previous.instrumented,
          "The selected compiler's instrumented runtime has changed",
        );
    }
    // Use the old compiler with its own matching runtime to translate
    // current sources. A changed linker may expect a new object layout.
    const compiler = compilerModule(seed);
    const current =
      sameBuild && previous.sources === fingerprint(JSON.stringify(request))
        ? seed
        : await buildWith(compiler, runtime, request);
    const assembler = await buildWith(compiler, runtime, builder);
    return {
      seed: current,
      inputs: runtimeInputs(),
      ...(await assembleRuntime(assembler)),
    };
  }
  const { createSdk } = await import("@voyd-lang/sdk/browser");
  const sdk = createSdk({ compilerCache: "none" });
  async function translate(project) {
    const result = await sdk.compile(compilerOptions(project));
    if (!result.success) throw new Error(diagnostics(project, result));
    return result.wasm;
  }
  const seed = await translate(request);
  const assembler = await translate(builder);
  return {
    seed,
    inputs: runtimeInputs(),
    ...(await assembleRuntime(assembler)),
  };
}

function compilerOptions(project = request) {
  return {
    entryPath: project.entry,
    files: Object.fromEntries(project.files.map((f) => [f.file, f.source])),
    optimizationLevel: project === request ? "release" : "voyd",
  };
}

async function buildWith(compiler, runtime, project) {
  const result = await compile({ compiler, runtime, request: project });
  if (!result.success) throw new Error(diagnostics(project, result));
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
