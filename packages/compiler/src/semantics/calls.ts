import { typeText } from "./type-text.js";
import type { IR } from "./codegen-view/index.js";
import { substituteInput } from "./callback-inputs.js";
import { forwardCallback } from "./callbacks.js";
import { checkVisibility, lend } from "./access.js";
import {
  bindArgs,
  parameterContract,
  stageArguments,
  type Input,
} from "./arguments.js";
export type { Input } from "./arguments.js";
import { continueCall } from "./effects.js";
import type { Expression, Param } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import type { Candidate } from "./catalog.js";
import { block, read, runtime, snapshot, type Value } from "./ir.js";
import { byName, typeParameters, type FunctionType, type Ty } from "./types.js";
import { construct, constructionType } from "./construction.js";
import { optionalAccess, project } from "./values.js";
import { infer, substitute } from "./relations.js";
import { emitCall } from "./targets.js";

import { methodSearch } from "./method-search.js";
import { argumentHint } from "./inference.js";
import {
  checkImplementation,
  resolveCall,
  type Request,
  type Match,
} from "./overloads.js";

export function call(b: Body, e: Expression<"call">, expected?: Ty): Value {
  const { span, callee, args } = e;
  if (callee.kind === "name" && b.continuation?.mode === callee.name)
    return continueCall(b, b.continuation, e);
  if (callee.kind === "member") {
    const typeArgs = callee.args.map((t) => b.types.resolve(t, b.scope));
    const trait = callee.trait && b.types.resolve(callee.trait, b.scope);
    const method = (receiver: Value) => {
      b.world.definitions.inspect(b.scope, callee.nameSpan, receiver.type);
      const type = receiver.type.bound ?? receiver.type;
      const callableField =
        !trait &&
        type.fields.some((f) => f.name === callee.name && f.type.fn) &&
        !b.world.methods.requirement(b, callee);
      b.callReads?.record(
        callee.receiver.span,
        callableField && !callee.optional ? callee.name : undefined,
      );
      if (callableField)
        return invokeClosure(b, project(b, receiver, callee), e);
      return invokeMethod(b, receiver, {
        name: callee.name,
        args,
        span,
        expected,
        typeArgs,
        trait,
        nameSpan: callee.nameSpan ?? callee.span,
      });
    };
    return callee.optional
      ? optionalAccess(b, callee.receiver, method)
      : method(b.expr(callee.receiver));
  }
  if (
    callee.kind !== "name" ||
    b.locals.has(callee.name) ||
    b.scope.module
      .lookup(callee.name, callee.span)
      .some((r) => r.decl.kind === "const")
  )
    return invokeClosure(b, b.expr(callee), e);
  const { name } = callee;
  if (name.startsWith("__"))
    fail(
      callee.span,
      "Raw intrinsic names are reserved for the compiler",
      "access",
    );
  const typeArgs = callee.args.map((t) => b.types.resolve(t, b.scope));
  const req: Request = {
    name,
    args,
    span,
    expected,
    typeArgs,
    nameSpan: callee.nameSpan ?? callee.span,
  };
  const module = b.scope.module;
  const ref = byName(module, name);
  if (ref) {
    if (callee.ownerArgs?.length && callee.args.length)
      fail(
        callee.span,
        "Choose either owner or member type arguments for a constructor",
      );
    const parameters = callee.ownerArgs ?? callee.args;
    const type = constructionType(
      b,
      { kind: "name", name, args: parameters, span: callee.span },
      expected,
    );
    const groups = b.catalog
      .methods(type, "init", { from: module })
      .map((g) => g.filter((c) => !instance(c)));
    if (groups.some((g) => g.length)) {
      // A user initializer may return an argument or a module constant.
      // A writable temporary must own a snapshot even in that case.
      const value = choose(b, { ...req, typeArgs: [] }, groups);
      return { type: value.type, ir: snapshot(value), fresh: true };
    }
    if (type.kind !== "object")
      fail(span, "No accessible constructor for " + name, "access");
    if (args.some((a) => !a.label || a.mutable))
      fail(span, "Field construction requires labeled value arguments");
    return construct(
      b,
      {
        kind: "record",
        type: { kind: "name", name, args: parameters, span: callee.span },
        fields: args.map((a) => ({
          name: a.label,
          value: a.value,
          span: a.span,
        })),
        span,
      },
      expected,
    );
  }
  const qualified = qualifier(b, callee);
  if (qualified) {
    const { owner, method } = qualified;
    const groups =
      owner.kind === "trait"
        ? [
            b.catalog
              .requirements(owner)
              .filter((c) => instance(c) && c.decl.name === method)
              .map((c) => ({ ...c, operation: true })),
          ]
        : methodCandidates(b, owner, {
            ...req,
            method,
            inputs: args,
          }).groups.map((g) => g.filter((c) => !instance(c)));
    return choose(b, req, groups);
  }
  return invokeNamed(b, req);
}

