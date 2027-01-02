import assert from "node:assert/strict";
import { join } from "node:path";
import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import {
  compilerModule,
  compilerRuntimeVersion,
  validateRuntimeObjects,
} from "@voyd-lang/lib/compiler-assets.js";
import { readCompilerFiles } from "@voyd-lang/lib/compiler-files.js";
import { createCompilerSession, grant, runWasm } from "@voyd-lang/sdk/js-host";
import pin from "../../packages/compiler/seed/current.json" with { type: "json" };
import { librarySources } from "../library-sources.mjs";
import { compile, diagnostics } from "./driver.mjs";
import { root } from "./inputs.mjs";

const { version, manifestHash } = pin;
assert.match(version, /^v[1-9][0-9]*$/, "Invalid pinned seed version");
assert.match(manifestHash, /^[0-9a-f]{64}$/, "Missing pinned seed digest");
export const seedRoot = join(root, "packages/compiler/seed");
export const pinned = join(seedRoot, version, "compiler.wasm");

// Never execute the seed before validating the complete, versioned set.
// An explicit --from must also have a matching manifest and both objects.
export async function readSeed(path = pinned) {
  const { compiler, runtime, instrumentedRuntime, build } =
    await readCompilerFiles(path, path === pinned ? { manifestHash } : {});
  const module = compilerModule(compiler);
  if (path === pinned) {
    assert.equal(build.version, version, "Wrong pinned seed version");
    assert.equal(
      build.abi,
      ABI_SECTION,
      "Pinned seed requires a different host ABI",
    );
    assert.equal(
      build.runtimeObjectVersion,
      compilerRuntimeVersion(module),
      "Pinned seed requires an intermediate runtime builder",
    );
  }
  assert.equal(
    WebAssembly.Module.customSections(module, ABI_SECTION).length,
    1,
    "Missing compiler host ABI",
  );
  validateRuntimeObjects(runtime, instrumentedRuntime, module);
  return {
    compiler: module,
    runtime,
    instrumented: instrumentedRuntime,
    hash: build.compiler,
  };
}

// Include files that need not be reachable from the two entry points.
// Detect new grammar even in an unused module of a bundled package.
export async function checkSources(compiler, projects) {
  const session = createCompilerSession(compiler);
  const files = new Map(Object.entries(librarySources()));
  for (const project of projects)
    for (const { file, source } of project.files) files.set(file, source);
  for (const [file, source] of files) {
    const input = { file, source };
    const result = await session({ entryName: "parse_file", args: [input] });
    if (result.diagnostics.some((d) => d.severity === "error"))
      throw new Error(
        "Seed cannot parse current source. Bootstrap a compatible seed first.\n" +
          diagnostics({ files: [input] }, result),
      );
  }
  console.log(
    "Seed parsed all " +
      files.size +
      " compiler, runtime and bundled source files.",
  );
}

const derivations = `pub derive Count for obj T
  impl T
    fn count(self) -> i32
      var total = 0
      each field in T.fields:
        total += self.$field
      total

@derive(Count)
obj Pair { x: i32, y: i32 }

pub fn main() -> i32 = Pair { x: 40, y: 2 }.count()
`;

const metadata = `pub attribute score(value: i32) on variant

pub derive Scores for union T
  requires V in T.variants: @score
  impl T
    fn points(self) -> i32
      match self
        each V in T.variants:
          $V: $V.attr(score).value

@derive(Scores)
union Answer
  @score(42)
  Yes

pub fn main() -> i32
  let answer: Answer = Answer::Yes {}
  answer.points()
`;

const layouts = `obj Index { value: i32 }
union Kind
  First
  Last

pub fn main(n: i32) -> i32
  let indices = [Index { value: n }]
  let kinds = [Kind::First {}, Kind::Last {}]
  match kinds.at(1)
    First: 0
    Last: indices.at(0).value + 1
`;
const bits = `use std::number::all

pub fn main(x: u32, y: u64) -> bool
  let high = shift_left(1u64, 63)
  let mask = bit_not(0u32)
  bit_and(x, mask) == 0xffffffffu32 and shift_right_logical(x, 31) == 1 and
    y > high and bit_or(bit_xor(y, high), high) == 0xffffffffffffffffu64 and y / high == 1
`;
const text = `use std::order::Ordering
use std::number::{ bits_u32, bits_f32 }

pub fn main() -> bool
  let sample = "é🍐"
  var out = ByteBuffer()
  for (offset, rune) in sample.rune_indices():
    if out.len() != offset or out.push_rune(rune) is Err:
      return false
  out.as_bytes() == sample.to_bytes() and sample.compare("🍐") is Less and
    sample.runes().collect() == [233, 0x1f350] and
    ("ff".parse_u32(radix: 16) ?? 0u32) == 255u32 and
    ("-1.5e1".parse_f64() ?? 0.0) == -15.0 and
    bits_u32(bits_f32(0x80000000u32)) == 0x80000000u32
`;
const cleanup = `@effect(id: "bootstrap.resource")
pub trait Resource
  @operation(id: "bootstrap.resource.release")
  fn release(self, value: i32) -> i32

pub fn main(): Resource -> i32
  var state = 6
  let saved = try
    state * 7
  finally:
    state = Resource::release(state)
  saved + state
`;

// Execute the feature bridge in isolation before translating compiler
// sources. Both runtime variants must support the same generated code.
export async function checkFeatures({ compiler, runtime, instrumented }) {
  for (const object of [runtime, instrumented]) {
    const build = async (source) => {
      const entry = "/src/main.voyd";
      const request = {
        entry,
        root: "/src",
        files: [{ file: entry, source }],
        packages: [],
        include_tests: false,
        optimize: true,
      };
      const result = await compile({ compiler, request, runtime: object });
      if (!result.success)
        throw new Error(
          "Bootstrap feature check failed.\n" + diagnostics(request, result),
        );
      return result.wasm;
    };
    assert.equal(
      await runWasm({
        wasm: await build(layouts),
        entryName: "main",
        args: [41],
      }),
      42,
      "Wrapper or union layout check failed",
    );
    assert.equal(
      await runWasm({
        wasm: await build(bits),
        entryName: "main",
        args: [0xffffffff, 0xffffffffffffffffn],
      }),
      true,
      "Unsigned bit operation check failed",
    );
    assert.equal(
      await runWasm({ wasm: await build(derivations), entryName: "main" }),
      42,
      "Declarative implementation template check failed",
    );
    assert.equal(
      await runWasm({ wasm: await build(metadata), entryName: "main" }),
      42,
      "Attribute projection check failed",
    );
    assert.equal(
      await runWasm({ wasm: await build(text), entryName: "main" }),
      true,
      "UTF-8, ordering or numeric operations check failed",
    );
    const released = [];
    const value = await runWasm({
      wasm: await build(cleanup),
      entryName: "main",
      grants: [
        grant.handler("bootstrap.resource.release", async (control, n) => {
          await Promise.resolve();
          released.push(n);
          return control.tail(1);
        }),
      ],
    });
    assert.deepEqual(
      released,
      [6],
      "Suspending finalizer did not release exactly once",
    );
    assert.equal(
      value,
      43,
      "Suspending finalizer lost the pending result or state",
    );
  }
  console.log(
    "Layouts, numeric operations, UTF-8, ordering, derivations and suspending cleanup passed with both runtime objects.",
  );
}
