import type { Operation } from "@voyd-lang/lib/abi.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import type { World } from "./check.js";
import type { IR } from "./codegen-view/index.js";
import { substituteInput } from "./callback-inputs.js";
import { forwardCallback } from "./callbacks.js";
import { checkData, shapeId } from "./data.js";
import { runtime, type Value } from "./ir.js";
import {
  labelKey,
  layoutKey,
  parameterType,
  typeKey,
  type Ty,
} from "./types.js";

export function emitCall(
  b: Body,
  sig: Signature,
  args: IR[],
  span: Span,
): Value {
  const { decl, trait } = sig;
  if (sig.operation) {
    const type = sig.result!;
    const operation = operationInfo(b.world, sig);
    if (decl.generics.length) {
      // Restore the receiver and declared parameter rows for the handler.
      // A staged call has already removed self and refined its callbacks.
      const request = b.catalog.signature({ ...sig, operation: false });
      b.world.operations.request(operation.id, request);
    }
    b.require([trait!], span, { operation: operation.id });
    return { type, ir: runtime(span, "perform", type.id, args, { operation }) };
  }
  if (sig.dynamic) {
    const type = sig.result;
    if (!type)
      fail(
        span,
        "Recursive method " + decl.name + " needs an explicit result type",
        "trait",
      );
    b.require(sig.row?.types ?? [], span, { linked: true });
    const targets: Record<string, string> = Object.create(null);
    b.world.dynamic.push({ sig, targets, caller: b.fn, span });
    const name = decl.params[0]?.mutable ? "mutable" : "value";
    return {
      type,
      ir: runtime(span, "dispatch", type.id, args, { name, targets }),
    };
  }
  if (sig.derived) {
    const type = sig.result!;
    return {
      type,
      ir: runtime(span, sig.derived, type.id, args, {
        types: [sig.receiver!.id],
      }),
    };
  }
  const intrinsic = decl.attrs.find((a) => a.name === "intrinsic");
  if (intrinsic && sig.module.trusted) {
    b.require(sig.row?.types ?? [], span);
    return primitive(b, sig, args, span, intrinsic.args.id!);
  }
  const f = b.world.function(sig, span);
  const result = b.world.recursion.result(f);
  // Reuse the checked body, while keeping a caller's structural field
  // declarations when its explicit result has the same checked type.
  const type =
    sig.result?.layout &&
    sig.result.id === result.id &&
    sig.result.layout.key === layoutKey(result)
      ? sig.result
      : result;
  if (sig.row) b.require(sig.row.types, span, { linked: true });
  const inputs = b.world.callbackArguments(f, sig.params);
  if (!sig.row || sig.row.open) b.forward(f, span, { inputs });
  else b.world.operations.rows?.forward(f, { caller: b.fn, span });
  return {
    type,
    ir: { kind: "call", type: type.id, span, target: f.view.id, args },
    input: substituteInput(f.resultInput, inputs),
  };
}

function primitive(
  b: Body,
  sig: Signature,
  args: IR[],
  span: Span,
  op: string,
): Value {
  const type = sig.result!;
  const generics = [...sig.env.values()];
  const types = generics.map((t) => checkData(b.world, t, op, span) ?? t.id);
  if (
    [
      "i32",
      "i64",
      "f32",
      "f64",
      "sqrt",
      "abs",
      "ceil",
      "floor",
      "trunc",
      "nearest",
    ].includes(op)
  )
    return {
      type,
      ir: { kind: "unary", op, type: type.id, span, value: args[0]! },
    };
  if (op === "min" || op === "max")
    return {
      type,
      ir: {
        kind: "binary",
        op,
        type: type.id,
        span,
        left: args[0]!,
        right: args[1]!,
      },
    };
  if (op.startsWith("wrapping_")) {
    const symbol: Record<string, string> = {
      wrapping_add: "+%",
      wrapping_sub: "-%",
      wrapping_mul: "*%",
    };
    return {
      type,
      ir: {
        kind: "binary",
        op: symbol[op]!,
        type: type.id,
        span,
        left: args[0]!,
        right: args[1]!,
      },
    };
  }
  if (op === "task_spawn" || op === "task_detach") {
    const work = sig.params[0]!;
    forwardCallback(
      b,
      {
        type: work.type,
        callable: { implementation: b.world.callbackTargets.get(work) },
        input: b.world.callbackInputs.get(work),
      },
      span,
    );
  }
  const name = op === "string_slice" ? sig.params[1]?.decl.label : undefined;
  return {
    type,
    ir: {
      kind: "runtime",
      span,
      op,
      type: type.id,
      args,
      data: { types, name },
      intrinsic: true,
    },
    fresh: op.endsWith("_new"),
  };
}

export const effectId = (trait: Ty): string =>
  trait.origin?.decl.attrs.find((a) => a.name === "effect")?.args.id ??
  trait.id;
export function operationInfo(world: World, sig: Signature): Operation {
  const { decl, result } = sig;
  const trait = sig.trait!;
  if (!result) fail(decl.span, "Trait operation needs a result type", "trait");
  // Calls may already have dropped self or refined a callback's effect row.
  // Handlers and callers must agree on the specialized declaration instead.
  const inputs = world.types.params(decl.params.slice(1), sig);
  const params = inputs.map((p) => parameterType(p, world.types).id);
  const signature = inputs.map(({ decl: p, type }) => {
    const label = p.label ? labelKey(p.label) + ":" : "";
    return label + (p.optional ? "?" : "") + type.id;
  });
  const methodArgs = decl.generics.map((p) => {
    const type = sig.env.get(p.name);
    if (!type)
      fail(p.span, "Generic operation requires a specialization", "effect");
    return type;
  });
  const effect = effectId(trait);
  const owner = effect === trait.id ? effect : typeKey(effect, trait.args);
  const method = typeKey(labelKey(decl.name), methodArgs);
  const explicit = decl.attrs.find((a) => a.name === "operation")?.args.id;
  const id = explicit
    ? typeKey(explicit, [...trait.args, ...methodArgs])
    : owner + "::" + method + "(" + signature.join(",") + ")";
  return {
    id,
    label: trait.id + "::" + decl.name,
    effect,
    params,
    result: result.id,
    mutable: decl.params[0]?.mutable,
    mode: decl.resume ? "resume" : "tail",
  };
}

export function foreign(
  b: Body,
  sig: Signature,
  id: string,
  args: IR[],
): Value {
  if (!sig.result)
    fail(sig.decl.span, "External functions require an explicit result");
  const { name, span } = sig.decl;
  const effects = [...new Set((sig.row?.types ?? []).map(effectId))].sort();
  // Adapter fingerprints include field and variant order. Use the external
  // declaration's projection while keeping the Wasm signature canonical.
  const params = sig.params.map((p) =>
    shapeId(b.world, parameterType(p, b.types)),
  );
  const label = id + "::" + name;
  const operation: Operation = {
    external: id,
    id: label,
    label,
    params,
    effect: effects[0] ?? "",
    effects,
    mode: "tail",
    result: shapeId(b.world, sig.result),
  };
  b.require(sig.row?.types ?? [], span);
  return {
    type: sig.result,
    ir: runtime(span, "external", sig.result.id, args, { operation, name }),
  };
}
