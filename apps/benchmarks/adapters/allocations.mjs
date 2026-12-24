import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildComponent,
  loadComponentBindings,
} from "@voyd-lang/sdk/component";
import assert from "node:assert/strict";
import { createPortableVoydPackageAdapter } from "@voyd-lang/package-adapter";

// After build.mjs, compile an instrumented copy with exactly the same profiles.
const out = resolve(import.meta.dirname, "../build/adapters");
const probes = [
  [
    "values",
    join(out, "node_modules/values"),
    "provider.rs",
    "voyd_bench_values",
    "bench:portable/values@1",
  ],
  [
    "markdown",
    resolve(import.meta.dirname, "../../../packages/markdown/renderer"),
    "src/lib.rs",
    "voyd_markdown",
    "voyd:markdown/renderer@2",
  ],
];
console.log("case,calls,allocations,requested_bytes");
for (const [name, src, file, lib, id] of probes) {
  const root = join(out, "alloc", name);
  const cwd = join(root, "crate");
  const copy = (from, to) => cpSync(from, to, { recursive: true });
  for (const path of ["Cargo.toml", "Cargo.lock", file.split("/")[0]])
    copy(join(src, path), join(cwd, path));
  const generated = name === "values" ? "generated" : "../generated";
  copy(join(src, generated), join(cwd, generated));
  const entry = join(cwd, file);
  copy(
    join(import.meta.dirname, "allocations.rs"),
    resolve(entry, "../allocations.rs"),
  );
  writeFileSync(
    entry,
    readFileSync(join(src, file), "utf8") + "\nmod allocations;\n",
  );
  const target = "wasm32-unknown-unknown";
  execFileSync(
    "cargo",
    ["build", "--release", "--locked", "--target", target],
    { cwd, stdio: "inherit" },
  );
  const wasm = readFileSync(
    join(cwd, "target", target, "release", lib + ".wasm"),
  );
  const { bytes } = await buildComponent(wasm);
  const binding = await loadComponentBindings(bytes);
  let counters;
  // Use Jco's instantiateCore callback to observe this provider only. Its
  // public component interface and the host's global WebAssembly stay intact.
  const api = createPortableVoydPackageAdapter(bytes, {
    instantiate(getCore, imports) {
      return binding.instantiate(getCore, imports, (module, bindings) => {
        const instance = new WebAssembly.Instance(module, bindings);
        counters = instance.exports;
        return instance;
      });
    },
  }).implementation[id];
  assert.ok(counters);
  function sample(label, run) {
    for (let i = 0; i < 16; i++) run();
    counters.allocation_count();
    counters.requested_bytes();
    for (let i = 0; i < 100; i++) run();
    console.log(
      [
        label,
        100,
        counters.allocation_count(),
        counters.requested_bytes(),
      ].join(","),
    );
  }
  if (name === "markdown") {
    sample("markdown", () =>
      assert.equal(
        api.to_static(
          "# Welcome 🐇\n\nRead **this** [guide](https://voyd.dev/).\n\n- one\n- two\n",
        ).length,
        15,
      ),
    );
  } else {
    sample("scalar", () => assert.equal(api.increment(41), 42));
    for (const size of [4096, 65536]) {
      const bytes = Uint8Array.from({ length: size }, (_, i) => i % 256);
      sample("bytes" + size, () => assert.equal(api.invert(bytes)[0], 255));
    }
    const rows = Array.from({ length: 32 }, (_, i) => ({
      id: 9007199254740993n + BigInt(i),
      ...(i % 2 === 0
        ? { label: "café", cost: i, active: true }
        : { label: "Bunny 🐇", active: false }),
    }));
    sample("rows32", () => assert.equal(api.reverse(rows)[0].id, rows[31].id));
  }
}
