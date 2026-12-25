import { typeText } from "./type-text.js";
import type { Arg } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import {
  overlaps,
  requestsFrom,
  type CallEffects,
  type RequestSite,
} from "./access.js";
import type { Signature } from "./catalog.js";
import type { Body } from "./body.js";
import { checkStorageRow, forwardCallback, retainRows } from "./callbacks.js";
import type { IR } from "./codegen-view/index.js";
import { read, runtime, snapshot, type Value } from "./ir.js";
import { same, type Parameter, type Scope } from "./types.js";
import { none, optionalPayload, project, wrapOptional } from "./values.js";

export type Input = Arg & { checked?: Value; implicit?: boolean };
type Plan = {
  params: Parameter[];
  scope: Scope;
  span: Span;
  args: Input[];
  binding: number[][];
  values: Value[];
  chain?: boolean;
  indirect?: boolean;
  contract?: Signature;
};

/** Trait defaults run where the requirement was written. Implementations
 * may use different local names for the same labeled or positional inputs. */
export function parameterContract(
  b: Body,
  sig: Signature,
): Signature | undefined {
  const owner = sig.trait?.origin?.decl;
  if (!owner || owner.kind !== "trait" || sig.dynamic || sig.operation) return;
  if (
    !owner.methods.some(
      (m) => m.name === sig.decl.name && m.params.some((p) => p.default),
    )
  )
    return;
  const requirement = b.catalog.resolvedRequirement(sig);
  return requirement?.params.some((p) => p.decl.default)
    ? requirement
    : undefined;
}

/** Map each written argument to the positions it supplies. A grouped argument
 * is evaluated once even when it provides multiple (reordered) labels. */
export function bindArgs(
  params: Parameter[],
  args: Input[],
): number[][] | undefined {
  const used = new Set<number>();
  const result: number[][] = [];
  for (const arg of args) {
    const position = params.findIndex(
      (p, i) => !used.has(i) && p.decl.label === arg.label,
    );
    const positions =
      position >= 0
        ? [position]
        : !arg.label && !arg.implicit
          ? params.flatMap((p, i) => (p.decl.label && !used.has(i) ? [i] : []))
          : [];
    if (!positions.length) return;
    for (const i of positions) used.add(i);
    result.push(positions);
  }
  if (
    params.some((p, i) => !used.has(i) && !p.decl.optional && !p.decl.default)
  )
    return;
  return result;
}

export const grouped = (a: Input, p: Parameter) => !a.label && !!p.decl.label;
/** Calls through either a declaration or a function value obey the same
 * order. Stage written arguments once, then defaults in declaration order.
 * When source and signature order already agree, Wasm stages the operands. */
export function stageArguments(b: Body, plan: Plan) {
  const enclosing = b.requestSites;
  if (!enclosing) return prepareArguments(b, plan);
  // Supplied expressions have already been checked in written order. Run
  // defaults and forward indirect callback requirements at the call site.
  // A default's declaration can live in an entirely different source file.
  const sites: RequestSite[] = [];
  b.requestSites = sites;
  try {
    const result = prepareArguments(b, plan);
    if (sites.length)
      enclosing.push({
        span: plan.span,
        canRequest: requestsFrom(sites, () => true, b.world.rows),
      });
    return result;
  } finally {
    b.requestSites = enclosing;
  }
}

