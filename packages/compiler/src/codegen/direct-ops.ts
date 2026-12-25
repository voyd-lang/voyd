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
    case "is": {
      if (!data?.name) return;
      const value = args[0]!;
      const expected = runtime.token(data.name);
      if (runtime.program.layouts.hasDirectTag(value.type, data.name))
        return mod.i32.eq(
          mod.call("type", [emitter.expression(value)], binaryen.i32),
          expected,
        );
      return mod.call("isType", [boxed(value), expected], binaryen.i32);
    }
    case "assert":
      // A supplied message must still run even on success.
      if (args.length === 1 && type === "void")
        return mod.if(
          mod.i32.eqz(emitter.expression(args[0]!)),
          mod.call(
            "fail",
            [runtime.site(node), runtime.token("Assertion failed")],
            binaryen.none,
          ),
        );
      return;
    case "equal":
      if (args[0]?.type === "String" && args[1]?.type === "String")
        return mod.call("key.sameText", args.map(boxed), binaryen.i32);
      return;
    case "copy":
      if (args[0]!.type === type && valueType(type) !== binaryen.eqref)
        return emitter.expression(args[0]!);
      return runtime.unbox(type, ref("copy", [boxed(args[0]!)]));
    case "read":
      if (type === "i32")
        return mod.call(
          "read.i32",
          [emitter.expression(args[0]!)],
          binaryen.i32,
        );
      return runtime.unbox(type, ref(op, [boxed(args[0]!)]));
    case "cell":
      if (args[0]?.type === "i32")
        return ref("cell.i32", [emitter.expression(args[0])]);
      return ref("cell", [boxed(args[0]!)]);
    case "write":
      if (type === "void" && args[1]?.type === "i32")
        return mod.call(
          "write.i32",
          args.map((a) => emitter.expression(a)),
          binaryen.none,
        );
      if (type === "void")
        return mod.call("write", args.map(boxed), binaryen.none);
      return;
    case "lens":
      if (data?.name)
        return ref("fieldLens", [boxed(args[0]!), runtime.token(data.name)]);
      return;
  }
}

type Conditional = Extract<IR, { kind: "if" }>;

/** A failed nominal test on a saved local cannot change that local. Share
 * its tag along the uninterrupted else path only. A different subject, a
 * guard, a block or any computed receiver ends the chain. */
export function directTagChain(
  emitter: FunctionEmitter,
  node: Conditional,
  branch: (part: IR) => binaryen.ExpressionRef,
): binaryen.ExpressionRef | undefined {
  const { mod, runtime } = emitter;
  const arms: { test: Conditional; name: string }[] = [];
  let subject: Extract<IR, { kind: "get" }> | undefined;
  let rest: IR = node;
  while (rest.kind === "if" && rest.type === node.type) {
    const check = rest.condition;
    if (check.kind !== "runtime" || check.op !== "is" || !check.data?.name)
      break;
    const value = check.args[0];
    if (
      value?.kind !== "get" ||
      (subject &&
        (subject.slot !== value.slot || subject.type !== value.type)) ||
      !runtime.program.layouts.hasDirectTag(value.type, check.data.name)
    )
      break;
    subject ??= value;
    arms.push({ test: rest, name: check.data.name });
    rest = rest.no;
  }
  if (!subject || arms.length < 2) return;

  const slot = emitter.temporary(binaryen.i32);
  const tag = mod.call("type", [emitter.expression(subject)], binaryen.i32);
  let result = branch(rest);
  for (const { test, name } of arms.reverse()) {
    const matches = mod.i32.eq(
      mod.local.get(slot, binaryen.i32),
      runtime.token(name),
    );
    emitter.spans.set(matches, test.condition.span);
    result = mod.if(matches, branch(test.yes), result);
    emitter.spans.set(result, test.span);
  }
  return emitter.sequence([mod.local.set(slot, tag), result]);
}
