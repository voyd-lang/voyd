import binaryen from "binaryen";
import { defineFixedArray } from "@voyd-lang/lib/binaryen-gc/index.js";
import type { IR } from "../semantics/codegen-view/index.js";
import type { FunctionEmitter } from "./function.js";
import { valueType } from "./runtime.js";
import { packedElement } from "./wasm/collections-elements.js";

/** Keep scalar operands in Wasm registers on known collection operations. */
export function collectionOperation(
  emitter: FunctionEmitter,
  node: Extract<IR, { kind: "runtime" }>,
): binaryen.ExpressionRef | undefined {
  const { mod, runtime } = emitter;
  const arg = (index: number) => emitter.expression(node.args[index]!);
  const boxed = (index: number) =>
    runtime.box(node.args[index]!.type, arg(index));
  const native = (op: string, type: string) => {
    if (valueType(type) === binaryen.eqref) return;
    const name = `array.${op}.${type}`;
    return mod.getFunction(name) ? name : undefined;
  };
  const source = node.args[0];
  if (source?.kind === "get" && emitter.byteViews?.slots.has(source.slot)) {
    // Only a local.get is duplicated. The index runs once at the original
    // site, after loading the view and before checking its logical bounds.
    const lane = (i: number) => mod.tuple.extract(arg(0), i);
    if (node.op === "bytes_len") return lane(2);
    if (node.op === "bytes_at")
      return mod.call(
        "bytes.read",
        [runtime.site(node), lane(0), lane(1), lane(2), arg(1)],
        binaryen.i32,
      );
  }
  switch (node.op) {
    case "array":
    case "array_new": {
      const width = packedElement(runtime.artifact.types[node.type]);
      if (!width || node.args.some((a) => a.type !== width.type)) return;
      const array = defineFixedArray(mod, valueType(width.type), width.name);
      const values = node.args.map((item) => emitter.expression(item));
      const items = array.create(values, (type) => emitter.temporary(type));
      return mod.call(
        "array.wrap",
        [runtime.token(node.type), items],
        binaryen.eqref,
      );
    }
    case "array_len":
    case "deque_len":
      return mod.call("size", [arg(0)], binaryen.i32);
    case "array_nonempty":
      return mod.i32.ne(
        mod.call("size", [arg(0)], binaryen.i32),
        mod.i32.const(0),
      );
    case "array_take_last": {
      const take = native("take", node.type);
      if (take) return mod.call(take, [arg(0), arg(1)], valueType(node.type));
      return runtime.unbox(
        node.type,
        mod.call(
          "ring.take",
          [arg(0), arg(1), mod.i32.const(0)],
          binaryen.eqref,
        ),
      );
    }
    case "array_in_bounds":
      return mod.call("array.inBounds", [arg(0), arg(1)], binaryen.i32);
    case "array_at": {
      const at = native("at", node.type);
      if (at)
        return mod.call(
          at,
          [runtime.site(node), arg(0), arg(1)],
          valueType(node.type),
        );
      // As with a fused optional read, only a closed immutable layout
      // proves that the element has no writable storage to snapshot.
      const read = runtime.program.layouts.immutable(node.type)
        ? "array.at.ref"
        : "array.at";
      return runtime.unbox(
        node.type,
        mod.call(read, [runtime.site(node), arg(0), arg(1)], binaryen.eqref),
      );
    }
    case "array_item": {
      const item = native("item", node.type);
      if (item) return mod.call(item, [arg(0), arg(1)], valueType(node.type));
      // Lowering supplies both the logical bound and the enclosing copy.
      const value = mod.call("array.item", [arg(0), arg(1)], binaryen.eqref);
      return runtime.unbox(node.type, value);
    }
    case "array_get":
    case "fixed_get":
      return mod.call(
        "array.get",
        [runtime.site(node), arg(0), arg(1)],
        binaryen.eqref,
      );
    case "array_set": {
      const set = native("set", node.args[2]!.type);
      return mod.call(
        set ?? "array.set",
        [runtime.site(node), arg(0), arg(1), set ? arg(2) : boxed(2)],
        binaryen.none,
      );
    }
    case "array_push":
    case "deque_push_back": {
      const item = node.args[1]!;
      if (
        node.op === "array_push" &&
        valueType(item.type) === binaryen.eqref &&
        runtime.program.layouts.immutable(item.type)
      )
        return mod.call("array.push.ref", [arg(0), boxed(1)], binaryen.none);
      const push =
        node.op === "array_push"
          ? native("push", node.args[1]!.type)
          : undefined;
      return mod.call(
        push ?? "push",
        [arg(0), push ? arg(1) : boxed(1)],
        binaryen.none,
      );
    }
    case "dict_len":
    case "set_len":
      return mod.call("table.size", [arg(0)], binaryen.i32);
    case "dict_index":
    case "dict_contains":
    case "set_contains": {
      const index = mod.call("table.index", [arg(0), boxed(1)], binaryen.i32);
      return node.op === "dict_index"
        ? index
        : mod.i32.ge_s(index, mod.i32.const(0));
    }
    case "dict_item":
      return runtime.unbox(
        node.type,
        mod.call("table.item", [arg(0), arg(1)], binaryen.eqref),
      );
    case "dict_set":
    case "dict_try_insert": {
      const result = mod.call(
        "table.insert",
        [
          arg(0),
          boxed(1),
          boxed(2),
          mod.i32.const(Number(node.op === "dict_set")),
        ],
        binaryen.i32,
      );
      return node.op === "dict_set" ? mod.drop(result) : result;
    }
    case "set_insert":
      return mod.call(
        "table.insert",
        [arg(0), boxed(1), mod.ref.null(binaryen.eqref), mod.i32.const(0)],
        binaryen.i32,
      );
    case "bytes_len":
    case "byte_buffer_len":
    case "string_byte_len":
      return mod.call("byteLen", [arg(0)], binaryen.i32);
    case "string_to_string":
    case "string_as_slice":
    case "string_to_bytes":
    case "string_slice_bytes":
    case "bytes_slice":
    case "byte_buffer_as_bytes": {
      // A cast of a byte slice can construct the final view in one step.
      // Keep the bounds check and panic location of the original slice.
      const source = node.args[0]!;
      const slice =
        node.op === "string_slice_bytes" || node.op === "bytes_slice"
          ? node
          : source;
      if (
        slice.kind === "runtime" &&
        (slice.op === "string_slice_bytes" || slice.op === "bytes_slice")
      )
        return mod.call(
          "text.byteRange",
          [
            runtime.site(slice),
            runtime.token(node.type),
            ...slice.args.map((a) => emitter.expression(a)),
            mod.i32.const(Number(slice.op === "string_slice_bytes")),
          ],
          binaryen.eqref,
        );
      return mod.call(
        "text.cast",
        [runtime.token(node.type), arg(0)],
        binaryen.eqref,
      );
    }
    case "bytes_at":
      return mod.call(
        "bytes.at",
        [runtime.site(node), arg(0), arg(1)],
        binaryen.i32,
      );
    case "byte_buffer_push":
      return mod.call(
        "bytes.push",
        [runtime.site(node), arg(0), arg(1)],
        binaryen.none,
      );
    case "byte_buffer_extend":
      return mod.call("bytes.extend", [arg(0), arg(1)], binaryen.none);
  }
}
