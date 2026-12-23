import type { Expr, Expression, Pattern } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import { checkVisibility, segment, type Access } from "./access.js";
import { Body, type Binding } from "./body.js";
import type { Checked } from "./check.js";
import { infer, inferRow, inferShape, substitute } from "./relations.js";
import { methodCandidates, qualifier } from "./calls.js";
import { checkImplementation } from "./overloads.js";
import type { IR } from "./codegen-view/index.js";
import { atPlace, get, runtime, snapshot, type Value } from "./ir.js";
import {
  argumentShape,
  distinct,
  parameterType,
  same,
  shapeHasParam,
  type Parameter,
  type Ty,
} from "./types.js";

export function lambda(b: Body, e: Expression<"lambda">, expected?: Ty): Value {
  const hint = expected?.fn;
  if (hint && e.params.length > hint.params.length)
    fail(e.span, "Too many callback parameters", "overload");
  const params = e.params.map((decl, i) => {
    const target = hint?.params[i];
    const type = decl.type ? b.types.resolve(decl.type, b.scope) : target?.type;
    if (!type || b.unresolved(type))
      fail(decl.span, "Cannot infer callback parameter " + decl.name);
    if (
      target &&
      ((!b.selecting && decl.mutable !== target.decl.mutable) ||
        decl.optional !== target.decl.optional)
    )
      fail(
        decl.span,
        "Callback parameter permissions must match the function type",
        "access",
      );
    return { decl, type };
  });
  if (hint)
    for (const p of hint.params.slice(params.length))
      params.push({ ...p, decl: { ...p.decl, name: "_" } });
  const result = e.result
    ? b.types.resolve(e.result, b.scope)
    : hint?.result && !b.unresolved(hint.result)
      ? hint.result
      : undefined;
  const { child, captures } = lift(b, {
    expr: e.body,
    span: e.span,
    params,
    result,
    mode: "value",
  });
  const bodyHint = result ?? (hint?.result.fn ? hint.result : undefined);
  child.finish(child.expr(e.body, bodyHint, result?.id === "void"));
  const declared = b.types.row(e.row, b.scope);
  const effects = child.fn.view.effects.map((id) => b.types.get(id));
  if (
    declared &&
    !declared.open &&
    effects.some((t) => !declared.types.some((a) => same(t, a)))
  )
    fail(e.span, "Callback exceeds its declared effect row", "effect");
  const closed = declared && !declared.open;
  const row = closed
    ? declared
    : {
        types: distinct([...(declared?.types ?? []), ...effects]),
        open: false,
      };
  const type = b.types.function({ params, result: child.fn.result!, row });
  return {
    ...closure(child.fn, type, captures, e.span),
    callable: closed ? undefined : { implementation: child.fn },
    input: b.world.rows.captured(child.fn),
  };
}

