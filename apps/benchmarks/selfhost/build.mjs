import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build, root } from "../runner/build.mjs";
import { benchmarkSeed } from "../runner/compiler.mjs";

export async function prepare(profile, { backend = "seed", snapshot } = {}) {
  build("voyd");
  const buildProgram = await compilerFor(backend);
  const entryPath = join(import.meta.dirname, "compiler.voyd");
  const source = readFileSync(entryPath, "utf8");
  const variants = { baseline: source };
  if (profile) {
    variants.table = control(source, true, true);
    variants.combined = control(source, true, true, true);
  }
  async function compile(source, instrument = false) {
    const result = await buildProgram({ entryPath, source, instrument });
    if (!result.success) throw Error(JSON.stringify(result.diagnostics));
    return result;
  }
  const builds = {};
  for (const [name, text] of Object.entries(variants)) {
    const folder = snapshot ?? join(root, "build/selfhost", name);
    mkdirSync(folder, { recursive: true });
    const { wasm } = await compile(text);
    const file = join(folder, "compiler.wasm");
    writeFileSync(file, wasm);
    linkHosts(folder);
    builds[name] = { commands: commands(folder), wasm };
  }

  async function counters(cases) {
    const results = [];
    for (const localKey of profile ? [false, true] : [false])
      for (const loan of profile ? [false, true] : [false]) {
        const variant = control(source, localKey, loan);
        const instrumented = await compile(
          variant +
            `
pub fn measure(source: String) -> i32
  load(source)
  run(0, 4)
`,
          true,
        );
        for (const { bindings, inputs } of cases) {
          const { source, expected } = inputs[0];
          const stats = await instrumented.measure({
            entryName: "measure",
            args: [source],
          });
          if (stats.value !== expected[3]) throw Error("Counter mismatch");
          results.push({ bindings, localKey, loan, ...stats });
        }
      }
    return results;
  }
  return { builds, counters };
}

// Reload the exact same SDK and optimization mode for snapshot timing.
export async function compilerFor(backend = "seed", sdkPath, savedSeed) {
  if (!["seed", "seed-voyd", "voyd", "release"].includes(backend))
    throw Error("Expected seed, seed-voyd, voyd or release");
  const seed = backend === "seed" || backend === "seed-voyd";
  const api = await import(
    sdkPath
      ? pathToFileURL(join(sdkPath, "selfhost.js"))
      : "@voyd-lang/sdk/selfhost"
  );
  if (seed && sdkPath && !savedSeed)
    throw Error("A pre-migration seed snapshot requires its original checkout");
  const sdk = await api.loadSelfHostedCompiler(
    seed ? (savedSeed ?? (await benchmarkSeed())) : undefined,
    { compilerCache: "none" },
  );
  const optimizationLevel = seed
    ? backend === "seed"
      ? "release"
      : "voyd"
    : backend;
  return (options) => sdk.compile({ ...options, optimizationLevel });
}

export function linkHosts(folder, modes = ["native", "jit"]) {
  const file = join(folder, "compiler.wasm");
  for (const mode of modes) {
    const target = join(root, "build/native");
    const dest = join(folder, mode);
    execFileSync(
      "cargo",
      [
        "build",
        "--locked",
        "--release",
        "--example",
        "selfhost",
        "--manifest-path",
        join(root, "native/Cargo.toml"),
        "--target-dir",
        target,
        ...(mode === "jit"
          ? ["--no-default-features", "--features", "compiler"]
          : []),
      ],
      { stdio: "inherit", env: { ...process.env, VOYD_APP: file } },
    );
    copyFileSync(join(target, "release/examples/selfhost"), dest);
  }
}

export function commands(folder) {
  const file = join(folder, "compiler.wasm");
  return {
    native: [join(folder, "native"), "native"],
    jit: [join(folder, "jit"), "jit"],
    rust: [join(folder, "native"), "rust"],
    v8: [process.execPath, join(import.meta.dirname, "node.mjs"), "v8", file],
    javascript: [
      process.execPath,
      join(import.meta.dirname, "node.mjs"),
      "javascript",
    ],
  };
}

// Independent argument-evaluation changes, confined to profiling.
// Fail loudly if edits to the benchmark invalidate the experiment.
function control(source, localKey, loan, localIndex = false) {
  function replace(pattern, replacement) {
    if (!source.includes(pattern)) throw Error("Stale control: " + pattern);
    source = source.replaceAll(pattern, replacement);
  }
  if (localKey)
    replace(
      "assert(symbols.try_insert(decl.key,",
      "let key = decl.key\n    assert(symbols.try_insert(key,",
    );
  if (loan) {
    replace("symbols: Dict", "~symbols: Dict");
    replace(", symbols, ~code", ", ~symbols, ~code");
  }
  if (localIndex)
    replace(
      "op == name: stack.push(locals.at(inst.arg)",
      "op == name:\n        let slot = inst.arg\n        stack.push(locals.at(slot)",
    );
  return source;
}