function prepareArguments(
  b: Body,
  {
    args,
    binding,
    values,
    params,
    span,
    scope,
    chain,
    indirect,
    contract,
  }: Plan,
) {
  const prepare: IR[] = [],
    ordered: IR[] = [],
    paths: string[] = [];
  const forwarded: CallEffects[] = [];
  const simple =
    binding.every(
      (p, i) => p.length === 1 && p[0] === i && !grouped(args[i]!, params[i]!),
    ) &&
    binding.length === params.length &&
    !chain;
  const hasLoans = params.some((p) => p.decl.mutable);
  const loans =
    hasLoans && simple
      ? values.filter((_, i) => params[i]!.decl.mutable)
      : undefined;
  // Checked receivers and subscripts can have placeholder syntax. Inspect
  // the resolved operands once, in their written (evaluation) order.
  const lastHazard = values.findLastIndex((v) => !readOnly(v.ir));
  for (const [i, arg] of args.entries()) {
    const v = values[i]!;
    const positions = binding[i]!;
    const group = grouped(arg, params[positions[0]!]!);
    const groupValue = group
      ? { type: v.type, ir: b.store(v.ir, prepare), input: v.input }
      : v;
    for (const pos of positions) {
      const p = params[pos]!;
      if (group && !v.type.fields.some((f) => f.name === p.decl.label))
        continue;
      const supplied = group
        ? project(b, groupValue, { name: p.decl.label!, span: arg.span })
        : v;
      // A local handler can modify the original during a default, the
      // callee or a transitive callback.
      const borrowHazard =
        !!b.enclosing ||
        !!b.continuation ||
        (hasLoans && (!loans || !independent(b, supplied, loans))) ||
        i < lastHazard;
      if (!p.decl.mutable) {
        const actual = p.decl.optional
          ? (optionalPayload(supplied.type) ?? supplied.type)
          : supplied.type;
        // A substituted type parameter has a fixed storage type. An open
        // callback parameter instead specializes to the actual argument.
        if (p.decl.type?.kind === "name" && scope.env.has(p.decl.type.name))
          checkStorageRow(actual, p.type, arg.span);
        const open = p.type.fn && (!p.type.fn.row || p.type.fn.row.open);
        const implementation = supplied.callable?.implementation;
        if (open && implementation && !p.decl.optional)
          b.world.callbackTargets.set(p, implementation);
        if (supplied.input) b.world.callbackInputs.set(p, supplied.input);
        if (indirect)
          forwardOpen(
            b,
            {
              forwarded,
              formal: p.type,
              actual,
              callable: supplied.callable,
              input: supplied.input,
            },
            arg.span,
          );
        if (b.relations.fits(actual, p.type, b.scope.module))
          p.type = retainRows(b.types, p.type, [actual]);
      }
      const ir = argument(b, {
        p,
        arg,
        v: supplied,
        paths,
        group,
        span,
        borrowHazard,
      });
      ordered[pos] = simple ? ir : b.store(ir, prepare);
    }
  }
  defaults(b, {
    params,
    scope: contract ?? scope,
    declarations: contract?.params,
    forwarded: indirect ? forwarded : undefined,
    ordered,
    items: prepare,
    span,
  });
  // Access starts after omitted defaults, which can also perform operations.
  for (const [i, positions] of binding.entries()) {
    if (positions.some((index) => params[index]!.decl.mutable))
      b.checkProjection(values[i]!);
  }
  return { prepare, ordered, paths, forwarded };
}

/** A projection is only as safe as its base. Calls, requests, user-defined
 * equality and unrecognized operations may write through another argument. */
function readOnly(ir: IR): boolean {
  switch (ir.kind) {
    case "get":
    case "literal":
      return true;
    case "unary":
      return readOnly(ir.value);
    case "binary":
      return readOnly(ir.left) && readOnly(ir.right);
    case "runtime":
      // Building the bounds of a slice is pure only if both endpoints are.
      // Keep the receiver snapshot for e.g. items[resize(~items)..].
      if (ir.op === "range") return ir.args.every(readOnly);
      return (
        (ir.op === "read" || ir.op === "field" || ir.op === "lens") &&
        readOnly(ir.args[0]!)
      );
    default:
      return false;
  }
}

/** Writable roots have exclusive storage. Two projections may still overlap
 * through an ancestor, so compare the same escaped paths used for loans.
 * Ordinary parameters can be forwarded through recursion: any conflict with
 * a mutable parameter was snapshotted when entering this function. Arbitrary
 * expressions (including a call returning its input) have no such guarantee. */
function independent(b: Body, value: Value, loans: Value[]): boolean {
  const { path } = value;
  if (path) return loans.every((v) => v.path && !overlaps(path, v.path));
  let root = value.ir;
  while (root.kind === "runtime" && root.op === "field") root = root.args[0]!;
  return (
    root.kind === "get" &&
    root.slot < b.fn.view.params.length &&
    root.type !== "$place"
  );
}

