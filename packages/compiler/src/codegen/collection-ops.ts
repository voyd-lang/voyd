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
    case "array_in_bounds":
      return mod.call("array.inBounds", [arg(0), arg(1)], binaryen.i32);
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
    case "bytes_len":
    case "byte_buffer_len":
    case "string_byte_len":
      return mod.call("byteLen", [arg(0)], binaryen.i32);
    case "byte_buffer_as_bytes":
      return mod.call(
        "text.cast",
        [runtime.token(node.type), arg(0)],
        binaryen.eqref,
      );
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
  }
}
