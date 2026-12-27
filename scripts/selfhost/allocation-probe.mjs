import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { blob, concat, u32, utf8 } from "@voyd-lang/lib/wasm-sections.js";
import { probeModule } from "./wasm-probes.mjs";

// Count executed construction instructions independently of the engine's
// GC. Never time an instrumented module.
export function allocationProbe(bytes) {
  const sites = JSON.parse(
    execFileSync(
      "cargo",
      [
        "run",
        "--locked",
        "--quiet",
        "--manifest-path",
        "native/Cargo.toml",
        "-p",
        "voyd-abi",
        "--example",
        "allocation_sites",
      ],
      { input: bytes, encoding: "utf8" },
    ),
  );
  assert(sites.length, "Missing WasmGC allocation sites");
  const { append, encode } = probeModule(bytes);
  const names = [...new Set(sites.map(([, name]) => name))];
  const first = append(
    6,
    ...names.map(() => Uint8Array.of(0x7e, 1, 0x42, 0, 0x0b)), // mutable i64 = 0
  );
  append(
    7,
    ...names.map((name, i) =>
      concat([blob(utf8("@" + name)), Uint8Array.of(3), u32(first + i)]),
    ),
  );
  // Increment above the current stack immediately after each construction.
  const increments = names.map((_, i) => {
    const index = u32(first + i);
    return concat([
      Uint8Array.of(0x23),
      index, // global.get
      Uint8Array.of(0x42, 1, 0x7c, 0x24),
      index, // i64.const 1, i64.add, global.set
    ]);
  });
  const instrumented = encode(
    sites.map(([offset, name]) => ({
      offset,
      instructions: increments[names.indexOf(name)],
    })),
  );

  return { names, sites: sites.length, instrumented };
}
