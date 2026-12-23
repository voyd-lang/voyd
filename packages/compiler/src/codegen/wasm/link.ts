import { runtimeExports } from "@voyd-lang/lib/wasm-exports.js";
import binaryen from "binaryen";
import { VOYD_BINARYEN_FEATURES } from "@voyd-lang/lib/binaryen-features.js";
import type { Program } from "../plan.js";
import { base } from "./base.js";
import { calls } from "./calls.js";
import { codec, codecOps } from "./codec.js";
import { collections } from "./collections.js";
import { floats } from "./float.js";
import { format } from "./format.js";
import { messagepack } from "./messagepack.js";
import { metadata } from "./metadata.js";
import { panics } from "./panic.js";
import { records } from "./records.js";
import { shapes } from "./shapes.js";
import { tables } from "./tables.js";
import { text } from "./text.js";

/** Build the WasmGC runtime first, then add user functions with Binaryen's
 * expression builder. Only fixed helper instructions and compiler-owned
 * integer tokens enter the text assembler. Module data is hex-escaped. */
export function link(program: Program): binaryen.Module {
  const { artifact } = program;
  const ops = new Set(artifact.sites.map((s) => s.op));
  const numericText =
    ops.has("text") ||
    ops.has("string_parse_f64") ||
    codecOps.some((op) => ops.has(op));
  const native = artifact.sites.some(
    (site) => site.op === "external" && !site.operation?.effects?.length,
  );
  const helpers = [
    native
      ? '(import "voyd" "external" (func $op.external (param i32 eqref) (result eqref)))'
      : "",
    base(program),
    calls(program),
    panics(program),
    program.backend.helpers(program),
    records(program),
    collections(program),
    tables(program),
    text(program),
    numericText ? floats(program) + format(program) : "",
    shapes(program, artifact),
    codec(program, artifact),
    ops.has("encode") || ops.has("decode") ? messagepack(program) : "",
    metadata(program, artifact),
  ];
  Object.freeze(program.strings);
  const mod = binaryen.parseText(`(module\n${helpers.join("\n")}\n)`);
  mod.setFeatures(VOYD_BINARYEN_FEATURES);
  return mod;
}

/** Accessors hide every concrete GC type. No memory, table, function
 * pointer, or continuation layout is visible to an embedding. */
export function exportRuntime(mod: binaryen.Module) {
  for (const name of Object.keys(runtimeExports))
    mod.addFunctionExport(name.slice(1), name);
}
