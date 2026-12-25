import type { Operation } from "@voyd-lang/lib/abi.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import type { World } from "./check.js";
import type { IR } from "./codegen-view/index.js";
import { substituteInput } from "./callback-inputs.js";
import { forwardCallback } from "./callbacks.js";
import { checkData, shapeId, supportsAdapterData } from "./data.js";
import {
  capabilityAttribute,
  stableOperationId,
} from "./declarations/attributes.js";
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
    b.world.hashUses.record(sig.derived, sig.receiver, b.fn.userSite ?? span);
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
  const f = b.world.function(sig, b.fn.userSite ?? span);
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
  b.world.hashUses.record(op, generics[0], b.fn.userSite ?? span);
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
    },
    fresh:
      op.endsWith("_new") ||
      ["array_slice", "fixed_copy", "dict_keys", "dict_values"].includes(op),
  };
}

export const effectId = (trait: Ty): string =>
  (trait.origin && capabilityAttribute(trait.origin.decl)?.args.id) ?? trait.id;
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
  const explicit = trait.origin && stableOperationId(trait.origin.decl, decl);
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
  const ports = adapterOperations(b, sig);
  const operation: Operation = {
    external: id,
    ...(ports.length && { ports }),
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

function adapterOperations(b: Body, sig: Signature): Operation[] {
  // Only stable operation IDs can participate in a portable contract.
  // Keep the operation table at the call site so a provider cannot choose
  // arbitrary host operation IDs under an otherwise valid grant.
  return (sig.row?.types ?? [])
    .flatMap((trait) =>
      b.catalog.requirements(trait).flatMap((candidate) => {
        const { decl } = candidate;
        if (
          decl.params[0]?.name !== "self" ||
          decl.params[0].mutable ||
          decl.generics.length ||
          !trait.origin ||
          (capabilityAttribute(trait.origin.decl)?.name !== "capability" &&
            !stableOperationId(trait.origin.decl, decl))
        )
          return [];
        const method = b.catalog.signature(candidate);
        if (
          !method.result ||
          method.params.slice(1).some((p) => p.decl.mutable)
        )
          return [];
        const params = method.params
          .slice(1)
          .map((p) => parameterType(p, b.types));
        // An effect row can also authorize a platform implementation. A
        // non-data operation should not make that signature uncompilable.
        if (
          ![...params, method.result].every((type) =>
            supportsAdapterData(b.world, type),
          )
        )
          return [];
        return [
          {
            ...operationInfo(b.world, method),
            params: params.map((type) => shapeId(b.world, type)),
            result: shapeId(b.world, method.result),
          },
        ];
      }),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
