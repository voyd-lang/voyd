import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import { root } from "../../apps/benchmarks/runner/build.mjs";
import { ray } from "../../apps/benchmarks/runner/ray.mjs";
import {
  fullServerProfile,
  server,
} from "../../apps/benchmarks/runner/server.mjs";
import { withAccounts } from "../../apps/benchmarks/requests/run.mjs";
import {
  linkRequests,
  nativeTarget,
} from "../../apps/benchmarks/native/target.mjs";
import { commands, linkHosts } from "../../apps/benchmarks/selfhost/build.mjs";
import { generate } from "../../apps/benchmarks/selfhost/corpus.mjs";
import { binary } from "../../apps/benchmarks/wasmtime/build.mjs";
import { fingerprint } from "./inputs.mjs";

// Each pair runs the very same release binary. Reuse the application
// drivers, including their independent output and HTTP account audits.
export async function programs({ stage, out, reverse }) {
  const sdk = await loadSelfHostedCompiler(join(stage, "stage3.wasm"), {
    compilerCache: "none",
  });
  const artifacts = {};
  for (const [name, path] of Object.entries({
    compiler: "selfhost/compiler.voyd",
    ray: "voyd/ray.voyd",
    requests: "voyd/requests.voyd",
  })) {
    const source = readFileSync(join(root, path), "utf8");
    const result = await sdk.compile({
      entryPath: "/src/" + name + ".voyd",
      source,
      optimizationLevel: "release",
    });
    assert(result.success, JSON.stringify(result.diagnostics));
    // The frozen bytecode workload predates the narrower prelude. Retain
    // the actual digest and prove the only change is this exact import.
    const original =
      name === "compiler"
        ? source.replace(
            /^use std::number::\{ wrapping_add, wrapping_sub, wrapping_mul \}\n\n/m,
            "",
          )
        : source;
    artifacts[name] = {
      source: fingerprint(source),
      ...(source === original
        ? {}
        : { beforeNumberImport: fingerprint(original) }),
      sha256: fingerprint(result.wasm),
      bytes: result.wasm.length,
    };
    if (name === "requests") linkRequests(["native-jit"], result.wasm, out);
    else writeFileSync(join(out, name + ".wasm"), result.wasm);
  }
  linkHosts(out, ["jit"]);
  for (const [app, host] of [
    ["compiler", "jit"],
    ["requests", "native-jit"],
  ])
    assert(
      readFileSync(join(out, host)).includes(
        readFileSync(join(out, app + ".wasm")),
      ),
      "Stale embedded " + app,
    );
  execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      "wasmtime/Cargo.toml",
      "--target-dir",
      "build/wasmtime",
    ],
    { cwd: root, stdio: "inherit" },
  );
  execFileSync(binary, [
    "assemble",
    join(root, "wasmtime/ray.wat"),
    join(out, "ray-bridge.wasm"),
  ]);

  const frames = { width: 320, height: 180, warmup: 24, samples: 32 };
  const http = {
    ...fullServerProfile,
    workload: "mixed",
    seed: 73,
    upstreamMs: 0,
    jsonFormat: "compact",
  };
  const bytecode = { groups: 1024, seeds: [73, 197], warmup: 36, samples: 48 };
  const corpus = bytecode.seeds.map((seed) => generate(bytecode.groups, seed));
  const engines = ["V8", "Wasmtime"];
  if (reverse) engines.reverse();
  const results = {};
  for (const engine of engines) {
    const v8 = engine === "V8";
    const target = v8
      ? {
          name: engine,
          command: process.execPath,
          args: ["wasmtime/renderer.mjs", join(out, "ray")],
        }
      : { name: engine, command: binary, args: ["engine", out, "copying-jit"] };
    const timing = ray(target, frames, out);
    const details = JSON.parse(
      readFileSync(join(out, v8 ? "ray-v8.json" : "ray-copying-jit.json")),
    );
    results[engine] = {
      bytecode: runBytecode(commands(out)[v8 ? "v8" : "jit"], bytecode, corpus),
      ray: { ...details, ...timing },
    };
  }
  await withAccounts({ out, ...http }, async (service) => {
    for (const engine of engines)
      results[engine].http = await server(
        nativeTarget(
          engine === "V8" ? "node-wasm" : "native-jit",
          service,
          out,
        ),
        http,
      );
  });
  return {
    artifacts,
    results,
    workload: {
      frames,
      http,
      bytecode,
      inputs: corpus.map(({ source }) => fingerprint(source)),
    },
  };
}

function runBytecode([cmd, ...args], profile, corpus) {
  const schedule = Array.from(
    { length: 1 + profile.warmup + profile.samples },
    (_, i) => [i % corpus.length, 4],
  );
  const input = JSON.stringify({
    sources: corpus.map((x) => x.source),
    schedule,
  });
  const { samples, setupMs } = JSON.parse(
    execFileSync(cmd, args, { input, encoding: "utf8" }),
  );
  assert.equal(samples.length, schedule.length);
  const [coldMs, ...times] = samples.map(([ms, value], i) => {
    assert.equal(value, corpus[schedule[i][0]].expected[3]);
    assert(Number.isFinite(ms) && ms > 0);
    return ms;
  });
  return {
    setupMs,
    coldMs,
    warmup: times.slice(0, profile.warmup),
    samples: times.slice(profile.warmup),
  };
}
