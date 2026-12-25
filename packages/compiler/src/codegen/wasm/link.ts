import binaryen from "binaryen";
import {
  adapterExports,
  panicExports,
  valueExports,
  outcomeExports,
  callbackExports,
} from "@voyd-lang/lib/wasm-exports.js";
import { VOYD_BINARYEN_FEATURES } from "@voyd-lang/lib/binaryen-features.js";
import { valueType } from "../runtime.js";
import type { Program } from "../plan.js";
import { base } from "./base.js";
import { calls } from "./calls.js";
import { codec, codecOps } from "./codec.js";
import { collections } from "./collections.js";
import { floats } from "./float.js";
import { format } from "./format.js";
import { guardedValues } from "./guarded-values.js";
import { messagepack } from "./messagepack.js";
import { metadata } from "./metadata.js";
import { MetadataImage } from "./metadata-image.js";
import { outcomes } from "./outcomes.js";
import { assertions, panics } from "./panic.js";
import { records } from "./records.js";
import { shapes } from "./shapes.js";
import { tables } from "./tables.js";
import { tableCounters } from "./tables-storage.js";
import { text, textAccess, literalPool } from "./text.js";

/** Build the WasmGC runtime first, then add user functions with Binaryen's
 * expression builder. Only fixed helper instructions and compiler-owned
 * integer tokens enter the text assembler. Module data is hex-escaped. */
export function link(program: Program): binaryen.Module {
  const { sites } = program.artifact;
  const surface = embedding(program);
  const runtime =
    surface.values || sites.length > 0 || program.indirect.size > 0;
  const syncExternal = sites.some(
    (site) => site.op === "external" && !site.operation?.effects?.length,
  );
  const helpers = [
    syncExternal
      ? '(import "voyd" "external" (func $op.external (param i32 eqref) (result eqref)))'
      : "",
    base(program),
    textAccess,
    literalPool(program.literals.size),
    panics(program, runtime),
    program.instrument ? tableCounters() : "",
    ...(runtime ? runtimeHelpers(program) : []),
    // On scalar-only paths the first possible read is an arithmetic
    // diagnostic. Defer initializing literal data until it is needed.
    runtime
      ? metadata(program, program.artifact)
      : new MetadataImage().emit(program.strings, program.id("String"), true),
  ];
  Object.freeze(program.strings);
  const mod = binaryen.parseText(`(module\n${helpers.join("\n")}\n)`);
  mod.setFeatures(VOYD_BINARYEN_FEATURES);
  const expose = (group: object) => {
    for (const name of Object.keys(group))
      mod.addFunctionExport(name.slice(1), name);
  };
  expose(panicExports);
  if (syncExternal) expose(adapterExports);
  if (surface.values) expose(valueExports);
  if (surface.callbacks) expose(callbackExports);
  if (surface.outcomes) expose(outcomeExports);
  return mod;
}

function runtimeHelpers(program: Program) {
  const { artifact } = program;
  const ops = new Set(artifact.sites.map((s) => s.op));
  const numericText =
    ops.has("text") ||
    ops.has("string_parse_f64") ||
    codecOps.some((op) => ops.has(op));
  return [
    calls(program),
    assertions(program),
    guardedValues(program, program.bodies.length),
    outcomes(program),
    program.backend.helpers(program),
    records(program),
    collections(program, program.optimize ? artifact.types : undefined),
    tables(program),
    text(program),
    numericText ? floats(program) + format(program) : "",
    shapes(program, artifact),
    codec(program, artifact),
    ops.has("encode") || ops.has("decode") ? messagepack(program) : "",
  ];
}

/** Accessors hide every concrete GC type. Export only the groups required
 * to call this module. Direct numeric callers never see the request API. */
function embedding(program: Program) {
  const { functions, exports, sites, types } = program.artifact;
  // Initializers, key witnesses and trait dispatch also use the target
  // table internally. Only first-class functions and codecs cross the ABI.
  const callbacks =
    sites.some((s) => s.op === "closure") ||
    Object.values(types).some((t) => t.custom);
  const signatures = Object.values(exports);
  const outcomes =
    signatures.some((s) => s.suspending) ||
    (callbacks &&
      [...program.indirect].some((id) => functions[id]?.suspending));
  const usesRef = (type: string) =>
    type !== "void" && type !== "never" && valueType(type) === binaryen.eqref;
  const values =
    outcomes ||
    callbacks ||
    sites.some((s) => s.op === "external") ||
    signatures.some((s) => usesRef(s.result) || s.params.some(usesRef));
  return { values, callbacks, outcomes };
}
