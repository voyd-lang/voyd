import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { scenario } from "../requests/cases.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { binary, dir } from "./build.mjs";
import { median } from "../runner/stats.mjs";
import { ray } from "../runner/ray.mjs";

const collectors = ["copying", "drc", "null"];
const cases = {
  scalar: [10, 100000],
  records: [4096, 500],
  numeric: [2048, 64],
  graph: [1024, 32],
  local: [128, 128],
  foreign: [64, 128],
  json: [0, 8192],
  cart: [0, 4096],
};
const samples = (name) =>
  [1, 22].map((i) => {
    const { payload, body } = scenario(name, i, "compact");
    return [payload, JSON.stringify(body)];
  });
function oracle(name, n) {
  if (name === "cart" || name === "json") return samples(name)[n][1].length;
  if (name === "scalar") return n + 1;
  if (name === "graph") return n * n;
  if (name === "numeric") return (n * (n - 1)) / 2;
  if (name === "records") {
    let x = 0,
      y = 0;
    for (let i = 0; i < n; i++) [x, y] = [(x + i) % 997, (y + x) % 991];
    return x + y;
  }
  return (n * (n + 1)) / 2;
}

export function kernels({ quick, rounds, save }) {
  for (const name of ["cart", "json"])
    writeFileSync(join(dir, name + ".json"), JSON.stringify(samples(name)));
  const results = [];
  for (let round = 0; round < rounds; round++) {
    const engines = [
      "v8",
      ...collectors,
      "copying:rows",
      "copying:packed",
      "copying:decode",
      "copying:encode",
    ];
    for (const engine of round % 2 ? engines.reverse() : engines) {
      const [gc, variant] = engine.split(":");
      for (const [name, [n, full]] of Object.entries(cases)) {
        if (variant && name !== "json" && name !== "cart") continue;
        const count = quick ? 4 : full;
        const batches = quick ? 3 : 12;
        const driver =
          engine === "v8"
            ? [process.execPath, join(import.meta.dirname, "v8.mjs")]
            : [binary, "engine", dir, gc];
        const data = JSON.parse(
          execFileSync(
            driver[0],
            [
              ...driver.slice(1),
              name,
              n,
              count,
              batches,
              ...(variant ? [variant] : []),
            ].map(String),
            { encoding: "utf8" },
          ),
        );
        const expected = (count / 2) * (oracle(name, n) + oracle(name, n + 1));
        assert.equal(data.sums.length, batches);
        assert(
          data.sums.every((sum) => sum === expected),
          name,
        );
        const ns = median(data.ns.slice(quick ? 1 : 4));
        results.push({ round, engine, name, n, count, nsPerCall: ns, ...data });
        console.log(engine, name, Math.round(ns), "ns", data.peakKiB);
        save(results);
      }
    }
  }
}

export function frames({ quick, rounds, save, out }) {
  const results = [];
  const profile = quick
    ? { width: 96, height: 54, warmup: 2, samples: 4 }
    : { width: 320, height: 180, warmup: 60, samples: 60 };
  const engines = ["v8", ...collectors, "copying-jit"];
  for (let round = 0; round < rounds; round++) {
    for (const engine of round % 2 ? engines.toReversed() : engines) {
      const target =
        engine === "v8"
          ? {
              command: process.execPath,
              args: ["wasmtime/renderer.mjs", "ray"],
            }
          : { command: binary, args: ["engine", dir, engine] };
      const timing = ray({ name: engine, ...target }, profile, out);
      const stats =
        engine === "v8"
          ? {}
          : JSON.parse(readFileSync(join(dir, "ray-" + engine + ".json")));
      console.log(engine, timing.frameMs);
      results.push({ engine, round, ...timing, ...stats });
      save(results);
    }
  }
  for (const mode of ["ray-default", "ray"]) {
    const timing = ray(
      {
        name: mode,
        command: process.execPath,
        args: ["wasmtime/renderer.mjs", mode],
      },
      quick
        ? { width: 96, height: 54, warmup: 4, samples: 8 }
        : { width: 320, height: 180, warmup: 10, samples: 12 },
      out,
    );
    console.log(mode, timing.frameMs);
    results.push({ engine: mode, defaultProtocol: true, ...timing });
    save(results);
  }
}

// An optional additional build can be supplied for an isolated compiler
// ablation. Never load an arbitrary Wasmtime native artifact.
export function memory({ quick, save, out, values }) {
  const modes = values.targets?.split(",") ?? [
    "javascript",
    "ray",
    "ray-default",
  ];
  const profile = quick
    ? { width: 96, height: 54, warmup: 4, samples: 8 }
    : { width: 320, height: 180, warmup: 10, samples: 12 };
  const results = [];
  for (const mode of modes) {
    assert(/^[a-z-]+$/.test(mode));
    const timing = ray(
      {
        name: mode,
        command: process.execPath,
        args: ["wasmtime/ray-memory.mjs", mode],
      },
      profile,
      out,
    );
    const bytes = JSON.parse(readFileSync(join(dir, mode + "-memory.json")));
    assert.equal(bytes.length, profile.warmup + profile.samples);
    const allocated = median(bytes.slice(profile.warmup));
    results.push({ mode, ...timing, bytes, allocated });
    console.log(mode, timing.frameMs, allocated);
    save(results);
  }
}
