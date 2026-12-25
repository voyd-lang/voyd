import { execFileSync } from "node:child_process";
import {
  existsSync,
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { root, revision } from "../runner/build.mjs";
import { median } from "../runner/stats.mjs";
import { commands, prepare } from "./build.mjs";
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

async function save(name) {
  const folder = directory(name);
  const { counters } = await prepare(false);
  const [metrics] = await counters([
    { bindings: 4096, inputs: [generate(1024, 73)] },
  ]);
  cpSync(join(root, "build/selfhost/baseline"), folder, { recursive: true });
  cpSync(
    join(import.meta.dirname, "compiler.voyd"),
    join(folder, "compiler.voyd"),
  );
  for (const pkg of ["compiler", "lib", "sdk"]) {
    const from = resolve(root, "../../packages", pkg);
    const to = join(folder, "node_modules/@voyd-lang", pkg);
    mkdirSync(to, { recursive: true });
    for (const path of ["dist", "package.json"])
      cpSync(join(from, path), join(to, path), { recursive: true });
  }
  const stage = { revision: revision(), metrics };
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
  const { createSdk } = await import(
    pathToFileURL(join(folder, "node_modules/@voyd-lang/sdk/dist/node.js"))
  );
  const sdk = createSdk({ compilerCache: "none" });
  const entryPath = join(import.meta.dirname, "compiler.voyd");
  // Legacy builds can still be timed if the working copy reproduces them.
  const source = stageSource(folder) ?? readFileSync(entryPath, "utf8");
  const expected = readFileSync(join(folder, "compiler.wasm"));
  const times = [];
  const warmups = quick ? 1 : 5;
  const samples = quick ? 2 : 10;
  for (let i = 0; i < warmups + samples; ++i) {
    const start = performance.now();
    const result = await sdk.compile({
      entryPath,
      source,
      optimize: true,
      instrument: false,
    });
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
  if (command === "save" && name) await save(name);
  else if (command === "compile" && name) await compile(name, mode === "quick");
  else throw Error("Expected save NAME or compile NAME");
}
