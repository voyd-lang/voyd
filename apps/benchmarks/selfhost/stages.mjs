import { execFileSync } from "node:child_process";
import {
  existsSync,
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { root, revision } from "../runner/build.mjs";
import { benchmarkSeed } from "../runner/compiler.mjs";
import { median } from "../runner/stats.mjs";
import { commands, prepare, compilerFor } from "./build.mjs";
import { generate } from "./corpus.mjs";

// Each SDK resolves its matching compiler and Binaryen settings via local
// packages. Keep the resulting Wasm and both linked hosts with that build.
function directory(name) {
  if (!/^[a-z0-9_-]+$/i.test(name)) throw Error("Invalid stage " + name);
  return join(root, "build/selfhost-stages", name);
}

// Leave the source hash unknown for older stages. Runtime-only comparisons
// cannot establish which source produced a previously saved module.
function stageSource(folder) {
  const path = join(folder, "compiler.voyd");
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

export function loadBuild(name) {
  const folder = directory(name);
  return {
    commands: commands(folder),
    source: stageSource(folder),
    wasm: readFileSync(join(folder, "compiler.wasm")),
    ...JSON.parse(readFileSync(join(folder, "stage.json"), "utf8")),
  };
}

export function compileTimes(name, quick) {
  const timing = JSON.parse(
    execFileSync(
      process.execPath,
      [import.meta.filename, "compile", name, ...(quick ? ["quick"] : [])],
      {
        encoding: "utf8",
      },
    ),
  );
  const folder = directory(name);
  const aot = JSON.parse(
    execFileSync(join(folder, "jit"), ["precompile"], {
      input: readFileSync(join(folder, "compiler.wasm")),
      encoding: "utf8",
    }),
  );
  return { ...timing, aot: { ...aot, medianMs: median(aot.times.slice(1)) } };
}

async function save(name, backend = "seed") {
  const folder = directory(name);
  const { counters } = await prepare(false, { backend, snapshot: folder });
  const [metrics] = await counters([
    { bindings: 4096, inputs: [generate(1024, 73)] },
  ]);
  cpSync(
    join(import.meta.dirname, "compiler.voyd"),
    join(folder, "compiler.voyd"),
  );
  for (const pkg of ["js-host", "lib", "sdk"]) {
    const from = resolve(root, "../../packages", pkg);
    const to = join(folder, "node_modules/@voyd-lang", pkg);
    mkdirSync(to, { recursive: true });
    for (const path of ["dist", "package.json"])
      cpSync(join(from, path), join(to, path), { recursive: true });
  }
  const seed = backend === "seed" || backend === "seed-voyd";
  if (seed)
    cpSync(dirname(await benchmarkSeed()), join(folder, "seed"), {
      recursive: true,
    });
  const stage = { revision: revision(), backend, metrics, seed };
  writeFileSync(
    join(folder, "stage.json"),
    JSON.stringify(stage, null, 2) + "\n",
  );
  console.log(name, stage);
}

// Time complete optimized SDK builds, including parsing, validation,
// Binaryen and WebAssembly.compile. Import and filesystem I/O stay outside.
async function compile(name, quick) {
  const folder = directory(name);
  const { backend, seed } = JSON.parse(
    readFileSync(join(folder, "stage.json"), "utf8"),
  );
  const buildProgram = await compilerFor(
    backend,
    join(folder, "node_modules/@voyd-lang/sdk/dist"),
    seed ? join(folder, "seed/compiler.wasm") : undefined,
  );
  const entryPath = join(import.meta.dirname, "compiler.voyd");
  // Legacy builds can still be timed if the working copy reproduces them.
  const source = stageSource(folder) ?? readFileSync(entryPath, "utf8");
  const expected = readFileSync(join(folder, "compiler.wasm"));
  const times = [];
  const warmups = quick ? 1 : 5;
  const samples = quick ? 2 : 10;
  for (let i = 0; i < warmups + samples; ++i) {
    const start = performance.now();
    const result = await buildProgram({ entryPath, source, instrument: false });
    times.push(performance.now() - start);
    if (!result.success) throw Error(JSON.stringify(result.diagnostics));
    if (!expected.equals(result.wasm))
      throw Error("Changed output for " + name);
  }
  console.log(
    JSON.stringify({
      warmups,
      samples,
      times,
      firstMs: times[0],
      medianMs: median(times.slice(warmups)),
    }),
  );
}

if (process.argv[1] === import.meta.filename) {
  const [, , command, name, mode] = process.argv;
  if (command === "save" && name) await save(name, mode);
  else if (command === "compile" && name) await compile(name, mode === "quick");
  else
    throw Error(
      "Expected save NAME [seed|seed-voyd|voyd|release] or compile NAME",
    );
}
