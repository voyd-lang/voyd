import binaryen from "binaryen";
import type {
  FunctionView,
  IR,
  TypeId,
} from "../semantics/codegen-view/index.js";
import type { Aggregate } from "./aggregates.js";
import { valueType } from "./runtime.js";

export type AggregateSource =
  | Extract<IR, { kind: "literal" }>
  | { kind: "record"; names: readonly string[]; args: readonly IR[] };

type Constructor = { type: TypeId; names: readonly string[] };

/** A forwarding constructor only allocates a record from its arguments,
 * in order. Each call can stay scalar independently of other escaping calls.
 * Retain calls when measuring frames, even for these trap-free bodies. */
export function aggregateSources({
  functions,
  shapes,
  opaque,
  instrument,
}: {
  functions: readonly FunctionView[];
  shapes: ReadonlyMap<TypeId, Aggregate>;
  opaque: ReadonlySet<string>;
  instrument: boolean;
}) {
  const constructors = new Map<string, Constructor>();
  const constants = new Map<string, { type: TypeId; value: AggregateSource }>();

  function record(
    node: IR,
  ): Extract<AggregateSource, { kind: "record" }> | undefined {
    if (node.kind !== "call" && node.kind !== "runtime") return;
    const shape = shapes.get(node.type);
    if (!shape) return;
    const names = fieldNames(node, constructors);
    if (!names) return;
    const { args } = node;
    if (names.length !== args.length || names.length !== shape.fields.length)
      return;
    if (
      !shape.fields.every(
        ({ name, type }) => !!name && args[names.indexOf(name)]?.type === type,
      )
    )
      return;
    return { kind: "record", names, args };
  }

  if (!instrument) {
    for (const fn of functions) {
      if (opaque.has(fn.id) || fn.effects.length || fn.locals.length) continue;
      const body = singleExpression(fn);
      if (body.kind !== "runtime" || body.type !== fn.result) continue;
      const fields = record(body);
      if (!fields || fields.args.length !== fn.params.length) continue;
      if (
        fields.args.every(
          (arg, i) =>
            arg.kind === "get" && arg.slot === i && arg.type === fn.params[i],
        )
      )
        constructors.set(fn.id, { type: fn.result, names: fields.names });
    }
    // Preserve lazy initialization, guards and retries unless evaluating the
    // initializer is exactly reading scalar literals. Never fold arithmetic.
    for (const fn of functions) {
      if (
        !opaque.has(fn.id) ||
        fn.params.length ||
        fn.effects.length ||
        fn.locals.length
      )
        continue;
      const body = singleExpression(fn);
      if (body.type !== fn.result) continue;
      const value = scalarLiteral(body) ? body : record(body);
      if (
        !value ||
        (value.kind === "record" && !value.args.every(scalarLiteral))
      )
        continue;
      constants.set(fn.id, { type: fn.result, value });
    }
  }
  return {
    forwarded: (target: string) => constructors.has(target),
    source(node: IR): AggregateSource | undefined {
      if (
        node.kind === "runtime" &&
        node.op === "constant" &&
        !node.args.length
      ) {
        const constant = constants.get(node.data?.name ?? "");
        return constant?.type === node.type ? constant.value : undefined;
      }
      return record(node);
    },
  };
}

function fieldNames(
  node: Extract<IR, { kind: "call" | "runtime" }>,
  constructors: ReadonlyMap<string, Constructor>,
) {
  if (node.kind === "runtime")
    return node.op === "record" ? node.data?.names : undefined;
  const target = constructors.get(node.target);
  return target?.type === node.type ? target.names : undefined;
}

function singleExpression(fn: FunctionView) {
  return fn.body.kind === "block" && fn.body.items.length === 1
    ? fn.body.items[0]!
    : fn.body;
}

function scalarLiteral(node: IR): node is Extract<IR, { kind: "literal" }> {
  return (
    node.kind === "literal" &&
    node.value !== null &&
    typeof node.value !== "string" &&
    valueType(node.type) !== binaryen.eqref
  );
}