export function qualifier(
  b: Body,
  node: Expression<"name">,
): { owner: Ty; method: string } | undefined {
  const at = node.name.lastIndexOf("::");
  if (at < 0) return;
  const name = node.name.slice(0, at),
    method = node.name.slice(at + 2);
  const ref = byName(b.scope.module, name);
  let owner = b.scope.env.get(name);
  if (!owner && ref && "generics" in ref.decl) {
    const declared = typeParameters(ref);
    const generic = node.ownerArgs?.map((t) => b.types.resolve(t, b.scope)) ?? [
      ...b.types.variables(declared.generics, declared.module).values(),
    ];
    owner = b.types.instantiate(ref, generic, node.span);
  }
  return owner && { owner, method };
}

const instance = (c: Candidate) => c.decl.params[0]?.name === "self";
type MethodSite = Pick<Request, "name" | "span" | "nameSpan"> & {
  method?: string;
  trait?: Ty;
  inputs?: Input[];
  reference?: FunctionType;
};
export function methodCandidates(b: Body, receiver: Ty, site: MethodSite) {
  const bound = b.world.methods.requirement(b, site);
  const name = site.method ?? site.name;
  const { inputs } = site;
  const groups = b.catalog.methods(receiver, name, {
    from: b.scope.module,
    selected: site.trait ?? bound?.trait,
    filter: (trait) =>
      methodSearch(b, trait, {
        name,
        instance: !site.method,
        args: inputs,
        hint: site.reference,
      }),
  });
  if (!bound) return { groups, bound: false };
  return {
    bound: true,
    groups: groups.map((group) =>
      group.filter((c) => b.catalog.matchesRequirement(c, bound)),
    ),
  };
}

function receiverInput(v: Value): Input {
  const span = v.ir.span;
  return {
    checked: v,
    implicit: true,
    mutable: false,
    span,
    value: { kind: "void", span },
  };
}
export function invokeMethod(
  b: Body,
  receiver: Value,
  req: Request & { trait?: Ty },
): Value {
  const methods = methodCandidates(b, receiver.type, {
    ...req,
    inputs: req.args,
  });
  const groups = methods.groups.map((g) => g.filter(instance));
  if (!req.trait && !methods.bound)
    groups.push(
      b.scope.module
        .lookup(req.name)
        .flatMap((r) => b.catalog.fromRef(r))
        .filter((c) => !c.operation),
    );
  return choose(
    b,
    { ...req, args: [receiverInput(receiver), ...req.args] },
    groups,
  );
}
export function invokeNamed(b: Body, req: Request): Value {
  const refs = b.scope.module.lookup(req.name, req.nameSpan);
  const group = refs
    .filter((r) => !req.decl || req.decl === r.decl)
    .flatMap((r) => b.catalog.fromRef(r))
    .filter(
      (candidate, index, all) =>
        !candidate.operation ||
        all.findIndex(
          (other) =>
            other.decl === candidate.decl &&
            other.trait?.id === candidate.trait?.id,
        ) === index,
    );
  return choose(b, req, [group]);
}

function choose(b: Body, req: Request, groups: Candidate[][]): Value {
  return apply(b, req, resolveCall(b, req, groups));
}

