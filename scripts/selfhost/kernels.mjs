import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { binary } from "../../apps/benchmarks/wasmtime/build.mjs";
import { allocationProbe } from "./allocation-probe.mjs";
import { fingerprint } from "./inputs.mjs";

export function measureKernels({
  source,
  wasm,
  file,
  entries,
  warmup,
  samples,
}) {
  const { instrumented, names } = allocationProbe(wasm);
  writeFileSync(file + ".wasm", wasm);
  writeFileSync(file + "-probe.wasm", instrumented);
  const data = { wasm: fingerprint(wasm), source: fingerprint(source) };
  for (const [entry, { n, expected, driver }] of Object.entries(entries)) {
    const link = driver ? assemble(file + "-" + entry, driver) : undefined;
    const probe = load(instrumented, link);
    assert.equal(probe.entry[entry](n), expected);
    const counts = Object.fromEntries(
      names.map((k) => [k, Number(probe.app["@" + k].value)]),
    );
    const checked = wasmtime(file + "-probe.wasm", entry, 1, n, link);
    assert.deepEqual(checked.sums, [expected]);
    assert.deepEqual(checked.counts, counts);
    const exec = load(wasm, link).entry[entry];
    const times = [];
    for (let i = 0; i < warmup + samples; i++) {
      const start = performance.now();
      const answer = exec(n);
      times.push((performance.now() - start) * 1000);
      assert.equal(answer, expected);
    }
    const native = wasmtime(file + ".wasm", entry, warmup + samples, n, link);
    assert.deepEqual(native.sums, Array(warmup + samples).fill(expected));
    data[entry] = {
      expected,
      counts,
      v8MedianUs: median(times, warmup),
      wasmtimeMedianUs: median(native.us, warmup),
      wasmtimeHeapCapacity: native.heapCapacity,
    };
  }
  return data;
}

export function buildRunner() {
  execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      "apps/benchmarks/wasmtime/Cargo.toml",
      "--target-dir",
      "apps/benchmarks/build/wasmtime",
    ],
    { stdio: "inherit" },
  );
}

export function wasmtime(path, entry, runs, size, link) {
  return JSON.parse(
    execFileSync(
      binary,
      [
        "scalar",
        path,
        entry,
        String(size),
        String(runs),
        ...(link ? [link] : []),
      ],
      {
        encoding: "utf8",
      },
    ),
  );
}

function assemble(file, driver) {
  writeFileSync(file + ".wat", driver);
  execFileSync(binary, ["assemble", file + ".wat", file + ".wasm"]);
  return file + ".wasm";
}

function load(bytes, link) {
  const app = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  return {
    app,
    entry: link
      ? new WebAssembly.Instance(new WebAssembly.Module(readFileSync(link)), {
          voyd: app,
        }).exports
      : app,
  };
}

function median(times, warmup) {
  const sorted = times.slice(warmup).sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(2));
}