export function functionValue(
  b: Body,
  e: Expression<"name">,
  expected?: Ty,
): Value {
  const path = qualifier(b, e);
  const targets = path
    ? methodCandidates(b, path.owner, {
        ...e,
        method: path.method,
        reference: expected?.fn,
      })
        .groups.flat()
        .filter((c) => c.decl.params[0]?.name !== "self")
    : b.scope.module
        .lookup(e.name, e.span)
        .flatMap((r) => b.catalog.fromRef(r))
        .filter((c) => !c.operation);
  if (!targets.length)
    fail(e.span, "Unknown name " + e.name + " in this scope", "resolve");
  const choices = targets
    .flatMap((c) => {
      if (e.args.length && e.args.length !== c.decl.generics.length) return [];
      const env = b.types.variables(c.decl.generics, c.module, c.env);
      const sig = b.catalog.signature({ ...c, env });
      const slots = new Map<string, Ty>();
      e.args.forEach((t, i) =>
        slots.set(
          env.get(c.decl.generics[i]!.name)!.id,
          b.types.resolve(t, b.scope),
        ),
      );
      const hint = expected?.fn;
      if (hint) {
        if (sig.params.length !== hint.params.length) return [];
        for (const [i, p] of sig.params.entries()) {
          const target = hint.params[i]!;
          if (
            target.decl.label !== p.decl.label ||
            target.decl.optional !== p.decl.optional
          )
            return [];
          inferShape(p.type, target.type, slots);
          inferShape(target.type, p.type, slots);
          const source = substitute(b.types, p.type, slots),
            want = substitute(b.types, target.type, slots);
          if (
            !shapeHasParam(source) &&
            !shapeHasParam(want) &&
            argumentShape(source) !== argumentShape(want)
          )
            return [];
        }
      }
      const score = hint
        ? sig.params.reduce(
            (sum, p) =>
              sum +
              (shapeHasParam(p.type) ? (p.type.kind === "param" ? 0 : 2) : 6),
            0,
          )
        : 0;
      return [{ sig, slots, score }];
    })
    .sort((a, b) => b.score - a.score);
  if (!choices.length || choices[0]!.score === choices[1]?.score)
    fail(e.span, "Cannot identify a unique overload for " + e.name, "overload");
  const { sig: choice, slots } = choices[0]!;
  if (expected?.fn) {
    const hint = expected.fn;
    if (choice.result) infer(choice.result, hint.result, slots);
    choice.params.forEach((p, i) => infer(p.type, hint.params[i]!.type, slots));
    inferRow(choice.row, hint.row, slots);
  }
  const env = new Map(
    [...choice.env].map(([name, type]) => [
      name,
      substitute(b.types, type, slots),
    ]),
  );
  for (const [name, t] of choice.env) {
    const actual = env.get(name)!;
    if (b.unresolved(actual))
      fail(
        e.span,
        "Cannot infer type argument " + name + " of " + choice.decl.name,
      );
    if (t.bound)
      b.relations.check(
        actual,
        substitute(b.types, t.bound, slots),
        b.scope.module,
        e.span,
      );
  }
  const sig = b.catalog.signature({
    ...choice,
    env,
    receiver: choice.receiver && substitute(b.types, choice.receiver, slots),
    trait: choice.trait && substitute(b.types, choice.trait, slots),
  });
  checkImplementation(b, sig, e.span);
  b.world.methods.record(b.scope, e, sig);
  checkVisibility(b, sig, e.span);
  const fn = b.world.function(sig, e.span);
  b.world.analysis.references.push({
    span: e.nameSpan ?? e.span,
    definition: sig.decl.nameSpan ?? sig.decl.span,
  });
  const closed = sig.row && !sig.row.open;
  const effects = fn.view.effects.map((id) => b.types.get(id));
  const row = closed
    ? sig.row
    : { types: distinct([...(sig.row?.types ?? []), ...effects]), open: false };
  const type = b.types.function({
    params: sig.params,
    result: b.world.recursion.result(fn),
    row,
  });
  const declaration = sig.params.some((p) => p.decl.default) ? sig : undefined;
  return {
    ...closure(fn, type, [], e.span),
    callable: { implementation: closed ? undefined : fn, declaration },
  };
}

export function closure(
  fn: Checked,
  type: Ty,
  captures: IR[],
  span: Span,
): Value {
  return {
    type,
    ir: runtime(span, "closure", type.id, captures, { name: fn.view.id }),
    fresh: true,
  };
}

type LiftOptions = {
  expr: Expr;
  span: Span;
  params: Parameter[];
  result?: Ty;
  mode: "value" | "scope" | "handler";
};
/** Closure conversion captures only lexical bindings referenced from the
 * body. A handler's delimited body stays in its caller's storage scope. */
export function lift(
  b: Body,
  { expr, span, params, result, mode }: LiftOptions,
) {
  const uses: Access[] = [];
  const free = freeNames(expr, new Set(params.map((p) => p.decl.name)), uses);
  const refs = [...b.locals.keys()]
    .filter((name) => free.has(name))
    .map((name) => [name, b.local(name)!] as const);
  const captures: IR[] = refs.map(([name, source]) => {
    if (source.loan && mode === "value")
      fail(
        free.get(name)!,
        "Cannot capture mutable access to " + name,
        "access",
      );
    if (mode !== "value" && source.value.place) return source.value.place;
    return snapshot(source.value);
  });
  const input = params.map((p) =>
    p.decl.mutable ? "$place" : parameterType(p, b.types).id,
  );
  const fn = b.world.create(
    span,
    [...captures.map((ir) => ir.type), ...input],
    result,
  );
  const child = new Body(b.world, fn, b.scope);
  child.callReads = b.callReads;
  if (mode !== "value") child.flow = b.flow;
  refs.forEach(([name, source], i) => {
    const { type } = source.value,
      slot = get(span, i, captures[i]!.type);
    const binding: Binding = {
      ...source,
      declared: mode === "value" ? undefined : source.declared,
      value: {
        ...(slot.type === "$place"
          ? atPlace(type, slot, name)
          : { type, ir: slot }),
        callable: source.value.callable,
        input: source.value.input,
      },
    };
    child.locals.set(name, binding);
  });
  child.parameters(params, captures.length);
  return { child, captures, free, uses };
}