function forwardOpen(
  b: Body,
  {
    forwarded,
    formal,
    actual,
    callable,
    input,
  }: {
    forwarded: CallEffects[];
    formal: Parameter["type"];
    actual: Parameter["type"];
    callable?: Value["callable"];
    input?: Value["input"];
  },
  span: Span,
) {
  if (formal.fn && (!formal.fn.row || formal.fn.row.open) && actual.fn)
    forwarded.push(forwardCallback(b, { type: actual, callable, input }, span));
  if (formal.kind === "record" || formal.kind === "tuple")
    for (const f of formal.fields) {
      const supplied = actual.fields.find((field) => field.name === f.name);
      if (supplied)
        forwardOpen(
          b,
          {
            forwarded,
            formal: f.type,
            actual: supplied.type,
            input: input?.fields?.get(f.name),
          },
          span,
        );
    }
}

function argument(
  b: Body,
  {
    p,
    arg,
    v,
    paths,
    group,
    span,
    borrowHazard = true,
  }: {
    borrowHazard?: boolean;
    p: Parameter;
    arg: Input;
    v: Value;
    paths: string[];
    group: boolean;
    span: Span;
  },
): IR {
  const { decl, type } = p;
  if (decl.mutable) {
    if (group || !(arg.implicit || arg.mutable))
      fail(
        span,
        "Mutable argument " + decl.name + " requires an explicit ~ marker",
        "access",
      );
    const storage = b.storage(v);
    if (!same(storage.type, type))
      fail(
        span,
        "Mutable storage must match exactly: " +
          typeText(type) +
          " required, found " +
          typeText(storage.type),
        "access",
      );
    if (v.path) {
      const path = v.path;
      if (paths.some((x) => overlaps(x, path)))
        fail(span, "Exclusive arguments overlap at " + path, "access");
      paths.push(path);
    }
    if (v.place) return v.place;
    if (arg.implicit && v.fresh) return runtime(span, "cell", "$place", [v.ir]);
    fail(
      span,
      "Mutable argument requires writable storage, found immutable value",
      "access",
    );
  }
  if (arg.mutable) fail(span, "Unexpected mutable argument marker ~", "access");
  if (v.type.fn && type.fn && !b.relations.fits(v.type, type, b.scope.module))
    fail(
      arg.span,
      "Callback parameters, return type or effect row exceed the declared bound",
      "effect",
    );
  const actual = decl.optional
    ? wrapOptional(b, v, type, arg.span)
    : b.coerce(v, type, arg.span);
  // Ordinary parameters are non-writable. A callee that stores a value
  // snapshots it at that boundary. Stage an explicit snapshot on observable
  // aliasing during argument evaluation.
  return borrowHazard ? snapshot(actual) : actual.ir;
}

type DefaultPlan = {
  forwarded?: CallEffects[];
  declarations?: Parameter[];
  params: Parameter[];
  scope: Scope;
  ordered: IR[];
  items: IR[];
  span: Span;
};
function defaults(
  b: Body,
  { params, scope, declarations, ordered, items, span, forwarded }: DefaultPlan,
) {
  if (ordered.length === params.length && params.every((_, i) => ordered[i]))
    return;
  const original = b.scope,
    locals = b.locals;
  b.scope = scope;
  b.locals = new Map();
  try {
    params.forEach(({ decl, type }, i) => {
      const p = declarations?.[i]?.decl ?? decl;
      if (!ordered[i]) {
        if (p.default) {
          const value = b.coerce(b.expr(p.default, type), type, p.default.span);
          if (forwarded)
            forwardOpen(
              b,
              {
                forwarded,
                formal: type,
                actual: value.type,
                callable: value.callable,
                input: value.input,
              },
              span,
            );
          params[i]!.type = value.type;
          if (value.input) b.world.callbackInputs.set(params[i]!, value.input);
          ordered[i] = b.store(snapshot(value), items);
        } else if (p.optional) ordered[i] = none(b, p.span).ir;
        else
          fail(
            span,
            "Missing required argument " + (p.label ?? p.name),
            "overload",
          );
      }
      const ir = p.mutable ? read(ordered[i]!, type) : ordered[i]!;
      b.locals.set(p.name, {
        span: p.nameSpan ?? p.span,
        value: {
          type: p.optional ? b.types.optional(type) : params[i]!.type,
          input: b.world.callbackInputs.get(params[i]!),
          ir,
        },
      });
    });
  } finally {
    b.scope = original;
    b.locals = locals;
  }
}
