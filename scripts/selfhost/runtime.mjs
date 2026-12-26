// Assemble the language runtime once, independently of any source program.
// The Voyd linker consumes the private exports as a symbol table and replaces
// the two reflection data segments, function tables and public exports.
import binaryen from "binaryen";
import { VOYD_BINARYEN_FEATURES } from "@voyd-lang/lib/binaryen-features.js";
import { runtimeObjectVersion } from "@voyd-lang/lib/compiler-assets.js";
import {
  adapterExports,
  callbackExports,
  outcomeExports,
  panicExports,
  valueExports,
} from "@voyd-lang/lib/wasm-exports.js";
import { library } from "../../packages/compiler/src/library.generated.js";
import { base } from "../../packages/compiler/src/codegen/wasm/base.js";
import { calls } from "../../packages/compiler/src/codegen/wasm/calls.js";
import { codecErrors } from "../../packages/compiler/src/codegen/wasm/codec-errors.js";
import { codecJson } from "../../packages/compiler/src/codegen/wasm/codec-json.js";
import { codecRecords } from "../../packages/compiler/src/codegen/wasm/codec-records.js";
import {
  codecScalars,
  scalarBody,
} from "../../packages/compiler/src/codegen/wasm/codec-scalars.js";
import { messagepack } from "../../packages/compiler/src/codegen/wasm/messagepack.js";
import { collections } from "../../packages/compiler/src/codegen/wasm/collections.js";
import { floats } from "../../packages/compiler/src/codegen/wasm/float.js";
import { format } from "../../packages/compiler/src/codegen/wasm/format.js";
import { guardedValues } from "../../packages/compiler/src/codegen/wasm/guarded-values.js";
import { metadata } from "../../packages/compiler/src/codegen/wasm/metadata.js";
import { outcomes } from "../../packages/compiler/src/codegen/wasm/outcomes.js";
import {
  assertions,
  panics,
} from "../../packages/compiler/src/codegen/wasm/panic.js";
import { records } from "../../packages/compiler/src/codegen/wasm/records.js";
import { RecordLayouts } from "../../packages/compiler/src/codegen/wasm/record-layouts.js";
import { tableCounters } from "../../packages/compiler/src/codegen/wasm/tables-storage.js";
import { tables } from "../../packages/compiler/src/codegen/wasm/tables.js";
import {
  text,
  textAccess,
  literalPool,
} from "../../packages/compiler/src/codegen/wasm/text.js";
import { frames } from "../../packages/compiler/src/codegen/continuations/frames.js";
import { guards } from "../../packages/compiler/src/codegen/continuations/guards.js";
import { handlers } from "../../packages/compiler/src/codegen/continuations/handlers.js";
import { inheritance } from "../../packages/compiler/src/codegen/continuations/inherit.js";
import { requests } from "../../packages/compiler/src/codegen/continuations/requests.js";
import { transfer } from "../../packages/compiler/src/codegen/continuations/transfer.js";

