import binaryen from "binaryen";
import type { IR } from "../semantics/codegen-view/index.js";
import type { FunctionEmitter } from "./function.js";
import { valueType } from "./runtime.js";

/** Fixed-arity operations do not need a polymorphic argument vector. Use
 * the same Wasm storage helpers as the generic path, including snapshots
 * and projections through mutable places. */
export function directOperation(
  emitter: FunctionEmitter,
  node: Extract<IR, { kind: "runtime" }>,
): binaryen.ExpressionRef | undefined {
  const { runtime, mod } = emitter;
  const { op, args, type, data } = node;
  const boxed = (arg: IR) => runtime.box(arg.type, emitter.expression(arg));
  const ref = (name: string, operands: binaryen.ExpressionRef[]) =>
    mod.call(name, operands, binaryen.eqref);
  switch (op) {
    case "record": {
      if (!data?.names) return;
      const make = runtime.program.layouts.construct(
        type,
        data.names,
        args.map((arg) => arg.type),
      );
      if (make)
        return ref(
          make,
          args.map((arg) => emitter.operand(arg)),
        );
      return;
    }
    case "field": {
      if (!data?.name) return;
      const receiver = args[0]!;
      const read = runtime.program.layouts.reader(
        receiver.type,
        data.name,
        type,
      );
      return read
        ? mod.call(read, [emitter.expression(receiver)], valueType(type))
        : runtime.unbox(
            type,
            ref("field", [boxed(receiver), runtime.token(data.name)]),
          );
    }
    case "trait_receiver":
      return runtime.unbox(
        type,
        ref("trait.receiver", [
          runtime.site(node),
          emitter.expression(args[0]!),
          runtime.token(data?.types?.[0] ?? ""),
        ]),
      );
    case "copy":
      if (args[0]!.type === type && valueType(type) !== binaryen.eqref)
        return emitter.expression(args[0]!);
      return runtime.unbox(type, ref("copy", [boxed(args[0]!)]));
    case "read":
    case "cell":
      return runtime.unbox(type, ref(op, [boxed(args[0]!)]));
    case "write":
      if (type === "void")
        return mod.call("write", args.map(boxed), binaryen.none);
      return;
    case "lens":
      if (data?.name)
        return ref("fieldLens", [boxed(args[0]!), runtime.token(data.name)]);
      return;
  }
}
