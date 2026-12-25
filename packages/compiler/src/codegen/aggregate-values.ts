import binaryen from "binaryen";
import type { IR } from "../semantics/codegen-view/index.js";
import type { Aggregate } from "./aggregates.js";
import type { FunctionEmitter } from "./function.js";
import { valueType } from "./runtime.js";
import { literal } from "./scalar.js";

type Expr = binaryen.ExpressionRef;

/** Scalarized records use tuple locals and multi-value returns. Wasm
 * parameters are flat, so expand a tuple at a call and reconstruct it on
 * parameter reads. A one-field value is already a native scalar. */
export function aggregateOperation(
  emitter: FunctionEmitter,
  node: Extract<IR, { kind: "runtime" | "call" }>,
): Expr | undefined {
  const { runtime, mod } = emitter;
  const plan = runtime.program.aggregates!;
  const shape = plan.value(node);
  const init = plan.source(node);
  if (init?.kind === "literal") return literal(mod, init);
  if (shape && init) return construct(emitter, shape, init);
  if (node.kind === "call") return;
  const [source] = node.args;
  switch (node.op) {
    case "field": {
      const receiver = source && plan.value(source);
      if (!receiver) return;
      const index = receiver.fields.findIndex(
        (f) => f.name === node.data?.name,
      );
      const value = emitter.expression(source!);
      return receiver.fields.length === 1
        ? value
        : mod.tuple.extract(value, index);
    }
    case "copy":
      // A narrowed structural view may hide a mutable collection. Only a
      // proven scalar flow or a closed nominal layout can omit the snapshot.
      if (
        source?.type === node.type &&
        (shape || runtime.program.layouts.immutable(node.type))
      )
        return emitter.expression(source);
      return;
    case "constant":
      if (shape) return unpackConstant(emitter, node, shape);
      return;
  }
}

export function aggregateParameter(
  mod: binaryen.Module,
  first: number,
  shape: Aggregate,
): Expr {
  return tuple(
    mod,
    shape.fields.map((field, i) =>
      mod.local.get(first + i, valueType(field.type)),
    ),
  );
}

export function expandArgument(
  emitter: FunctionEmitter,
  arg: IR,
  shape?: Aggregate,
): Expr[] {
  const value = emitter.operand(arg);
  if (!shape || shape.fields.length === 1) return [value];
  const { mod } = emitter;
  const slot = emitter.temporary(shape.wasm);
  // The first operand performs the entire computation. In particular, no
  // side effect can move past an earlier or later argument of the call.
  return shape.fields.map((_, i) => {
    const read = mod.tuple.extract(mod.local.get(slot, shape.wasm), i);
    return i === 0
      ? emitter.sequence([mod.local.set(slot, value), read])
      : read;
  });
}

function construct(
  emitter: FunctionEmitter,
  shape: Aggregate,
  { names, args }: { names: readonly string[]; args: readonly IR[] },
): Expr {
  const { mod } = emitter;
  const values = args.map((arg) => emitter.expression(arg));
  if (shape.fields.every((field, i) => names[i] === field.name))
    return tuple(mod, values);
  // Preserve the written order even for unobserved or trapping fields.
  const slots = args.map((arg) => emitter.temporary(valueType(arg.type)));
  const ordered = shape.fields.map(({ name, type }) =>
    mod.local.get(slots[names.indexOf(name)]!, valueType(type)),
  );
  return emitter.sequence([
    ...values.map((value, i) => mod.local.set(slots[i]!, value)),
    tuple(mod, ordered),
  ]);
}

function unpackConstant(
  emitter: FunctionEmitter,
  node: Extract<IR, { kind: "runtime" }>,
  shape: Aggregate,
): Expr {
  const { mod, runtime } = emitter;
  const slot = emitter.temporary(binaryen.eqref);
  const value = runtime.invoke(node, emitter.arguments(node), emitter.spans);
  const fields = shape.fields.map(({ name, type }) => {
    const read = runtime.program.layouts.reader(shape.id, name, type);
    const record = mod.local.get(slot, binaryen.eqref);
    return read
      ? mod.call(read, [record], valueType(type))
      : runtime.unbox(
          type,
          mod.call("field", [record, runtime.token(name)], binaryen.eqref),
        );
  });
  return emitter.sequence([mod.local.set(slot, value), tuple(mod, fields)]);
}

function tuple(mod: binaryen.Module, values: Expr[]): Expr {
  return values.length === 1 ? values[0]! : mod.tuple.make(values);
}
