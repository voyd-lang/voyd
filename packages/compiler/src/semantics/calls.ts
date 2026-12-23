import type { IR } from "./codegen-view/index.js";
import { forwardCallback } from "./callbacks.js";
import { lend } from "./access.js";
import { bindArgs, grouped, stageArguments, type Input } from "./arguments.js";
export type { Input } from "./arguments.js";
import { continueCall } from "./effects.js";
import type { Expression, FnDecl, Param } from "../parser/ast.js";
import { CompileError, fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import type { Candidate, Signature } from "./catalog.js";
import { block, read, runtime, type Value } from "./ir.js";
import {
  byName,
  hasParam,
  memberType,
  same,
  typeParameters,
  type Ty,
} from "./types.js";
import { construct, constructionType } from "./construction.js";
import { optionalAccess, project } from "./values.js";
import { infer, substitute } from "./relations.js";
import { emitCall } from "./targets.js";

type Request = {
  name: string;
  args: Input[];
  span: Span;
  expected?: Ty;
  typeArgs?: Ty[];
  decl?: FnDecl;
  nameSpan?: Span;
};
type Match = {
  sig: Signature;
  values: Value[];
  binding: number[][];
  score: number;
  slots: Map<string, Ty>;
};

export function call(b: Body, e: Expression<"call">, expected?: Ty): Value {
  const { span, callee, args } = e;
  if (callee.kind === "name" && b.continuation?.mode === callee.name)
    return continueCall(b, b.continuation, e);
  if (callee.kind === "member") {
    const typeArgs = callee.args.map((t) => b.types.resolve(t, b.scope));
    const trait = callee.trait && b.types.resolve(callee.trait, b.scope);
    const method = (receiver: Value) => {
      if (
        !trait &&
        receiver.type.fields.some((f) => f.name === callee.name && f.type.fn)
      )
        return invokeClosure(
          b,
          project(b, receiver, callee.name, callee.span),
          e,
        );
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
      .methods(type, "init")
      .map((g) => g.filter((c) => !instance(c)));
    if (groups.some((g) => g.length))
      return { ...choose(b, { ...req, typeArgs: [] }, groups), fresh: true };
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
        : b.catalog
            .methods(owner, method)
            .map((g) => g.filter((c) => !instance(c)));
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
export function input(v: Value, implicit = false): Input {
  const span = v.ir.span;
  return {
    checked: v,
    implicit,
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
  const groups = b.catalog
    .methods(receiver.type, req.name, req.trait)
    .map((g) => g.filter(instance));
  if (!req.trait)
    groups.push(
      b.scope.module
        .lookup(req.name)
        .flatMap((r) => b.catalog.fromRef(r))
        .filter((c) => !c.operation),
    );
  return choose(
    b,
    { ...req, args: [input(receiver, true), ...req.args] },
    groups,
  );
}
export function invokeNamed(b: Body, req: Request): Value {
  const refs = b.scope.module.lookup(req.name, req.nameSpan);
  const group = refs
    .filter((r) => !req.decl || req.decl === r.decl)
    .flatMap((r) => b.catalog.fromRef(r));
  return choose(b, req, [group]);
}

function choose(b: Body, req: Request, groups: Candidate[][]): Value {
  const { span, name, args } = req;
  const labels = args.flatMap((a) => (a.label ? [a.label] : []));
  if (new Set(labels).size !== labels.length)
    fail(span, "Duplicate argument label", "overload");
  let error: CompileError | undefined;
  const viable = groups
    .map((group) =>
      group.flatMap((c) => {
        const { generics } = c.decl;
        if (req.typeArgs?.length && req.typeArgs.length !== generics.length)
          return [];
        const env = b.types.variables(generics, c.module, c.env);
        const sig = b.catalog.signature({ ...c, env });
        if (sig.operation) sig.params = sig.params.slice(1);
        const binding = bindArgs(sig.params, args);
        return binding ? [{ sig, binding }] : [];
      }),
    )
    .filter((group) => group.length);
  for (const [index, group] of viable.entries()) {
    const unique = group.length === 1 && index === viable.length - 1;
    if (unique) {
      const { sig, binding } = group[0]!;
      return apply(b, req, match(b, req, { sig, binding, contextual: true }));
    }
    const applicable: Match[] = [];
    for (const candidate of group) {
      try {
        const isolated = b.world.probe(b);
        applicable.push(match(isolated, req, candidate));
      } catch (err) {
        if (!(err instanceof CompileError)) throw err;
        error ??= err;
      }
    }
    if (!applicable.length) continue;
    applicable.sort((a, c) => c.score - a.score);
    if (applicable[0]!.score === applicable[1]?.score)
      fail(span, "Ambiguous overload for " + name, "overload");
    const selected = applicable[0]!;
    return apply(b, req, match(b, req, { ...selected, contextual: true }));
  }
  if (error) throw error;
  if (!groups.some((g) => g.length))
    fail(span, "Unknown function or method " + name, "resolve");
  fail(
    span,
    "No overload of " +
      name +
      " accepts these argument labels, arity or type arguments",
    "overload",
  );
}

type CandidateMatch = {
  sig: Signature;
  binding: number[][];
  contextual?: boolean;
};
function match(
  b: Body,
  req: Request,
  { sig, binding, contextual }: CandidateMatch,
): Match {
  const slots = new Map<string, Ty>();
  for (const [i, t] of (req.typeArgs ?? []).entries()) {
    const variable = sig.env.get(sig.decl.generics[i]!.name)!;
    slots.set(variable.id, t);
  }
  // A result context can supply a hint to a nested generic call only
  // after argument labels and types have left a single target.
  const context = new Map(slots);
  if (contextual && sig.result && req.expected)
    infer(sig.result, req.expected, context);
  let score = 0;
  const values = req.args.map((a, index) => {
    const p = sig.params[binding[index]![0]!]!;
    const t = substitute(b.types, p.type, slots);
    const contextualType = substitute(b.types, t, context);
    const hint =
      grouped(a, p) ||
      (contextualType.kind === "param" && b.unresolved(contextualType))
        ? undefined
        : contextualType;
    const evaluated = a.checked ?? b.expr(a.value, hint);
    const v = a.mutable ? b.storage(evaluated) : evaluated;
    const literal =
      a.value.kind === "unary" && ["-", "+"].includes(a.value.op)
        ? a.value.value
        : a.value;
    if (literal.kind === "number" && !/[if](32|64)$/.test(literal.raw)) {
      const preferred =
        !/^0x/i.test(literal.raw) && /[.eE]/.test(literal.raw) ? "f64" : "i32";
      if (t.id === preferred) score += 1;
    }
    if (
      grouped(a, p) &&
      !["record", "object", "intersection"].includes(v.type.kind)
    )
      fail(
        a.span,
        "A group of labeled arguments requires a record or object",
        "overload",
      );
    for (const pos of binding[index]!) {
      const param = sig.params[pos]!;
      const field =
        grouped(a, param) &&
        v.type.fields.find((f) => f.name === param.decl.label);
      if (grouped(a, param) && !field) {
        if (param.decl.default || param.decl.optional) continue;
        fail(a.span, "Missing argument label " + param.decl.label, "overload");
      }
      const source = field ? memberType(field, b.types) : v.type;
      const pattern = param.type;
      infer(pattern, source, slots);
      const want = substitute(b.types, pattern, slots);
      const ok =
        (!!source.fn && !!want.fn && sameFunctionShape(b, source, want)) ||
        b.relations.fits(source, want, b.scope.module) ||
        (param.decl.optional &&
          b.relations.fits(source, b.types.optional(want), b.scope.module));
      if (!ok && !hasParam(want)) {
        if (param.decl.mutable)
          fail(
            a.span,
            "Writable storage must match exactly. Expected " +
              want.id +
              " but found " +
              source.id,
            "access",
          );
        if (want.fn && source.fn && want.fn.row && !want.fn.row.open)
          fail(
            a.span,
            "Callback type or effect row exceeds the bound of " + req.name,
            "effect",
          );
        b.relations.check(source, want, b.scope.module, a.span);
      }
      if (!hasParam(pattern)) score += same(source, want) ? 6 : 3;
      else if (pattern.kind !== "param") score += 2;
      if (
        a.value.kind === "lambda" &&
        want.fn &&
        a.value.params.length === want.fn.params.length
      )
        score += 1;
    }
    return v;
  });
  inferConstraints(b, sig, slots);
  for (const variable of sig.env.values()) {
    const actual = slots.get(variable.id);
    if (!actual || !variable.bound) continue;
    const constraint = substitute(b.types, variable.bound, slots);
    if (!b.unresolved(constraint)) {
      if (!b.relations.fits(actual, constraint, b.scope.module))
        fail(
          req.span,
          "Type " + actual.id + " does not satisfy " + constraint.id,
          "trait",
        );
      score += 1;
    }
  }
  // Prefer a concrete receiver implementation over a generic extension.
  if (sig.receiver) score -= sig.env.size - sig.decl.generics.length;
  return { sig, values, binding, score, slots };
}

function sameFunctionShape(b: Body, source: Ty, target: Ty) {
  const a = source.fn!,
    t = target.fn!;
  return (
    a.params.length === t.params.length &&
    a.params.every(
      (p, i) =>
        same(p.type, t.params[i]!.type) &&
        p.decl.label === t.params[i]!.decl.label &&
        p.decl.optional === t.params[i]!.decl.optional,
    ) &&
    b.relations.fits(a.result, t.result, b.scope.module)
  );
}

function inferConstraints(b: Body, sig: Signature, slots: Map<string, Ty>) {
  let changed = true;
  while (changed) {
    const initial = slots.size;
    for (const variable of sig.env.values()) {
      const actual = slots.get(variable.id);
      if (!actual || !variable.bound) continue;
      const unresolved = substitute(b.types, variable.bound, slots);
      for (const trait of unresolved.kind === "intersection"
        ? unresolved.args
        : [unresolved]) {
        if (trait.kind !== "trait" || !hasParam(trait)) continue;
        const witnesses = b.catalog.impls.flatMap((impl) => {
          if (impl.trait?.origin?.id !== trait.origin?.id) return [];
          const witness = b.catalog.match(impl, actual)?.trait;
          return witness ? [witness] : [];
        });
        if (witnesses.length === 1) infer(trait, witnesses[0]!, slots);
      }
    }
    changed = initial !== slots.size;
  }
}

function apply(b: Body, req: Request, m: Match): Value {
  const { span, args } = req;
  const { sig, slots, values, binding } = m;
  const { decl } = sig;
  if (
    sig.trait?.origin &&
    sig.trait.origin.module !== b.scope.module &&
    !sig.trait.origin.decl.pub
  )
    fail(
      span,
      "Trait " +
        sig.trait.name +
        " is private to " +
        sig.trait.origin.module.name,
      "access",
    );
  if (sig.receiver && !sig.trait && sig.module !== b.scope.module && !decl.pub)
    fail(
      span,
      "Method " + decl.name + " is private to " + sig.module.name,
      "access",
    );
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
        "Type " + value.id + " does not satisfy " + sub(t.bound).id,
        "trait",
      );
  }
  const chosen = b.catalog.signature({
    ...sig,
    env,
    receiver: sig.receiver && sub(sig.receiver),
    trait: sig.trait && sub(sig.trait),
  });
  if (chosen.operation) chosen.params = chosen.params.slice(1);
  const { params } = chosen;
  const reference = req.nameSpan ?? span;
  b.world.analysis.references.push({
    span: reference,
    definition: decl.nameSpan ?? decl.span,
  });
  const { prepare, ordered, paths } = stageArguments(b, {
    span,
    args,
    values,
    binding,
    params,
    scope: chosen,
    chain: chosen.chain,
    indirect: chosen.dynamic || chosen.operation,
  });
  const value = emitCall(b, chosen, ordered, span);
  if (paths.length) {
    const fn = value.ir.kind === "call" ? b.world.function(chosen) : undefined;
    const operation =
      value.ir.kind === "runtime" ? value.ir.data?.operation?.id : undefined;
    lend(b, paths, { fn, operation, row: chosen.row?.types });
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
  if (!fn) fail(span, "Cannot call value of type " + closure.type.id);
  if (
    (e.callee.kind === "name" || e.callee.kind === "member") &&
    e.callee.args.length
  )
    fail(span, "A function value does not accept type arguments", "overload");
  const source = b.world.defaults.get(closure.type);
  // Parameters are refined for this call only. A default expression belongs
  // to a statically identified declaration, never to a shared function type.
  const params = (source?.params ?? fn.params).map((p) => ({ ...p }));
  const binding = bindArgs(params, args);
  if (!binding)
    fail(span, "Invalid callback argument count or labels", "overload");
  const values = args.map((arg, i) => {
    const p = params[binding[i]![0]!]!;
    return b.expr(arg.value, grouped(arg, p) ? undefined : p.type);
  });
  const { prepare, ordered, paths } = stageArguments(b, {
    span,
    args,
    values,
    binding,
    params,
    scope: source ?? b.scope,
    indirect: true,
  });
  const implementation = b.world.callbacks.get(closure.type);
  lend(b, paths, { fn: implementation, row: fn.row?.types });
  forwardCallback(b, closure.type, span);
  // Fetch the callee before any argument, including reordered labels.
  const prefix: IR[] = [];
  const target = b.store(closure.ir, prefix);
  const result = runtime(span, "invoke", fn.result.id, [target, ...ordered]);
  return { type: fn.result, ir: block([...prefix, ...prepare, result], span) };
}

export const implicitParam = (
  name: string,
  span: Span,
  mutable = false,
): Param => ({ name, span, mutable, optional: false });