function patternNames(p: Pattern, names: Set<string>) {
  switch (p.kind) {
    case "bind":
      names.add(p.name);
      break;
    case "tuple":
      p.items.forEach((item) => patternNames(item, names));
      break;
    case "record":
    case "variant":
      if (p.kind === "variant" && p.as) names.add(p.as);
      p.fields.forEach((f) => patternNames(f.value, names));
      break;
  }
}
export function freeNames(expr: Expr, params: Set<string>, uses?: Access[]) {
  const names = new Map<string, Span>();
  // A lambda snapshots its captures at creation. An inner handler may run
  // at any point after installation. Use the outermost such boundary when
  // checking whether the surrounding continuation has already completed.
  let capture: Span | undefined;
  const visit = (e: Expr, scope: Set<string>) => {
    const walk = (n: Expr) => visit(n, scope);
    switch (e.kind) {
      case "name":
        if (!scope.has(e.name)) {
          names.set(e.name, e.span);
          uses?.push({
            root: e.name,
            path: segment(e.name),
            span: e.span,
            capture,
          });
        }
        break;
      case "let":
        walk(e.value);
        patternNames(e.pattern, scope);
        break;
      case "block": {
        const inner = new Set(scope);
        e.items.forEach((n) => visit(n, inner));
        break;
      }
      case "lambda": {
        const outer = capture;
        capture ??= e.span;
        visit(e.body, new Set([...scope, ...e.params.map((p) => p.name)]));
        capture = outer;
        break;
      }
      case "string":
        e.parts.forEach((p) => {
          if (typeof p !== "string") walk(p);
        });
        break;
      case "array":
      case "tuple":
        e.items.forEach(walk);
        break;
      case "range":
        if (e.start) walk(e.start);
        if (e.end) walk(e.end);
        break;
      case "member": {
        const path: string[] = [];
        let root: Expr = e;
        while (root.kind === "member") {
          path.unshift(segment(root.name));
          root = root.receiver;
        }
        if (root.kind !== "name") {
          walk(root);
          break;
        }
        if (!scope.has(root.name)) {
          names.set(root.name, root.span);
          uses?.push({
            root: root.name,
            path: [segment(root.name), ...path].join("."),
            span: e.span,
            capture,
          });
        }
        break;
      }
      case "index":
        walk(e.receiver);
        walk(e.index);
        break;
      case "record":
        e.fields.forEach((f) => walk(f.value));
        break;
      case "call":
        walk(e.callee.kind === "member" ? e.callee.receiver : e.callee);
        e.args.forEach((a) => walk(a.value));
        break;
      case "assign":
      case "binary":
        walk(e.left);
        walk(e.right);
        break;
      case "propagate":
      case "unary":
      case "is":
      case "return":
        if (e.value) walk(e.value);
        break;
      case "if":
        e.branches.forEach((x) => {
          if (x.condition) walk(x.condition);
          walk(x.body);
        });
        break;
      case "match":
        walk(e.value);
        e.cases.forEach((c) => {
          const nested = new Set(scope);
          patternNames(c.pattern, nested);
          visit(c.body, nested);
        });
        break;
      case "for": {
        walk(e.source);
        const nested = new Set(scope);
        patternNames(e.pattern, nested);
        visit(e.body, nested);
        break;
      }
      case "while":
        walk(e.condition);
        walk(e.body);
        break;
      case "with":
        walk(e.value);
        walk(e.body);
        break;
      case "try": {
        walk(e.body);
        const outer = capture;
        capture ??= e.span;
        e.handlers.forEach((h) =>
          visit(
            h.body,
            new Set([...scope, h.mode, ...h.params.map((p) => p.name)]),
          ),
        );
        capture = outer;
        break;
      }
      case "html":
        e.attrs.forEach((a) => walk(a.value));
        e.children.forEach(walk);
        break;
    }
  };
  visit(expr, params);
  return names;
}