function apply(b: Body, req: Request, m: Match): Value {
  const { span, args } = req;
  const { sig, slots, values, binding } = m;
  const { decl } = sig;
  checkVisibility(b, sig, span);
  if (sig.result && req.expected) infer(sig.result, req.expected, slots);
  const sub = (type: Ty) => substitute(b.types, type, slots);
  const env = new Map([...sig.env].map(([name, type]) => [name, sub(type)]));
  for (const [name, t] of sig.env) {
    const value = env.get(name)!;
    if (
      t.kind === "param" &&
      value === t &&
      ![...b.scope.env.values()].includes(t)
    )
      fail(span, "Cannot infer type argument " + name + " of " + decl.name);
    if (t.bound && !b.relations.fits(value, sub(t.bound), b.scope.module))
      fail(
        span,
        "Type " +
          typeText(value) +
          " does not satisfy " +
          typeText(sub(t.bound)),
        "trait",
      );
  }
  const chosen = b.catalog.signature({
    ...sig,
    env,
    receiver: sig.receiver && sub(sig.receiver),
    trait: sig.trait && sub(sig.trait),
  });
  checkImplementation(b, chosen, span);
  b.world.methods.record(b.scope, req, chosen);
  if (chosen.operation) {
    // A contextual call has no caller-owned receiver place to lend back.
    chosen.params = chosen.params.slice(1);
    chosen.chain = false;
  }
  const { params } = chosen;
  const reference = req.nameSpan ?? span;
  b.world.analysis.references.push({
    span: reference,
    definition: decl.nameSpan ?? decl.span,
  });
  const { prepare, ordered, paths, forwarded } = stageArguments(b, {
    span,
    args,
    values,
    binding,
    params,
    scope: chosen,
    contract: parameterContract(b, chosen),
    chain: chosen.chain,
    indirect: chosen.dynamic || chosen.operation,
  });
  const value = emitCall(b, chosen, ordered, span);
  if (paths.length) {
    const fn = value.ir.kind === "call" ? b.world.function(chosen) : undefined;
    const operation =
      value.ir.kind === "runtime" ? value.ir.data?.operation?.id : undefined;
    lend(b, paths, [{ fn, operation, row: chosen.row?.types }, ...forwarded]);
  }
  if (chosen.chain) {
    const type = chosen.receiver!;
    const place = block([...prepare, value.ir, ordered[0]!], span, "$place");
    return {
      type,
      ir: read(place, type),
      place,
      path: values[0]?.path,
      refinement: values[0]?.refinement,
      readonlyProjection: values[0]?.readonlyProjection,
      fresh: values[0]?.fresh,
    };
  }
  return prepare.length
    ? { ...value, ir: block([...prepare, value.ir], span) }
    : value;
}

function invokeClosure(b: Body, closure: Value, e: Expression<"call">): Value {
  const { span, args } = e;
  const fn = closure.type.fn;
  if (!fn) fail(span, "Cannot call value of type " + typeText(closure.type));
  if (
    (e.callee.kind === "name" || e.callee.kind === "member") &&
    e.callee.args.length
  )
    fail(span, "A function value does not accept type arguments", "overload");
  const source = closure.callable?.declaration;
  // Parameters are refined for this call only. A default expression belongs
  // to a statically identified declaration, never to a shared function type.
  const params = (source?.params ?? fn.params).map((p) => ({ ...p }));
  const binding = bindArgs(params, args);
  if (!binding)
    fail(span, "Invalid callback argument count or labels", "overload");
  const values = args.map((arg, i) => {
    return b.expr(
      arg.value,
      argumentHint(b, arg, {
        params,
        positions: binding[i]!,
        resolve: (t) => t,
      }),
    );
  });
  const { prepare, ordered, paths, forwarded } = stageArguments(b, {
    span,
    args,
    values,
    binding,
    params,
    scope: source ?? b.scope,
    indirect: true,
  });
  const implementation = closure.callable?.implementation;
  const inputs = b.world.callbackArguments(implementation, params);
  const effects = forwardCallback(b, { ...closure, inputs }, span);
  lend(b, paths, [effects, ...forwarded]);
  // Fetch the callee before any argument, including reordered labels.
  const prefix: IR[] = [];
  const target = b.store(closure.ir, prefix);
  const result = runtime(span, "invoke", fn.result.id, [target, ...ordered]);
  return {
    type: fn.result,
    ir: block([...prefix, ...prepare, result], span),
    input: substituteInput(
      implementation?.resultInput ?? closure.input?.fields?.get("()"),
      inputs,
    ),
  };
}

export const implicitParam = (
  name: string,
  span: Span,
  mutable = false,
): Param => ({ name, span, mutable, optional: false });