export function assembleRuntime({ instrument = false } = {}) {
  const strings = [""];
  const artifact = { strings, types: {}, functions: {}, sites: [] };
  const names = {
    strings,
    layouts: new RecordLayouts(artifact, false),
    instrument,
    relocatable: true,
    id(value) {
      const index = strings.indexOf(value);
      if (value.includes("\0")) throw new Error("Invalid runtime symbol");
      return index < 0 ? strings.push(value) - 1 : index;
    },
  };
  const source = [
    // Slot zero is replaced by the external import only for programs
    // which actually contain synchronous adapter calls. No indices move.
    "(func $op.external (param i32 eqref) (result eqref) (unreachable))",
    base(names),
    instrument ? tableCounters() : "",
    textAccess,
    literalPool("relocatable"),
    panics(names, true),
    calls(names),
    assertions(names),
    guardedValues(names),
    outcomes(names),
    transfer(0),
    frames(names, 0),
    guards(),
    handlers(names),
    inheritance(names),
    requests(names),
    records(names),
    collections(names),
    tables(names),
    text(names),
    floats(names),
    format(names),
    metadata(names, artifact, true),
    codecErrors(names),
    codecRecords(names),
    codecScalars(names, true),
    codecJson(names),
    messagepack(names),
    codecRuntime(names),
  ].join("\n");
  const module = binaryen.parseText(`(module\n${source}\n)`);
  try {
    module.setFeatures(VOYD_BINARYEN_FEATURES);
    for (let i = 0; i < module.getNumFunctions(); i++) {
      const { name } = binaryen.getFunctionInfo(module.getFunctionByIndex(i));
      if (i === 0 && name !== "op.external")
        throw new Error("Expected the external stub at index zero");
      module.addFunctionExport(name, runtimeSymbol(name));
    }
    const encoded = new TextEncoder().encode(strings.join("\0"));
    const table = new Uint8Array(1 + encoded.length);
    table[0] = runtimeObjectVersion;
    table.set(encoded, 1);
    module.addCustomSection("voyd.runtime", table);
    const files = Object.entries(library).flat();
    if (files.some((s) => s.includes("\0")))
      throw new Error("NUL in library source");
    module.addCustomSection(
      "voyd.library",
      new TextEncoder().encode(files.join("\0")),
    );
    if (!module.validate()) throw new Error("Invalid runtime object");
    // The guest links concrete GC operations by type name. Binaryen can
    // reorder type indices during serialization, so retain the name map.
    const debug = binaryen.getDebugInfo();
    try {
      binaryen.setDebugInfo(true);
      return module.emitBinary();
    } finally {
      binaryen.setDebugInfo(debug);
    }
  } finally {
    module.dispose();
  }
}
// Keep group membership with the shared ABI declarations. The linker
// selects the groups based on the signatures and calls of each program.
function runtimeSymbol(name) {
  const key = "$" + name;
  if (Object.hasOwn(panicExports, key)) return key;
  if (Object.hasOwn(valueExports, key)) return key + ":values";
  if (Object.hasOwn(outcomeExports, key)) return key + ":outcomes";
  if (Object.hasOwn(callbackExports, key)) return key + ":callbacks";
  if (Object.hasOwn(adapterExports, key)) return key + ":adapters";
  return "@" + name;
}

// Fixed, program-independent primitive conversions and typed GC accessors.
// The Voyd compiler emits the graph of calls for each requested wire type.
function codecRuntime(r) {
  const scalars = [
    "void",
    "bool",
    "i32",
    "i64",
    "f32",
    "f64",
    "String",
    "Bytes",
  ];
  const helpers = scalars.flatMap((scalar) =>
    [false, true].map(
      (decode) => `
    (func $codec.${decode ? "read" : "write"}.${scalar}
      (param $c (ref $Codec)) (param $v eqref) (param $p (ref null $CodecPath)) (result eqref)
      ${scalarBody({ r, decode }, scalar)})
  `,
    ),
  );
  return `
    (func $codec.open (param $format i32) (param $ignore i32) (result eqref)
      (struct.new $Codec (local.get $format) (local.get $ignore) (ref.null eq)))
    (func $codec.context (param eqref) (result (ref $Codec))
      (ref.cast (ref $Codec) (local.get 0)))
    (func $codec.cursor (param eqref) (result (ref null $CodecPath))
      (ref.cast (ref null $CodecPath) (local.get 0)))
    (func $codec.child (param (ref null $CodecPath)) (param eqref) (param i32) (result eqref)
      (struct.new $CodecPath (local.get 0) (local.get 1) (local.get 2)))
    (func $codec.error (param (ref $Codec)) (result eqref)
      (struct.get $Codec $error (local.get 0)))
    (func $codec.absent (param eqref) (result i32) (ref.is_null (local.get 0)))
    ${helpers.join("\n")}
  `;
}
